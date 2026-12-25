// Stripe webhook: /api/stripe-webhook
// Events to send from Stripe: checkout.session.completed,
// checkout.session.async_payment_succeeded, checkout.session.async_payment_failed, payment_intent.payment_failed (why a card was refused)
// Monthly plans also need: invoice.paid, invoice.payment_failed, customer.subscription.updated, customer.subscription.deleted
import { ensureSchema, sendEmail, audit, gbp } from "../_shared/portal.js";
import { verifyStripe, markInvoicePaid } from "../_shared/stripe.js";
import { ensurePartnerSchema, creditTopup } from "../_shared/partners.js";
import { monthlyWebhook } from "../_shared/monthly.js";
import { cardFailed, closeAll, paidTwice } from "../_shared/pay-sessions.js";

const ok = () => new Response("ok", { status: 200 });

export async function onRequestPost({ request, env }) {
  const payload = await request.text();
  if (!(await verifyStripe(env, payload, request.headers.get("stripe-signature")))) {
    return new Response("bad signature", { status: 400 });
  }
  let event;
  try { event = JSON.parse(payload); } catch { return new Response("bad json", { status: 400 }); }
  const session = event.data && event.data.object;
  // monthly plans (subscriptions): their checkout, invoices and status changes
  if (session && (session.mode === "subscription" || ["invoice", "subscription"].includes(session.object))) {
    await ensureSchema(env);
    try { await monthlyWebhook(env, request, event); } catch (e) { console.log("monthly webhook failed", e && e.message); return new Response("retry", { status: 500 }); }
    return ok();
  }
  if (event.type === "payment_intent.payment_failed") { await ensureSchema(env); await cardFailed(env, request, session); return ok(); }
  if (!session || session.object !== "checkout.session") return ok();
  // a partner topping up its prepaid balance by card
  const partnerId = Number(session.metadata && session.metadata.partner_topup);
  if (partnerId) {
    await ensureSchema(env); await ensurePartnerSchema(env);
    const asked = Number(session.metadata.amount_pence);
    const total = Number(session.metadata.total_pence) || asked; // top-up + the card fee the partner pays on top
    if (session.currency !== "gbp" || !asked || total < asked || Number(session.amount_total) !== total) {
      await audit(env, request, "stripe", "partner_topup_amount_mismatch", `partner#${partnerId} asked ${asked} got ${session.amount_total} ${session.currency}`);
      if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, "Check a partner card top-up", `Stripe reported ${session.amount_total} ${session.currency} for partner #${partnerId}, but ${total} pence was asked for. Nothing was added to the balance; please check in Stripe.`);
      return ok();
    }
    if ((event.type === "checkout.session.completed" && session.payment_status === "paid") || event.type === "checkout.session.async_payment_succeeded") {
      const r = await creditTopup(env, request, partnerId, asked, "Card payment (Stripe)" + (total > asked ? ", card fee " + gbp(total - asked) + " paid on top" : ""), "stripe", "stripe:" + session.id);
      if (r.ok && !r.already && env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Partner top-up by card: ${gbp(asked)}`, `Partner #${partnerId} topped up ${gbp(asked)} by card. It was added to their balance automatically${r.started ? ` and ${r.started} waiting case(s) started` : ""}.`);
    }
    return ok();
  }
  const invoiceId = Number(session.metadata && session.metadata.invoice_id);
  if (!invoiceId) return ok();

  await ensureSchema(env);
  const inv = await env.DB.prepare("SELECT i.*, c.email, c.name FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?").bind(invoiceId).first();
  if (!inv) return ok();
  const actor = "stripe";
  const sur = Math.max(0, Math.floor(Number(session.metadata.surcharge_pence) || 0));
  const method = ((session.payment_method_types || []).includes("bacs_debit") ? "Direct Debit (Stripe)" : "Card (Stripe)") + (sur ? `, processing fee ${gbp(sur)} paid on top` : "");

  // Never trust an amount we did not ask for. A processing fee we added ourselves is paid on top (at most 5% + 20p, rounded up).
  const fee = Math.max(0, Math.floor(Number(session.metadata.surcharge_pence) || 0));
  const feeOk = fee <= Math.ceil((Number(inv.amount_pence) + 20) / 0.95) - Number(inv.amount_pence);
  if (session.currency !== "gbp" || !feeOk || Number(session.amount_total) !== Number(inv.amount_pence) + fee) {
    await audit(env, request, actor, "stripe_amount_mismatch", `${inv.number} expected ${inv.amount_pence} got ${session.amount_total} ${session.currency}`);
    if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Check Stripe payment for ${inv.number}`, `Stripe reported ${session.amount_total} ${session.currency} for ${inv.number} (${gbp(inv.amount_pence)} expected). It was NOT marked paid. Please check Stripe.`);
    return ok();
  }

  if ((event.type === "checkout.session.completed" && session.payment_status === "paid") || event.type === "checkout.session.async_payment_succeeded") {
    if (inv.status === "paid" || inv.status === "cancelled") { await paidTwice(env, request, inv, session, Number(session.amount_total)); return ok(); }
    const r = await markInvoicePaid(env, request, invoiceId, method, actor, session.payment_intent || session.id);
    await closeAll(env, invoiceId, session.id);
    if (r.ok && !r.already && env.NOTIFY_EMAIL) {
      await sendEmail(env, env.NOTIFY_EMAIL, `Paid by Stripe: ${inv.number} (${gbp(inv.amount_pence)})`, `${inv.name} <${inv.email}> paid ${inv.number} by ${method}. The client has been asked to upload their documents.`);
    }
  } else if (event.type === "checkout.session.completed") {
    // Bacs Direct Debit: mandate set up, money arrives in a few working days
    await env.DB.prepare("UPDATE invoices SET client_says_paid_at = COALESCE(client_says_paid_at, ?) WHERE id = ?").bind(new Date().toISOString(), invoiceId).run();
    await audit(env, request, actor, "stripe_dd_pending", `${inv.number} ${session.id}`);
  } else if (event.type === "checkout.session.async_payment_failed") {
    await env.DB.prepare("UPDATE invoices SET client_says_paid_at = NULL WHERE id = ? AND status = 'unpaid'").bind(invoiceId).run();
    await audit(env, request, actor, "stripe_payment_failed", `${inv.number} ${session.id}`);
    if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Direct Debit failed: ${inv.number}`, `The Direct Debit for ${inv.number} (${inv.name}) failed. The invoice is still unpaid.`);
    await sendEmail(env, inv.email, `Payment not completed: ${inv.number}`, `Dear ${inv.name},\n\nYour Direct Debit payment for invoice ${inv.number} did not go through. Please log in and pay another way: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
  }
  return ok();
}
