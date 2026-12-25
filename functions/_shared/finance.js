// Finance & Reconciliation: /api/admin/finance/*  Who may do what is decided here, on the server, for every request.
//   owner   (Sheryar): everything
//   finance (Fiza):    look, review, confirm matches, notes. No reversals, imports, syncs, settings or exports.
//   any other staff login: nothing
import { json, bad, audit, gbp, cleanText, nowIso } from "./portal.js";
import { ensureLedger, book, match, reverse, linkPayout, unlinkPayout, addFact, getState, setState, modeOf, runAuto } from "./ledger.js";
import { syncStripe, stripeReadiness, STRIPE_ACCOUNTS } from "./fin-stripe.js";
import { syncWise, wiseReadiness, importStatement } from "./fin-wise.js";

import { expensesApi } from "./expenses.js";

const OWNER = "sheryar@nextgenca.co.uk";
export function finRole(env, email, isFiza) {
  const e = String(email || "").toLowerCase();
  if (isFiza) return "finance";
  const owners = env.DEV_MODE === "1" && env.FINANCE_OWNER ? String(env.FINANCE_OWNER).toLowerCase().split(",") : [OWNER];
  return owners.includes(e) ? "owner" : null;
}
const LATER = 90000;
async function locked(env, what, f) {
  const l = Number(await getState(env, "lock:" + what) || 0); if (Date.now() - l < LATER) return { error: "This is already running. Please wait a minute." };
  await setState(env, "lock:" + what, Date.now()); try { return await f(); } finally { await setState(env, "lock:" + what, 0); }
}
const run = (env, src, by) => locked(env, src, () => src === "wise" ? syncWise(env, by) : syncStripe(env, src === "stripe-old" ? "old" : "ltd", by));

// Called by the mail sync, which already runs all day. Does nothing until the owner has saved the keys. The old Stripe account is never read by itself.
export async function financeHourly(env, request) {
  try {
    if (!stripeReadiness(env, "ltd").ready && !String(env.WISE_READ_TOKEN || "").trim()) return;
    await ensureLedger(env);
    if (Date.now() - Number(await getState(env, "hourly") || 0) < 55 * 60000) return;
    await setState(env, "hourly", Date.now());
    if (stripeReadiness(env, "ltd").ready) await run(env, "stripe-ltd", "timer");
    if ((await wiseReadiness(env)).ready) await run(env, "wise", "timer");
    await runAuto(env, request);
  } catch (e) { console.log("finance hourly", e && e.message); }
}

