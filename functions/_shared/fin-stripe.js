// Reads payments, fees, refunds, disputes and payouts from Stripe into the ledger. Reading only: this file can send GET requests and nothing else.
// Secrets, set by the owner in Cloudflare: STRIPE_READ_KEY (NEXTGEN CA LTD) and STRIPE_OLD_READ_KEY (the account used before 21 December 2026).
// Both must be restricted keys (rk_...) with Read on: Balance transactions, Charges and refunds, Payment intents, Disputes, Payouts.
import { addTxs, addFacts, lastFacts, getState, setState, logSync, invoiceNumbers } from "./ledger.js";

export const STRIPE_ACCOUNTS = { ltd: { env: "STRIPE_READ_KEY", name: "Stripe – NEXTGEN CA LTD" }, old: { env: "STRIPE_OLD_READ_KEY", name: "Stripe – previous account" } };
const keyOf = (env, acc) => String(env[STRIPE_ACCOUNTS[acc].env] || "").replace(/\s/g, "");
export function stripeReadiness(env, acc) {
  const k = keyOf(env, acc);
  if (!k) return { ready: false, why: "The read-only key is not saved in Cloudflare yet (" + STRIPE_ACCOUNTS[acc].env + ")." };
  if (!/^rk_/.test(k)) return { ready: false, why: "The saved key is not a restricted key. Only a read-only restricted key (rk_…) is accepted." };
  return { ready: true, test: /^rk_test_/.test(k) };
}
async function get(env, acc, path) {
  const base = env.DEV_MODE === "1" && env.FIN_STRIPE_BASE ? env.FIN_STRIPE_BASE + acc + "/v1/" : "https://api.stripe.com/v1/";
  const r = await fetch(base + path, { method: "GET", headers: { authorization: "Bearer " + keyOf(env, acc) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 401 ? "Stripe does not accept the key" : r.status === 403 ? "The key is missing a Read permission: " + String((j.error && j.error.message) || "").slice(0, 160) : "Stripe answered " + r.status);
  return j;
}
const iso = s => new Date(Number(s) * 1000).toISOString(), idOf = x => x && typeof x === "object" ? x.id : x;
const NAMES = { card: "Card", bacs_debit: "Direct Debit", link: "Link", apple_pay: "Apple Pay", google_pay: "Google Pay" };
function methodOf(c) {
  const d = c.payment_method_details || {}, w = d.card && d.card.wallet && d.card.wallet.type;
  return NAMES[w] || NAMES[d.type] || (d.type ? d.type.replace(/_/g, " ") : "Card");
}
function charge(c) {
  const meta = { ...((c.payment_intent && c.payment_intent.metadata) || {}), ...(c.metadata || {}) };
  return { payer: (c.billing_details && c.billing_details.name) || "", reference: meta.invoice_number || c.description || "", surcharge: Math.max(0, Math.floor(Number(meta.surcharge_pence) || 0)), method: methodOf(c), detail: idOf(c.payment_intent) || "" };
}
const PAY = ["charge", "payment"], REF = ["refund", "payment_refund", "refund_failure", "payment_failure_refund"], PO = ["payout", "payout_cancel", "payout_failure"];

// Everything since the last complete sync, with a week of overlap. The mark moves only when every page was read, so a sync that stops half-way is simply done again.
export async function syncStripe(env, acc, by, { max = 20 } = {}) {
  const rd = stripeReadiness(env, acc), out = { seen: 0, added: 0 };
  if (!rd.ready) return { error: rd.why, notReady: true };
  const K = "stripe:" + acc, cur = JSON.parse(await getState(env, K) || "{}");
  try {
    const gte = cur.gte || (cur.last ? cur.last - 7 * 86400 : 0), upto = cur.upto || Math.floor(Date.now() / 1000);
    let after = cur.after || "", more = true, pages = 0; const cur_ = c => String(c || "gbp").toUpperCase();
    const base = { provider: "stripe", account: "stripe-" + acc, source: "stripe" };
    // older payments do not say how much of them was the card fee; the paid invoice does. Used only when invoice + fee is exactly what was paid.
    const inv = new Map((await env.DB.prepare("SELECT number, amount_pence, paid_method FROM invoices").all()).results.map(i => [i.number, i]));
    const onTop = t => { if (t.kind !== "payment" || t.surcharge || t.currency !== "GBP") return t.surcharge || 0; const n = invoiceNumbers(t.reference), i = n.length === 1 && inv.get(n[0]), m = i && String(i.paid_method || "").match(/fee (?:of )?£([\d,]+\.\d{2})/i), f = m ? Math.round(Number(m[1].replace(/,/g, "")) * 100) : 0; return f && t.gross === i.amount_pence + f ? f : 0; };
    let page = []; const add = t => { out.seen++; page.push({ ...base, ...t, surcharge: onTop(t) }); }, store = async () => { if (page.length) out.added += await addTxs(env, page); page = []; };
    while (more && pages < max) {
      const l = await get(env, acc, `balance_transactions?limit=100&created[gte]=${gte}&created[lte]=${upto}&expand[]=data.source&expand[]=data.source.payment_intent${after ? "&starting_after=" + after : ""}`);
      for (const b of l.data) {
        const s = b.source && typeof b.source === "object" ? b.source : {}, money = { at: iso(b.created), gross: b.amount, fee: b.fee, net: b.net, currency: cur_(b.currency) };
        if (PAY.includes(b.type)) await add({ ...money, ...charge(s), kind: "payment", external_id: s.id || b.id });
        else if (REF.includes(b.type)) await add({ ...money, kind: "refund", external_id: b.type.endsWith("failure") ? b.id : s.id || b.id, parent: idOf(s.charge), detail: s.reason || "", method: "Refund" });
        else if (PO.includes(b.type)) await add({ ...money, kind: b.type === "payout" ? "payout" : "other", external_id: b.type === "payout" ? s.id || b.id : b.id, reference: s.statement_descriptor || "", detail: b.type === "payout" ? "" : "Payout returned by the bank", method: "Payout" });
        else if (s.object === "dispute" || /^dp_|^du_/.test(idOf(b.source) || "")) await add({ ...money, kind: "dispute", external_id: b.id, parent: idOf(s.charge), detail: s.reason || "", method: "Dispute" });
        else await add({ ...money, gross: b.type === "stripe_fee" ? 0 : b.amount, fee: b.type === "stripe_fee" ? -b.amount : b.fee, kind: b.type === "stripe_fee" ? "fee" : "other", external_id: b.id, detail: b.description || b.type, method: "Stripe" });
      }
      await store();
      pages++; more = !!l.has_more && l.data.length > 0; if (more) after = l.data[l.data.length - 1].id;
    }
    if (more) { await setState(env, K, JSON.stringify({ ...cur, gte, upto, after })); out.more = true; await logSync(env, K, out, by); return out; }

    // refused cards: they never reach the balance
    const paged = async (path, f) => { let a = "", go = true, n = 0; while (go && n < max) { const l = await get(env, acc, `${path}${path.includes("?") ? "&" : "?"}limit=100${a ? "&starting_after=" + a : ""}`); for (const x of l.data) await f(x); n++; go = !!l.has_more && l.data.length > 0; if (go) a = l.data[l.data.length - 1].id; } };
    await paged(`charges?created[gte]=${gte}&expand[]=data.payment_intent`, async c => {
      if (c.status !== "failed") return; const o = c.outcome || {};
      await add({ at: iso(c.created), gross: c.amount, fee: 0, net: 0, currency: cur_(c.currency), ...charge(c), kind: "payment", state: "failed", external_id: c.id, detail: [c.failure_code || o.reason, c.failure_message || o.seller_message].filter(Boolean).join(": ") });
    });
    await store();
    const ids = new Map((await env.DB.prepare("SELECT id, external_id FROM fin_tx WHERE account = ? AND kind IN ('payment','payout')").bind("stripe-" + acc).all()).results.map(t => [t.external_id, t.id])), facts = [];
    await paged("disputes", async d => { const id = ids.get(idOf(d.charge)); if (id) facts.push({ id, field: "dispute", value: d.status + (d.reason ? " (" + d.reason + ")" : "") }); });
    await paged(`payouts?created[gte]=${gte}`, async p => {
      const id = ids.get(p.id); if (!id) return;
      if (p.arrival_date) facts.push({ id, field: "arrival", value: iso(p.arrival_date) });
      if (p.trace_id && p.trace_id.value) facts.push({ id, field: "trace", value: p.trace_id.value });
      facts.push({ id, field: "payout", value: p.status });
    });
    await addFacts(env, facts, "stripe", await lastFacts(env));
    await setState(env, K, JSON.stringify({ last: upto, done: true }));
    await logSync(env, K, out, by); return out;
  } catch (e) { out.error = String(e && e.message || e); await logSync(env, K, out, by); return out; }
}
