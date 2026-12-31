// Monthly plans: a client pays a fixed fee every month by Direct Debit (or card) through a Stripe subscription.
// Staff set the plan up on the client page -> the client sees "Set up your monthly payment" in the portal ->
// Stripe Checkout (subscription) -> every paid month becomes a paid invoice + a work line here, by webhook.
// Stripe webhook events needed (besides the checkout ones): invoice.paid, invoice.payment_failed,
// customer.subscription.updated, customer.subscription.deleted. Stripe key needs "Subscriptions: Write" to cancel/pause.
import { nowIso, sendEmail, audit, gbp, nextInvoiceNumber, getSettings } from "./portal.js";
import { stripePost, stripeDelete, ddFee, bizCardFee } from "./stripe.js";

let ready = false;
export async function ensureMonthlySchema(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS subscriptions (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, service TEXT NOT NULL, amount_pence INTEGER NOT NULL, note TEXT, status TEXT NOT NULL, method TEXT, fee_pence INTEGER NOT NULL DEFAULT 0, stripe_sub_id TEXT, stripe_customer_id TEXT, created_by TEXT, created_at TEXT NOT NULL, started_at TEXT, cancelled_at TEXT, last_paid_at TEXT, months_paid INTEGER NOT NULL DEFAULT 0)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS subscription_payments (id INTEGER PRIMARY KEY AUTOINCREMENT, sub_id INTEGER NOT NULL, stripe_invoice_id TEXT NOT NULL UNIQUE, invoice_id INTEGER, amount_pence INTEGER NOT NULL, paid_at TEXT NOT NULL)"),
  ]);
  try { await env.DB.prepare("ALTER TABLE subscriptions ADD COLUMN start_on TEXT").run(); } catch (e) { /* already there */ }
  ready = true;
}
// pending = waiting for the client to set up the payment; active; past_due = a payment failed; paused; cancelled
export const SUB_LABEL = { pending: "Waiting for the client to set up", active: "Active", past_due: "Payment failed", paused: "Paused", cancelled: "Cancelled" };