const VIEWS = ["matched", "unmatched", "suggested", "part", "over", "dup", "refunds", "disputes", "fees", "payouts", "failed"];
const inc = t => t.kind === "payment" && t.state === "succeeded" && !t.views.has("payouts") && !(t.views.has("dup") && t.facts.twin);
function summary(b) {
  const G = b.tx.filter(t => t.currency === "GBP"), sum = (a, f) => a.reduce((n, t) => n + f(t), 0), out = {};
  for (const v of VIEWS) out[v] = { n: b.tx.filter(t => t.views.has(v)).length };
  const of = v => G.filter(t => t.views.has(v));
  for (const v of ["unmatched", "suggested", "dup", "failed"]) out[v].p = sum(of(v), t => t.gross_pence);
  out.matched.p = sum(of("matched"), t => t.used); out.over.p = sum(of("over"), t => t.used ? t.payable - t.used : Math.max(0, t.payable - (t.suggest[0] ? t.suggest[0].pence : 0)));
  out.part.p = sum(of("part"), t => t.used || t.payable); out.refunds.p = -sum(G.filter(t => t.kind === "refund"), t => t.gross_pence); out.disputes.p = -sum(G.filter(t => t.kind === "dispute"), t => t.gross_pence);
  out.fees.p = sum(of("fees"), t => t.fee_pence || 0); out.payouts.p = -sum(G.filter(t => t.kind === "payout"), t => t.gross_pence);
  const pays = G.filter(inc); out.all = { n: b.tx.length }; out.received = { n: pays.length, p: sum(pays, t => t.gross_pence), other: b.tx.filter(t => t.currency !== "GBP" && inc(t)).length };
  out.net = { p: out.received.p - out.refunds.p - out.disputes.p - out.fees.p };
  const due = b.inv.filter(i => i.status === "unpaid"); out.outstanding = { n: due.length, p: sum(due, i => b.mode === "live" ? Math.max(0, i.amount_pence - i.got) : i.amount_pence) }; out.said = { n: due.filter(i => i.client_says_paid_at).length };
  return out;
}
const row = t => ({ id: t.id, provider: t.provider, account: t.account, ext: t.external_id, kind: t.kind, state: t.state, at: t.at, gross: t.gross_pence, surcharge: t.surcharge_pence, fee: t.fee_pence, net: t.net_pence, currency: t.currency, method: t.method, payer: t.who, ref: t.ref, detail: t.detail, source: t.source,
  status: t.status, why: t.why, views: [...t.views], used: t.used, left: t.payable - t.used, refunded: t.refunded || 0, refund: t.kind !== "payment" || !t.refunded ? "" : t.refunded >= t.gross_pence ? "Refunded" : "Part refunded", disputed: t.disputed || "", exact: !!t.exact, suggest: t.suggest, payouts: t.payouts || [], payout: t.payout || null, twin: !!t.facts.twin && !t.facts.not_twin, parent: t.parent || null, counts: inc(t),
  client: [...new Set(t.alloc.filter(a => !a.reverses_id && !a.undone).map(a => a.client))].join(", "), client_ids: [...new Set(t.alloc.map(a => a.client_id).concat(t.suggest.map(x => x.client_id)).filter(Boolean))],
  alloc: t.alloc.map(a => ({ id: a.id, number: a.number, client: a.client, pence: a.pence, how: a.how, by: a.by, at: a.at, reason: a.reason, reverses: a.reverses_id, undone: a.undone })), notes: t.notes });

// The ledger against the invoices the portal already has. Reading only.
export function compare(b) {
  const paid = b.inv.filter(i => i.status === "paid"), out = [], say = (i, what, sev) => out.push({ id: i.id, number: i.number, client: i.client, client_id: i.client_id, pence: i.amount_pence, method: i.paid_method || "", paid_at: i.paid_at, what, sev });
  const card = i => /stripe/i.test(i.paid_method || "") && !/payment link/i.test(i.paid_method || "");
  for (const i of paid) {
    const t = b.tx.filter(x => x.suggest.some(s => s.invoice_id === i.id) && x.status === "Exact match");
    if (i.got === i.amount_pence) continue;
    if (i.got > 0) say(i, `Only ${gbp(i.got)} of ${gbp(i.amount_pence)} is matched to money received`, 2);
    else if (t.length) say(i, "Money found, not confirmed yet", 0);
    else say(i, card(i) ? "Marked paid by Stripe, but the payment is not in the ledger" : "Marked paid by staff, but no payment was found in the ledger", 1);
  }
  for (const i of b.inv.filter(x => x.status === "unpaid" && x.got >= x.amount_pence)) say(i, "Fully matched, but still marked unpaid", 2);
  const sum = a => a.reduce((n, i) => n + i.amount_pence, 0), by = {};
  for (const i of paid) { const k = card(i) ? "Card (Stripe)" : /bank/i.test(i.paid_method || "") ? "Bank transfer" : "Other"; const o = by[k] = by[k] || { n: 0, p: 0, matched: 0 }; o.n++; o.p += i.amount_pence; if (i.got === i.amount_pence) o.matched++; }
  const due = b.inv.filter(i => i.status === "unpaid");
  return { paid: { n: paid.length, p: sum(paid), matched: paid.filter(i => i.got === i.amount_pence).length }, unpaid: { n: due.length, p: sum(due) }, cancelled: b.inv.filter(i => i.status === "cancelled").length, by, items: out.sort((x, y) => y.sev - x.sev || String(y.paid_at).localeCompare(String(x.paid_at))) };
}

