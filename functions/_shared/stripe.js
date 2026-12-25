// Stripe helpers for the client portal.
// Secrets (Cloudflare Pages > Settings > Variables and secrets):
//   STRIPE_SECRET_KEY      restricted key (rk_live_...) with "Checkout Sessions: Write" permission
//   STRIPE_WEBHOOK_SECRET  signing secret (whsec_...) of the webhook pointing to /api/stripe-webhook
// Optional:
//   STRIPE_BACS = "1"      show "Pay by Direct Debit" (Bacs) once Stripe has approved Bacs Direct Debit
import { gbp, nowIso, sendEmail, audit } from "./portal.js";

const enc = new TextEncoder();

function formEncode(obj, prefix = "", out = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (Array.isArray(v)) v.forEach((x, i) => typeof x === "object" ? formEncode(x, `${key}[${i}]`, out) : out.push(`${encodeURIComponent(`${key}[${i}]`)}=${encodeURIComponent(x)}`));
    else if (typeof v === "object") formEncode(v, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(v)}`);
  }
  return out;
}

// STRIPE_API_BASE is only set for local tests (a fake Stripe); live always uses api.stripe.com
const stripeBase = env => env.DEV_MODE === "1" && env.STRIPE_API_BASE ? env.STRIPE_API_BASE : "https://api.stripe.com/v1/";
export async function stripeDelete(env, path) {
  if (!env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY missing");
  const r = await fetch(stripeBase(env) + path, { method: "DELETE", headers: { authorization: `Bearer ${String(env.STRIPE_SECRET_KEY).replace(/\s/g, "")}` } });
  const j = await r.json();
  if (!r.ok) { console.log("stripe error", r.status, JSON.stringify(j.error || j)); throw new Error("Payment provider error: " + ((j.error && j.error.message) || r.status)); }
  return j;
}
export async function stripePost(env, path, params, idempotencyKey) {
  if (!env.STRIPE_SECRET_KEY) throw new Error("STRIPE_SECRET_KEY missing");
  const headers = { authorization: `Bearer ${String(env.STRIPE_SECRET_KEY).replace(/\s/g, "")}`, "content-type": "application/x-www-form-urlencoded" };
  if (idempotencyKey) headers["idempotency-key"] = idempotencyKey;
  const r = await fetch(stripeBase(env) + path, { method: "POST", headers, body: formEncode(params).join("&") });
  const j = await r.json();
  if (!r.ok) { console.log("stripe error", r.status, JSON.stringify(j.error || j)); throw new Error("Payment provider error: " + ((j.error && j.error.message) || r.status)); }
  return j;
}

// Verifies the Stripe-Signature header (HMAC-SHA256 of "timestamp.payload"), 5 minute tolerance.
export async function verifyStripe(env, payload, header) {
  if (!env.STRIPE_WEBHOOK_SECRET || !header) return false;
  const parts = Object.fromEntries(header.split(",").map(p => p.split("=")).filter(p => p.length === 2 && p[0] === "t").map(p => [p[0], p[1]]));
  const sigs = header.split(",").map(p => p.split("=")).filter(p => p[0] === "v1").map(p => p[1]);
  const t = Number(parts.t);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", enc.encode(String(env.STRIPE_WEBHOOK_SECRET).trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(`${t}.${payload}`)))].map(b => b.toString(16).padStart(2, "0")).join("");
  return sigs.some(s => s.length === mac.length && [...s].reduce((r, c, i) => r | (c.charCodeAt(0) ^ mac.charCodeAt(i)), 0) === 0);
}

// Processing fee the client pays on top for every Stripe payment (card, Apple Pay, Google Pay, Direct Debit). Bank transfer has no fee.
// Setting "biz_card_fee" (kept under its old name) is the card percentage (default 2.5, 0 = switched off); 20p is added and the fee is
// grossed up so the invoice amount arrives in full. Direct Debit uses Stripe's Bacs price: 1% + 20p, at most £4.
export function bizCardRate(st) {
  const v = st && st.biz_card_fee !== undefined && st.biz_card_fee !== "" ? Number(st.biz_card_fee) : 2.5;
  return Number.isFinite(v) && v > 0 && v <= 5 ? v : 0;
}
export function bizCardFee(st, pence) {
  const pct = bizCardRate(st);
  if (!pct) return 0;
  return Math.ceil((pence + 20) / (1 - pct / 100)) - pence;
}
export function ddFee(st, pence) {
  if (!bizCardRate(st)) return 0;
  return Math.min(400, Math.ceil((pence + 20) / 0.99) - pence);
}

// Marks an invoice paid once (safe to call twice), emails the client the next step.
export async function markInvoicePaid(env, request, invoiceId, method, actor, ref) {
  const inv = await env.DB.prepare("SELECT i.*, c.email, c.name FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?").bind(invoiceId).first();
  if (!inv) return { ok: false, reason: "not found" };
  if (inv.status === "paid") return { ok: true, already: true };
  if (inv.status === "cancelled") return { ok: false, reason: "cancelled" };
  const up = await env.DB.prepare("UPDATE invoices SET status = 'paid', paid_at = ?, paid_method = ? WHERE id = ? AND status = 'unpaid'").bind(nowIso(), method, invoiceId).run();
  if (!up.meta.changes) return { ok: true, already: true }; // someone else was first: one receipt only
  await audit(env, request, actor, "invoice_paid", `${inv.number} ${gbp(inv.amount_pence)} ${method}${ref ? " " + ref : ""}`);
  await (await import("./pay-sessions.js")).closeAll(env, invoiceId, null);
  try { const { autoChecklistOnPaid } = await import("./extras.js"); await autoChecklistOnPaid(env, inv); } catch (e) { console.log("auto checklist on payment", e && e.message); }
  const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM checklist WHERE client_id = ? AND done_at IS NULL AND (engagement_id = ? OR invoice_id = ?)").bind(inv.client_id, inv.engagement_id, inv.id).first();
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  await sendEmail(env, inv.email, `Payment received: ${inv.number}`,
    `Dear ${inv.name},\n\nThank you, we have received your payment of ${gbp(inv.amount_pence)} for invoice ${inv.number}.${n && n.n ? "\n\nNext step: please upload the documents on your checklist so we can start: " : "\n\nWe will now start the work and keep you updated in your portal: "}${site}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
  try { const { syncReferrals } = await import("./referrals.js"); await syncReferrals(env, request); } catch (e) {}
  try { const { autoSendPaidInvoice } = await import("./invoice-doc.js"); await autoSendPaidInvoice(env, request, invoiceId); } catch (e) {}
  return { ok: true, inv };
}

// Live check that Stripe accepts the saved key, without revealing it. 401 = key rejected; 200 or 403 (restricted key) = key recognised.
export async function stripePing(env) {
  const k = String(env.STRIPE_SECRET_KEY || "").replace(/\s/g, "");
  if (!k) return "off";
  if (/[^\x21-\x7e]/.test(k)) return "key_has_invalid_characters";
  const kind = k.startsWith("rk_live_") ? "restricted_live" : k.startsWith("sk_live_") ? "secret_live" : k.includes("_test_") ? "test_key" : "unknown_prefix";
  try {
    const r = await fetch("https://api.stripe.com/v1/checkout/sessions?limit=1", { headers: { authorization: "Bearer " + k } });
    const j = await r.json().catch(() => ({}));
    return `${kind}_status_${r.status}${j.error ? "_" + (j.error.code || j.error.type || "") : ""}`;
  } catch (e) { return kind + "_fetch_failed_" + String(e && e.message || e).slice(0, 80); }
}