export async function createPlan(env, request, actor, clientId, { service, pence, note, start = null, email = true }) {
  await ensureMonthlySchema(env);
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(clientId).first();
  if (!c) return { error: "Client not found." };
  const r = await env.DB.prepare("INSERT INTO subscriptions (client_id, service, amount_pence, note, start_on, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)")
    .bind(clientId, service, pence, note || null, start, actor, nowIso()).run();
  await audit(env, request, actor, "monthly_plan_created", `client#${clientId} sub#${r.meta.last_row_id} ${service} ${gbp(pence)}/month`);
  if (email) await sendEmail(env, c.email, `Set up your monthly payment: ${service}`,
    `Dear ${c.name},\n\nAs agreed, ${service} is ${gbp(pence)} a month${note ? " (" + note + ")" : ""}.${start && start > nowIso().slice(0, 10) ? " The first payment is on " + startText(start) + "; nothing is taken before then." : ""}\n\nPlease log in to your client portal and press "Set up Direct Debit". It takes about two minutes, and you can cancel at any time by telling us.\n\n${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
  return { id: r.meta.last_row_id };
}

const DAY = 864e5, firstOf = (d, add) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + add, 1, 6));
// Fees are collected on the 1st of each month. When is the first one?
// - The plan starts on a later 1st (start_on): nothing is taken at set-up, the first payment is on that day.
// - It starts this month or earlier: this month is taken once at set-up, then the fee renews on the next 1st.
// Stripe does not allow one-off prices together with an anchor without proration, so that case waits for the 1st with trial_end,
// which must be at least 48 hours away.
export function firstPayment(params, sub, fee, kind, now = new Date()) {
  const start = sub.start_on ? new Date(sub.start_on + "T06:00:00Z") : null, data = { ...params.subscription_data }, lines = params.line_items.slice();
  if (start && start > now) {
    if (start - now <= 28 * DAY || start.getTime() === firstOf(now, 1).getTime()) { data.billing_cycle_anchor = Math.floor(start / 1000); data.proration_behavior = "none"; }
    else data.trial_end = Math.floor(start / 1000);
    return { line_items: lines, subscription_data: data };
  }
  const month = now.toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "Europe/London" });
  lines.push({ quantity: 1, price_data: { currency: "gbp", unit_amount: sub.amount_pence, product_data: { name: `${sub.service}: ${month}`.slice(0, 250) } } });
  if (fee) lines.push({ quantity: 1, price_data: { currency: "gbp", unit_amount: fee, product_data: { name: (kind === "dd" ? "Direct Debit" : "Card") + ` processing fee: ${month}` } } });
  data.trial_end = Math.floor(Math.max(firstOf(now, 1), now.getTime() + 49 * 36e5) / 1000);
  return { line_items: lines, subscription_data: data };
}
// The first of a month, this month or up to 11 months ahead; null when it is anything else.
export function startDate(v, now = new Date()) {
  if (!/^\d{4}-\d\d-01$/.test(String(v || ""))) return null;
  for (let i = 0; i < 12; i++) if (firstOf(now, i).toISOString().slice(0, 10) === v) return v;
  return null;
}
export const startText = v => new Date(v + "T06:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" });
export async function setStart(env, request, actor, subId, v) {
  await ensureMonthlySchema(env);
  const start = startDate(v); if (!start) return { error: "Choose the month of the first payment." };
  const r = await env.DB.prepare("UPDATE subscriptions SET start_on = ? WHERE id = ? AND status = 'pending' AND stripe_sub_id IS NULL").bind(start, subId).run();
  if (!r.meta.changes) return { error: "This plan is already set up.", status: 409 };
  await audit(env, request, actor, "monthly_plan_start", `sub#${subId} first payment ${start}`);
  return { ok: true };
}

// Client pressed "Set up monthly payment": a Stripe Checkout page in subscription mode.
export async function planCheckout(env, request, s, subId, kind) {
  await ensureMonthlySchema(env);
  const sub = await env.DB.prepare("SELECT * FROM subscriptions WHERE id = ? AND client_id = ?").bind(subId, s.client_id).first();
  if (!sub || !["pending", "past_due"].includes(sub.status)) return { error: "This monthly plan is not waiting to be set up.", status: 404 };
  if (sub.status === "past_due" && sub.stripe_sub_id) return { error: "Please contact us to update your payment details.", status: 400 };
  if (kind === "dd" && env.STRIPE_BACS !== "1") return { error: "Direct Debit is not available yet. Please use a card." };
  const st = await getSettings(env);
  const fee = kind === "dd" ? ddFee(st, sub.amount_pence) : bizCardFee(st, sub.amount_pence);
  const origin = new URL(request.url).origin;
  const recurring = { interval: "month" };
  const params = {
    mode: "subscription",
    customer_email: s.email,
    client_reference_id: "sub" + sub.id,
    allowed_payment_method_types: kind === "dd" ? ["bacs_debit"] : ["card"],
    line_items: [{ quantity: 1, price_data: { currency: "gbp", unit_amount: sub.amount_pence, recurring, product_data: { name: `${sub.service} (monthly)`.slice(0, 250) } } }],
    metadata: { sub_id: String(sub.id), client_id: String(sub.client_id), fee_pence: String(fee) },
    subscription_data: { description: `NextGen monthly plan: ${sub.service}`.slice(0, 500), metadata: { sub_id: String(sub.id), client_id: String(sub.client_id) } },
    success_url: `${origin}/portal?plan=${sub.id}`,
    cancel_url: `${origin}/portal`,
  };
  if (fee) params.line_items.push({ quantity: 1, price_data: { currency: "gbp", unit_amount: fee, recurring, product_data: { name: kind === "dd" ? "Direct Debit processing fee" : "Card processing fee" } } });
  Object.assign(params, firstPayment(params, sub, fee, kind));
  const session = await stripePost(env, "checkout/sessions", params);
  await env.DB.prepare("UPDATE subscriptions SET method = ?, fee_pence = ? WHERE id = ?").bind(kind === "dd" ? "Direct Debit" : "Card", fee, sub.id).run();
  return { url: session.url };
}

const monthName = iso => new Date(iso).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "Europe/London" });

