// Card payment pages opened for an invoice: one open page at a time, so an invoice cannot be paid twice by card,
// and the reason of every failed card payment kept where staff can see it (Activity log). Nothing here emails a client.
import { nowIso, sendEmail, audit, gbp, rateLimit } from "./portal.js";
import { stripePost } from "./stripe.js";
import { pushToStaff } from "./push.js";

let ready = false;
export async function ensurePaySessions(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS pay_sessions (session_id TEXT PRIMARY KEY, invoice_id INTEGER NOT NULL, kind TEXT NOT NULL, amount_pence INTEGER NOT NULL, url TEXT NOT NULL, expires_at INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL)").run();
  ready = true;
}
// The page already open for this invoice, if it is for the same amount and way of paying; any other open page is closed first.
export async function reuseOrClose(env, invoiceId, kind, amount) {
  await ensurePaySessions(env);
  const open = (await env.DB.prepare("SELECT * FROM pay_sessions WHERE invoice_id = ? AND state = 'open' ORDER BY created_at DESC").bind(invoiceId).all()).results;
  let keep = null;
  for (const p of open) {
    if (!keep && p.kind === kind && p.amount_pence === amount && p.expires_at * 1000 > Date.now() + 5 * 60000) { keep = p; continue; }
    await close(env, p);
  }
  return keep && keep.url;
}
async function close(env, p) {
  if (p.expires_at * 1000 > Date.now()) try { await stripePost(env, `checkout/sessions/${encodeURIComponent(p.session_id)}/expire`, {}); } catch (e) { console.log("page not closed", e && e.message); }
  await env.DB.prepare("UPDATE pay_sessions SET state = 'closed' WHERE session_id = ? AND state = 'open'").bind(p.session_id).run();
}
export async function keepSession(env, invoiceId, kind, amount, s) {
  await env.DB.prepare("INSERT OR IGNORE INTO pay_sessions (session_id, invoice_id, kind, amount_pence, url, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(s.id, invoiceId, kind, amount, s.url, Number(s.expires_at) || Math.floor(Date.now() / 1000) + 3600, nowIso()).run();
}
// The invoice is settled (card, bank transfer marked by staff, or cancelled): no card page may stay open.
export async function closeAll(env, invoiceId, paidSession) {
  try {
    await ensurePaySessions(env);
    if (paidSession) await env.DB.prepare("UPDATE pay_sessions SET state = 'paid' WHERE session_id = ?").bind(paidSession).run();
    for (const p of (await env.DB.prepare("SELECT * FROM pay_sessions WHERE invoice_id = ? AND state = 'open'").bind(invoiceId).all()).results) await close(env, p);
  } catch (e) { console.log("pay sessions", e && e.message); }
}
// Money arrived for an invoice that was already paid another way: staff must refund or allocate it. Told once per payment.
export async function paidTwice(env, request, inv, session, amount) {
  await ensurePaySessions(env);
  const ref = session.payment_intent || session.id;
  const had = await env.DB.prepare("SELECT 1 FROM audit WHERE detail LIKE ? AND action IN ('invoice_paid', 'paid_twice') LIMIT 1").bind("%" + ref + "%").first();
  if (had) return false; // the same message from Stripe again
  await audit(env, request, "stripe", "paid_twice", `${inv.number} ${gbp(amount)} ${ref}`);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Paid twice? ${inv.number}`, `Stripe took ${gbp(amount)} for ${inv.number} (${inv.name}), but this invoice was already paid (${inv.paid_method || "see the invoice"}). Please check, and refund one payment if needed.\n\nStripe reference: ${ref}`);
  return true;
}
// A card was refused: write down Stripe's reason. The client sees Stripe's own message and can try again.
export async function cardFailed(env, request, pi) {
  const id = Number(pi.metadata && pi.metadata.invoice_id), e = pi.last_payment_error || {};
  if (!id) return;
  const inv = await env.DB.prepare("SELECT i.number, i.amount_pence, c.name FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?").bind(id).first();
  const card = e.payment_method && e.payment_method.card || {};
  await audit(env, request, "stripe", "card_refused", `${inv ? inv.number : "invoice " + id} ${e.decline_code || e.code || "no reason given"}: ${String(e.message || "").slice(0, 160)}${card.brand ? ` (${card.brand}, ${card.country || "?"})` : ""} ${pi.id}`);
  // staff hear about it at once (app alert), and by email at most once an hour per invoice; nothing is sent to the client
  const why = `${e.decline_code || e.code || "no reason given"}: ${String(e.message || "").slice(0, 160)}`;
  if (!inv) return;
  await pushToStaff(env, { title: `Card refused: ${inv.name} (${gbp(inv.amount_pence)})`.slice(0, 80), body: why, url: "/portal-admin" });
  if (env.NOTIFY_EMAIL && await rateLimit(env, "cardfail:" + id, 1, 3600 * 1000)) await sendEmail(env, env.NOTIFY_EMAIL, `Card refused: ${inv.number} (${gbp(inv.amount_pence)})`, `${inv.name}'s card payment for ${inv.number} was refused.\n\nReason from Stripe: ${why}\n\nThe invoice is still unpaid. The client can try again or use another way to pay.`);
}