const cell = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
const money = p => p == null ? "" : (p / 100).toFixed(2);

export async function financeApi(env, request, s, sub, isFiza) {
  const role = finRole(env, s.email, isFiza), m = request.method; let x;
  if (!role) return bad("Your login does not have access to Finance.", 403);
  const owner = () => role === "owner", no = () => bad("Only the owner can do this.", 403);
  await ensureLedger(env);
  if (sub === "expenses" || sub.startsWith("expenses/")) return await expensesApi(env, request, s, role, sub);
  const B = async () => { try { return await request.json(); } catch (e) { return {}; } };

  if (sub === "" && m === "GET") {
    const b = await book(env), last = {};
    for (const r of (await env.DB.prepare("SELECT source, MAX(CASE WHEN ok = 1 THEN at END) AS ok_at, MAX(id) AS id FROM fin_syncs GROUP BY source").all()).results) { const l = await env.DB.prepare("SELECT at, ok, error, added FROM fin_syncs WHERE id = ?").bind(r.id).first(); last[r.source] = { okAt: r.ok_at, at: l.at, ok: !!l.ok, error: l.error || "", added: l.added }; }
    const ltd = stripeReadiness(env, "ltd"), old = stripeReadiness(env, "old"), wise = await wiseReadiness(env);
    const imports = (await env.DB.prepare("SELECT name, rows, added, known, by, at FROM fin_imports ORDER BY id DESC LIMIT 20").all()).results;
    return json({ role, mode: b.mode, auto: await getState(env, "auto") === "on", figures: summary(b), items: b.tx.slice().reverse().sort((p, q) => q.at.localeCompare(p.at)).slice(0, 3000).map(row),
      invoices: b.inv.slice().reverse().map(i => ({ id: i.id, number: i.number, client: i.client, client_id: i.client_id, client_no: i.client_no, service: i.description, pence: i.amount_pence, got: i.got, status: i.status, said: i.client_says_paid_at, at: i.created_at, paid_at: i.paid_at, method: i.paid_method })),
      sync: [{ key: "stripe-ltd", name: STRIPE_ACCOUNTS.ltd.name, ...ltd, last: last["stripe:ltd"] || null }, { key: "stripe-old", name: STRIPE_ACCOUNTS.old.name, once: true, done: !!JSON.parse(await getState(env, "stripe:old") || "{}").done, ...old, last: last["stripe:old"] || null }, { key: "wise", name: "Wise – read-only feed", ...wise, last: last.wise || null, refs: JSON.parse(await getState(env, "wise:refs") || "null") }],
      file: last.file || null, imports, wiseReadOnly: await getState(env, "wise_readonly") === "yes" });
  }
  if (sub === "compare" && m === "GET") return json(compare(await book(env)));
  if (sub === "match" && m === "POST") { const b = await B(), r = await match(env, request, s.email, Number(b.tx), b.parts); if (!r.error && cleanText(b.note, 500)) await addFact(env, Number(b.tx), "note", b.note, s.email); return r.error ? bad(r.error) : json(r); }
  if (sub === "link" && m === "POST") { const b = await B(), r = await linkPayout(env, request, s.email, Number(b.tx), Number(b.payout)); return r.error ? bad(r.error) : json(r); }
  if (sub === "note" && m === "POST") { const b = await B(), t = cleanText(b.text, 1000); if (!t) return bad("Write a note."); if (!(await env.DB.prepare("SELECT 1 FROM fin_tx WHERE id = ?").bind(Number(b.tx)).first())) return bad("Transaction not found.", 404); await addFact(env, Number(b.tx), "note", t, s.email); await audit(env, request, s.email, "finance_note", "tx#" + Number(b.tx)); return json({ ok: true }); }
  if (sub === "not-twin" && m === "POST") { const b = await B(); if (!(await env.DB.prepare("SELECT 1 FROM fin_facts WHERE tx_id = ? AND field = 'twin'").bind(Number(b.tx)).first())) return bad("Transaction not found.", 404); await addFact(env, Number(b.tx), "not_twin", "yes", s.email); await audit(env, request, s.email, "finance_two_payments", "tx#" + Number(b.tx)); return json({ ok: true }); }

  // ---------- owner only ----------
  if (sub === "reverse" && m === "POST") { if (!owner()) return no(); const b = await B(), why = cleanText(b.reason, 300); if (why.length < 3) return bad("Write the reason."); const r = b.link ? await unlinkPayout(env, request, s.email, Number(b.link), why) : await reverse(env, request, s.email, Number(b.entry), why); return r.error ? bad(r.error) : json(r); }
  if ((x = sub.match(/^sync\/(stripe-ltd|stripe-old|wise)$/)) && m === "POST") {
    if (!owner()) return no();
    const r = await run(env, x[1], s.email); if (r.error) return bad(r.error); const matched = await runAuto(env, request);
    await audit(env, request, s.email, "finance_sync", `${x[1]}: ${r.seen} read, ${r.added} new`); return json({ ok: true, ...r, matched });
  }
  if (sub === "import" && m === "POST") {
    if (!owner()) return no();
    const f = await request.formData(), file = f.get("file"); if (!file || typeof file === "string") return bad("Choose the CSV file."); if (file.size > 3e6) return bad("The file is larger than 3 MB. Export a shorter period.");
    const confirm = f.get("confirm") === "1"; let r;
    try { r = await locked(env, "file", async () => importStatement(env, file.name, await file.text(), s.email, confirm)); } catch (e) { return bad(String(e && e.message || "The file could not be read.")); }
    if (r.ok) { await audit(env, request, s.email, "finance_import", `${cleanText(file.name, 100)}: ${r.incoming} payments, ${r.added} new, ${r.known} already known`); r.matched = await runAuto(env, request); }
    return json(r, r.error ? 400 : 200);
  }
  if (sub === "settings" && m === "PUT") {
    if (!owner()) return no();
    const b = await B();
    for (const [k, on, off] of [["auto", "on", "off"], ["wise_readonly", "yes", "no"]]) if (typeof b[k] === "boolean") { const was = await getState(env, k), v = b[k] ? on : off; if (was !== v) { await setState(env, k, v); await audit(env, request, s.email, "finance_setting", `${k}: ${was || off} -> ${v}`); } }
    return json({ ok: true, auto: await getState(env, "auto") === "on" });
  }
  if (sub === "export" && m === "POST") {
    if (!owner()) return no();
    const b = await B(), want = Array.isArray(b.ids) ? new Set(b.ids.map(Number)) : null, bk = await book(env);
    const H = ["Transaction ID", "Provider", "Account", "Date and time", "Type", "Status", "Client", "Payer", "Reference", "Matched invoices", "Gross", "Card fee paid by client", "Processing fee", "Net", "Currency", "Method", "Matched amount", "Matched by", "Matched on", "Refund", "Dispute", "Notes"];
    const L = bk.tx.filter(t => !want || want.has(t.id)).reverse().map(t => { const r = row(t), on = r.alloc.filter(a => !a.reverses && !a.undone), z = on[on.length - 1]; return [r.ext, r.provider, r.account, r.at, r.kind, r.status, r.client, r.payer, r.ref, on.map(a => a.number + " " + money(a.pence)).join("; "), money(r.gross), money(r.surcharge), money(r.fee), money(r.net), r.currency, r.method, money(r.used), z ? z.by : "", z ? z.at : "", r.refund, r.disputed, r.notes.map(n => n.text).join(" | ")]; });
    await audit(env, request, s.email, "finance_export", L.length + " lines");
    return new Response("\uFEFF" + [H, ...L].map(l => l.map(cell).join(",")).join("\r\n"), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="NextGen transactions ${nowIso().slice(0, 10)}.csv"`, "cache-control": "no-store" } });
  }
  return bad("Not found.", 404);
}