// Stripe webhook events for subscriptions. Returns true when the event was one of ours.
export async function monthlyWebhook(env, request, event) {
  const o = event.data && event.data.object;
  if (!o) return false;
  await ensureMonthlySchema(env);
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  const findSub = async (subId, metaId) => (subId && await env.DB.prepare("SELECT * FROM subscriptions WHERE stripe_sub_id = ?").bind(subId).first())
    || (Number(metaId) && await env.DB.prepare("SELECT * FROM subscriptions WHERE id = ?").bind(Number(metaId)).first()) || null;
  const client = id => env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(id).first();

  if (o.object === "checkout.session" && o.mode === "subscription") {
    const sub = await findSub(null, o.metadata && o.metadata.sub_id);
    if (!sub) return true;
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      await env.DB.prepare("UPDATE subscriptions SET status = CASE WHEN status IN ('pending','past_due') THEN 'active' ELSE status END, stripe_sub_id = COALESCE(?, stripe_sub_id), stripe_customer_id = COALESCE(?, stripe_customer_id), started_at = COALESCE(started_at, ?) WHERE id = ?")
        .bind(typeof o.subscription === "string" ? o.subscription : o.subscription && o.subscription.id || null, typeof o.customer === "string" ? o.customer : null, nowIso(), sub.id).run();
      await audit(env, request, "stripe", "monthly_plan_started", `sub#${sub.id} client#${sub.client_id}`);
      if (env.NOTIFY_EMAIL && event.type === "checkout.session.completed") { const c = await client(sub.client_id); await sendEmail(env, env.NOTIFY_EMAIL, `Monthly plan set up: ${c ? c.name : "client"} (${gbp(sub.amount_pence)}/month)`, `${c ? c.name : "Client #" + sub.client_id} set up the monthly payment for ${sub.service}. Each paid month will appear as a paid invoice and a work line.`); }
    }
    return true;
  }

  if (o.object === "invoice") {
    const subId = typeof o.subscription === "string" ? o.subscription : (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription) || null;
    const meta = (o.subscription_details && o.subscription_details.metadata) || (o.parent && o.parent.subscription_details && o.parent.subscription_details.metadata) || {};
    if (!subId && !meta.sub_id) return false;
    const sub = await findSub(subId, meta.sub_id);
    if (!sub) return true;
    const c = await client(sub.client_id);
    if (event.type === "invoice.paid") {
      if (!o.amount_paid) return true; // e.g. a £0 proration
      const dup = await env.DB.prepare("SELECT id FROM subscription_payments WHERE stripe_invoice_id = ?").bind(o.id).first();
      if (dup) return true;
      const paidAt = o.status_transitions && o.status_transitions.paid_at ? new Date(o.status_transitions.paid_at * 1000).toISOString() : nowIso();
      const period = o.period_start ? new Date((o.lines && o.lines.data && o.lines.data[0] && o.lines.data[0].period ? o.lines.data[0].period.start : o.period_start) * 1000).toISOString() : paidAt;
      const month = monthName(period);
      const number = await nextInvoiceNumber(env);
      const method = (sub.method || "Direct Debit") + " (Stripe, monthly)" + (o.amount_paid > sub.amount_pence ? `, processing fee ${gbp(o.amount_paid - sub.amount_pence)} paid on top` : "");
      const ins = await env.DB.prepare("INSERT INTO invoices (number, client_id, engagement_id, description, amount_pence, status, paid_at, paid_method, created_at) VALUES (?, ?, NULL, ?, ?, 'paid', ?, ?, ?)")
        .bind(number, sub.client_id, `${sub.service} · ${month} (monthly plan)`, sub.amount_pence, paidAt, method, paidAt).run();
      await env.DB.prepare("INSERT OR IGNORE INTO subscription_payments (sub_id, stripe_invoice_id, invoice_id, amount_pence, paid_at) VALUES (?, ?, ?, ?, ?)").bind(sub.id, o.id, ins.meta.last_row_id, o.amount_paid, paidAt).run();
      const now = nowIso();
      await env.DB.prepare("INSERT INTO services (client_id, service, period, notes, status, start_date, fee, created_at, updated_at) VALUES (?, ?, ?, ?, 'Not started', ?, ?, ?, ?)")
        .bind(sub.client_id, sub.service, month, "Monthly plan", now.slice(0, 10), gbp(sub.amount_pence), now, now).run();
      await env.DB.prepare("UPDATE subscriptions SET status = CASE WHEN status IN ('pending','past_due') THEN 'active' ELSE status END, last_paid_at = ?, months_paid = months_paid + 1, stripe_sub_id = COALESCE(stripe_sub_id, ?) WHERE id = ?").bind(paidAt, subId, sub.id).run();
      try { const { autoSendPaidInvoice } = await import("./invoice-doc.js"); await autoSendPaidInvoice(env, request, ins.meta.last_row_id); } catch (e) {}
      await audit(env, request, "stripe", "monthly_paid", `sub#${sub.id} client#${sub.client_id} ${number} ${gbp(sub.amount_pence)} ${month}`);
      if (c) await sendEmail(env, c.email, `Payment received: ${sub.service}, ${month}`, `Dear ${c.name},\n\nThank you, we have received your monthly payment of ${gbp(o.amount_paid)} for ${sub.service} (${month}). Your receipt is invoice ${number} in your portal:\n${site}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
      return true;
    }
    if (event.type === "invoice.payment_failed") {
      await env.DB.prepare("UPDATE subscriptions SET status = 'past_due' WHERE id = ? AND status != 'cancelled'").bind(sub.id).run();
      await audit(env, request, "stripe", "monthly_failed", `sub#${sub.id} client#${sub.client_id} ${o.id}`);
      if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Monthly payment failed: ${c ? c.name : "client #" + sub.client_id}`, `The monthly payment of ${gbp(o.amount_due || sub.amount_pence)} for ${sub.service} failed. Stripe will retry. You may want to call the client.\n${site}/portal-admin`);
      if (c) await sendEmail(env, c.email, `Your monthly payment did not go through`, `Dear ${c.name},\n\nYour monthly payment of ${gbp(o.amount_due || sub.amount_pence)} for ${sub.service} did not go through. Please check with your bank that there is enough money in the account, or reply to this email and we will help.\n\nKind regards,\nNextGen Chartered Accountant`);
      return true;
    }
    return true;
  }

  if (o.object === "subscription") {
    const sub = await findSub(o.id, o.metadata && o.metadata.sub_id);
    if (!sub) return false;
    let status = sub.status;
    if (event.type === "customer.subscription.deleted" || o.status === "canceled") status = "cancelled";
    else if (o.pause_collection) status = "paused";
    else if (o.status === "active" || o.status === "trialing") status = "active";
    else if (["past_due", "unpaid"].includes(o.status)) status = "past_due";
    if (status !== sub.status) {
      await env.DB.prepare("UPDATE subscriptions SET status = ?, cancelled_at = CASE WHEN ? = 'cancelled' THEN COALESCE(cancelled_at, ?) ELSE cancelled_at END, stripe_sub_id = COALESCE(stripe_sub_id, ?) WHERE id = ?").bind(status, status, nowIso(), o.id, sub.id).run();
      await audit(env, request, "stripe", "monthly_status", `sub#${sub.id} ${sub.status} -> ${status}`);
    }
    return true;
  }
  return false;
}

// Staff: cancel, pause or resume a plan.
export async function changePlan(env, request, actor, subId, action) {
  await ensureMonthlySchema(env);
  const sub = await env.DB.prepare("SELECT * FROM subscriptions WHERE id = ?").bind(subId).first();
  if (!sub) return { error: "Not found.", status: 404 };
  if (sub.status === "cancelled") return { error: "This plan is already cancelled." };
  if (action === "cancel") {
    if (sub.stripe_sub_id) await stripeDelete(env, "subscriptions/" + encodeURIComponent(sub.stripe_sub_id));
    await env.DB.prepare("UPDATE subscriptions SET status = 'cancelled', cancelled_at = ? WHERE id = ?").bind(nowIso(), sub.id).run();
  } else if (action === "pause" || action === "resume") {
    if (!sub.stripe_sub_id) return { error: "The client has not set up the payment yet." };
    await stripePost(env, "subscriptions/" + encodeURIComponent(sub.stripe_sub_id), action === "pause" ? { pause_collection: { behavior: "void" } } : { pause_collection: "" });
    await env.DB.prepare("UPDATE subscriptions SET status = ? WHERE id = ?").bind(action === "pause" ? "paused" : "active", sub.id).run();
  } else return { error: "Unknown action." };
  await audit(env, request, actor, "monthly_" + action, `sub#${sub.id} client#${sub.client_id} ${sub.service}`);
  return { ok: true };
}

export async function plansFor(env, clientId) {
  await ensureMonthlySchema(env);
  return (await env.DB.prepare("SELECT * FROM subscriptions WHERE client_id = ? ORDER BY id DESC").bind(clientId).all()).results;
}
