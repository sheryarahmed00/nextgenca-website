// What NextGen spends, job by job, and the profit that is left. Records only: nothing here can pay anyone.
// Lines are never changed or deleted (the database refuses it); a wrong line is cancelled with a reason and stays on record.
//   owner (Sheryar): everything.  finance (Fiza): adds expenses and sees them; no profit, no cancelling, no paying back.
import { json, bad, audit, gbp, cleanText, cleanDate, nowIso, parsePence, checkUpload, sniffOk, downloadResponse, files, randomToken, ensureClientNumbers } from "./portal.js";
import { book } from "./ledger.js";

export const CATEGORIES = ["Software and subscriptions", "ID checks", "Advertising and marketing", "Government and filing fees", "Insurance and professional fees", "Help from others", "Office, phone and internet", "Equipment", "Travel", "Training", "Bank charges", "Other"];
const PAID_FROM = { business: "Business account", sheryar: "Sheryar's own money", fiza: "Fiza's own money" };
let ready = false;
export async function ensureExpenses(env) {
  if (ready) return;
  if (await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE name = 'exp_events_fixed'").first()) { ready = true; return; }
  await ensureClientNumbers(env);
  const T = [
    "CREATE TABLE IF NOT EXISTS expenses (id INTEGER PRIMARY KEY AUTOINCREMENT, day TEXT NOT NULL, pence INTEGER NOT NULL CHECK (pence > 0), supplier TEXT NOT NULL, category TEXT NOT NULL, what TEXT, invoice_id INTEGER, paid_from TEXT NOT NULL, receipt_key TEXT, receipt_name TEXT, receipt_type TEXT, by TEXT NOT NULL, at TEXT NOT NULL)",
    // kind: cancel (of an expense), payback (money given back to a person), payback_cancel
    "CREATE TABLE IF NOT EXISTS exp_events (id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, expense_id INTEGER, ref_id INTEGER, person TEXT, pence INTEGER, day TEXT, reason TEXT, by TEXT NOT NULL, at TEXT NOT NULL)",
    "CREATE UNIQUE INDEX IF NOT EXISTS u_exp_cancel ON exp_events(expense_id) WHERE kind = 'cancel'", "CREATE UNIQUE INDEX IF NOT EXISTS u_exp_pb ON exp_events(ref_id) WHERE kind = 'payback_cancel'", "CREATE INDEX IF NOT EXISTS i_exp_inv ON expenses(invoice_id)",
  ];
  for (const t of ["expenses", "exp_events"]) T.push(`CREATE TRIGGER IF NOT EXISTS ${t}_keep BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, 'line_kept'); END`, `CREATE TRIGGER IF NOT EXISTS ${t}_fixed BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, 'line_fixed'); END`);
  for (const q of T) await env.DB.prepare(q).run();
  ready = true;
}
const ukDay = at => { const s = String(at || ""); if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s; const d = new Date(s); return isNaN(d) ? "" : new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).format(d); };
const rows = async (env, q) => { try { return (await env.DB.prepare(q).all()).results; } catch (e) { return []; } }; // a part of the portal that was never used has no table yet

async function spent(env) {
  await ensureExpenses(env);
  const [ex, ev] = await Promise.all([rows(env, "SELECT e.*, i.number, i.client_id, c.name AS client, c.client_no FROM expenses e LEFT JOIN invoices i ON i.id = e.invoice_id LEFT JOIN clients c ON c.id = i.client_id ORDER BY e.day DESC, e.id DESC"), rows(env, "SELECT * FROM exp_events ORDER BY id")]);
  const off = new Map(ev.filter(x => x.kind === "cancel").map(x => [x.expense_id, x])), gone = new Map(ev.filter(x => x.kind === "payback_cancel").map(x => [x.ref_id, x]));
  const items = ex.map(e => ({ id: e.id, day: e.day, pence: e.pence, supplier: e.supplier, category: e.category, what: e.what || "", invoice_id: e.invoice_id, number: e.number || "", client: e.client || "", client_no: e.client_no, client_id: e.client_id, paid_from: e.paid_from, receipt: e.receipt_name || "", by: e.by, at: e.at, cancelled: off.has(e.id) ? { reason: off.get(e.id).reason, by: off.get(e.id).by, at: off.get(e.id).at } : null }));
  const back = ev.filter(x => x.kind === "payback").map(x => ({ id: x.id, person: x.person, pence: x.pence, day: x.day, note: x.reason || "", by: x.by, at: x.at, cancelled: gone.has(x.id) ? { reason: gone.get(x.id).reason, by: gone.get(x.id).by } : null })).reverse();
  const owed = {}; for (const p of ["sheryar", "fiza"]) owed[p] = items.filter(e => e.paid_from === p && !e.cancelled).reduce((a, e) => a + e.pence, 0) - back.filter(b => b.person === p && !b.cancelled).reduce((a, b) => a + b.pence, 0);
  return { items, back, owed };
}
// Costs the portal already knows: outsourced work marked Paid, cashback paid to clients, Stripe's real fees (once Stripe is connected).
async function known(env) {
  const out = [];
  for (const a of await rows(env, "SELECT j.id, j.fee_pence, j.paid_at, j.updated_at, j.service, a.name, s.invoice_id FROM associate_jobs j JOIN associates a ON a.id = j.associate_id LEFT JOIN services s ON s.id = j.service_id WHERE j.status = 'Paid' AND j.fee_pence > 0")) out.push({ key: "Outsourcing", day: ukDay(a.paid_at || a.updated_at), pence: a.fee_pence, text: a.name + ": " + a.service, invoice_id: a.invoice_id || null });
  for (const r of await rows(env, "SELECT reward_pence, paid_at FROM referral_rewards WHERE status = 'paid' AND reward_pence > 0")) out.push({ key: "Referral cashback", day: ukDay(r.paid_at), pence: r.reward_pence, text: "Cashback to a client", invoice_id: null });
  return out;
}
const jobsList = env => rows(env, "SELECT i.id, i.number, i.amount_pence, i.paid_at, i.created_at, i.paid_method, i.description, i.client_id, c.name AS client, c.client_no, COALESCE(e.service, i.description) AS service FROM invoices i JOIN clients c ON c.id = i.client_id LEFT JOIN engagements e ON e.id = i.engagement_id WHERE i.status = 'paid' ORDER BY i.paid_at DESC, i.id DESC");

// Cash basis: money counted on the day it was received or spent. Before tax.
export async function profit(env, from, to) {
  const [sp, auto, inv, b, led] = await Promise.all([spent(env), known(env), jobsList(env), book(env), rows(env, "SELECT kind, amount_pence, at FROM partner_ledger")]);
  const inR = d => (!from || d >= from) && (!to || d <= to), lines = []; // every line: { side, key, day, pence, invoice_id }
  for (const i of inv) lines.push({ side: "in", key: "Client invoices", day: ukDay(i.paid_at || i.created_at), pence: i.amount_pence, invoice_id: i.id });
  for (const l of led) if (["charge", "refund"].includes(l.kind)) lines.push({ side: "in", key: "Partner firms' work", day: ukDay(l.at), pence: -l.amount_pence });
  const jobOf = t => (t.alloc.find(a => !a.reverses_id && !a.undone) || {}).invoice_id || (t.status === "Exact match" && t.suggest[0] ? t.suggest[0].invoice_id : null), withFee = new Set();
  for (const t of b.tx) {
    if (t.currency !== "GBP") continue; const day = ukDay(t.at), job = t.kind === "payment" ? jobOf(t) : t.parent ? jobOf(b.tx.find(x => x.id === t.parent)) : null;
    if (t.kind === "refund" || t.kind === "dispute") lines.push({ side: "in", key: t.kind === "refund" ? "Refunds to clients" : "Disputed card payments", day, pence: t.gross_pence, invoice_id: job });
    if (t.fee_pence) { lines.push({ side: "out", key: "Stripe fees", day, pence: t.fee_pence, invoice_id: job }); if (job) withFee.add(job); }
    if (t.surcharge_pence && t.kind === "payment" && t.state === "succeeded") lines.push({ side: "in", key: "Card fees paid by clients", day, pence: t.surcharge_pence, invoice_id: job });
  }
  for (const a of auto) lines.push({ side: "out", ...a });
  for (const e of sp.items) if (!e.cancelled) lines.push({ side: "out", key: e.category, day: e.day, pence: e.pence, invoice_id: e.invoice_id, own: 1 });
  const sum = l => l.reduce((a, x) => a + x.pence, 0), group = l => { const m = new Map(); for (const x of l) { const g = m.get(x.key) || { key: x.key, pence: 0, n: 0, own: !!x.own }; g.pence += x.pence; g.n++; m.set(x.key, g); } return [...m.values()].sort((p, q) => q.pence - p.pence); };
  const now = lines.filter(l => inR(l.day)), I = now.filter(l => l.side === "in"), O = now.filter(l => l.side === "out");
  const months = new Map(); for (const l of lines) { const k = l.day.slice(0, 7); if (!k) continue; const m = months.get(k) || { month: k, income: 0, costs: 0 }; m[l.side === "in" ? "income" : "costs"] += l.pence; months.set(k, m); }
  // a job shows everything it brought and cost, whenever that was
  const jobs = inv.filter(i => inR(ukDay(i.paid_at || i.created_at))).map(i => { const L = lines.filter(l => l.invoice_id === i.id), income = sum(L.filter(l => l.side === "in")), costs = sum(L.filter(l => l.side === "out")); return { id: i.id, number: i.number, client: i.client, client_no: i.client_no, client_id: i.client_id, service: String(i.service).split(" · ")[0].split(" — ")[0], day: ukDay(i.paid_at || i.created_at), income, costs, profit: income - costs }; });
  const cards = inv.filter(i => inR(ukDay(i.paid_at || i.created_at)) && /stripe/i.test(i.paid_method || "") && !withFee.has(i.id)).length;
  return { from, to, income: sum(I), costs: sum(O), profit: sum(I) - sum(O), in: group(I), out: group(O), general: sum(O.filter(l => !l.invoice_id)), months: [...months.values()].sort((p, q) => q.month.localeCompare(p.month)).slice(0, 12), jobs, feesUnknown: cards, owed: sp.owed };
}
// for the Jobs screen: what each job has cost so far
export async function jobCosts(env) {
  const [sp, auto] = await Promise.all([spent(env), known(env)]), m = new Map();
  for (const x of [...sp.items.filter(e => !e.cancelled), ...auto]) if (x.invoice_id) m.set(x.invoice_id, (m.get(x.invoice_id) || 0) + x.pence);
  return m;
}

const cell = v => { let s = String(v ?? ""); if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s; return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
export async function expensesApi(env, request, s, role, sub) {
  const m = request.method, owner = role === "owner", no = () => bad("Only the owner can do this.", 403), u = new URL(request.url); let x;
  await ensureExpenses(env);
  const B = async () => { try { return await request.json(); } catch (e) { return {}; } };
  if (sub === "expenses" && m === "GET") {
    const sp = await spent(env), jobs = (await jobsList(env)).map(i => ({ id: i.id, label: i.number + " · " + i.client + " · " + String(i.service).split(" · ")[0].slice(0, 60) }));
    return json({ role, categories: CATEGORIES, paidFrom: PAID_FROM, items: sp.items, back: owner ? sp.back : [], owed: owner ? sp.owed : null, jobs });
  }
  if (sub === "expenses" && m === "POST") {
    const f = await request.formData(), g = k => { const v = f.get(k); return typeof v === "string" ? v : ""; };
    const pence = parsePence(g("amount")), day = cleanDate(g("day")), supplier = cleanText(g("supplier"), 100), cat = g("category"), from = g("paid_from"), job = Number(g("invoice_id")) || null;
    if (!pence) return bad("Enter the amount."); if (!day) return bad("Choose the date."); if (day > ukDay(new Date(Date.now() + 864e5).toISOString())) return bad("The date is in the future.");
    if (!supplier) return bad("Write who was paid."); if (!CATEGORIES.includes(cat)) return bad("Choose what kind of cost it is."); if (!Object.hasOwn(PAID_FROM, from)) return bad("Choose whose money paid for it.");
    if (job && !(await env.DB.prepare("SELECT 1 FROM invoices WHERE id = ?").bind(job).first())) return bad("This job does not exist.");
    if (g("again") !== "1" && await env.DB.prepare("SELECT 1 FROM expenses e WHERE e.day = ? AND e.pence = ? AND LOWER(e.supplier) = LOWER(?) AND NOT EXISTS (SELECT 1 FROM exp_events v WHERE v.kind = 'cancel' AND v.expense_id = e.id)").bind(day, pence, supplier).first()) return json({ error: "The same cost (" + supplier + ", " + gbp(pence) + ", same day) is already there.", twice: true }, 409);
    const file = f.get("receipt"); let key = null, chk = null;
    if (file && typeof file !== "string" && file.size) { chk = checkUpload(file); if (chk.error) return bad(chk.error); if (!(await sniffOk(file, chk.ext))) return bad("This receipt file does not look right. Please send a photo or a PDF."); key = `expenses/${day.slice(0, 7)}/${randomToken(16)}.${chk.ext}`; await files(env).put(key, file, chk.type); }
    const r = await env.DB.prepare("INSERT INTO expenses (day, pence, supplier, category, what, invoice_id, paid_from, receipt_key, receipt_name, receipt_type, by, at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(day, pence, supplier, cat, cleanText(g("what"), 300) || null, job, from, key, chk ? chk.name : null, chk ? chk.type : null, s.email, nowIso()).run();
    await audit(env, request, s.email, "expense_added", `expense#${r.meta.last_row_id} ${gbp(pence)} ${supplier} (${cat}, ${PAID_FROM[from]})${job ? " invoice#" + job : ""}`);
    return json({ ok: true, id: r.meta.last_row_id });
  }
  if ((x = sub.match(/^expenses\/(\d+)\/receipt$/)) && m === "GET") {
    const e = await env.DB.prepare("SELECT receipt_key, receipt_name, receipt_type FROM expenses WHERE id = ?").bind(Number(x[1])).first(); if (!e || !e.receipt_key) return bad("No receipt here.", 404);
    const b = await files(env).get(e.receipt_key); return b ? downloadResponse(b, e.receipt_name, e.receipt_type) : bad("The file could not be found.", 404);
  }
  if ((x = sub.match(/^expenses\/(\d+)\/cancel$/)) && m === "POST") {
    if (!owner) return no(); const why = cleanText((await B()).reason, 300), id = Number(x[1]); if (why.length < 3) return bad("Write the reason.");
    if (!(await env.DB.prepare("SELECT 1 FROM expenses WHERE id = ?").bind(id).first())) return bad("Not found.", 404);
    try { await env.DB.prepare("INSERT INTO exp_events (kind, expense_id, reason, by, at) VALUES ('cancel', ?, ?, ?, ?)").bind(id, why, s.email, nowIso()).run(); } catch (e) { if (/UNIQUE/.test(String(e && e.message))) return bad("It is already cancelled."); throw e; }
    await audit(env, request, s.email, "expense_cancelled", `expense#${id}: ${why}`); return json({ ok: true });
  }
  if (sub === "expenses/payback" && m === "POST") {
    if (!owner) return no(); const b = await B(), pence = parsePence(b.amount), day = cleanDate(b.day), p = b.person; if (!["sheryar", "fiza"].includes(p)) return bad("Choose who was paid back."); if (!pence) return bad("Enter the amount."); if (!day) return bad("Choose the date.");
    const o = (await spent(env)).owed[p]; if (pence > o) return bad("Only " + gbp(Math.max(0, o)) + " is still to pay back.");
    await env.DB.prepare("INSERT INTO exp_events (kind, person, pence, day, reason, by, at) VALUES ('payback', ?, ?, ?, ?, ?, ?)").bind(p, pence, day, cleanText(b.note, 200) || null, s.email, nowIso()).run();
    await audit(env, request, s.email, "expense_paid_back", `${p} ${gbp(pence)}`); return json({ ok: true });
  }
  if ((x = sub.match(/^expenses\/payback\/(\d+)\/cancel$/)) && m === "POST") {
    if (!owner) return no(); const why = cleanText((await B()).reason, 300), id = Number(x[1]); if (why.length < 3) return bad("Write the reason.");
    if (!(await env.DB.prepare("SELECT 1 FROM exp_events WHERE id = ? AND kind = 'payback'").bind(id).first())) return bad("Not found.", 404);
    try { await env.DB.prepare("INSERT INTO exp_events (kind, ref_id, reason, by, at) VALUES ('payback_cancel', ?, ?, ?, ?)").bind(id, why, s.email, nowIso()).run(); } catch (e) { if (/UNIQUE/.test(String(e && e.message))) return bad("It is already cancelled."); throw e; }
    await audit(env, request, s.email, "expense_payback_cancelled", `payback#${id}: ${why}`); return json({ ok: true });
  }
  if (sub === "expenses/profit" && m === "GET") { if (!owner) return no(); return json(await profit(env, cleanDate(u.searchParams.get("from")), cleanDate(u.searchParams.get("to")))); }
  if (sub === "expenses/export" && m === "POST") {
    if (!owner) return no(); const b = await B(), p = await profit(env, cleanDate(b.from), cleanDate(b.to)), M = v => (v / 100).toFixed(2), sp = (await spent(env)).items.filter(e => (!p.from || e.day >= p.from) && (!p.to || e.day <= p.to));
    const L = [["NextGen profit and loss", (p.from || "start") + " to " + (p.to || ukDay(nowIso()))], [], ["Income"], ...p.in.map(g => [g.key, M(g.pence)]), ["Total income", M(p.income)], [], ["Costs"], ...p.out.map(g => [g.key, M(g.pence)]), ["Total costs", M(p.costs)], [], ["Profit before tax", M(p.profit)], [], ["Jobs"], ["Invoice", "Client", "Service", "Paid on", "Income", "Costs", "Profit"], ...p.jobs.map(j => [j.number, j.client, j.service, j.day, M(j.income), M(j.costs), M(j.profit)]),
      [], ["Expenses"], ["Date", "Paid to", "Kind", "Details", "Job", "Client", "Paid from", "Amount", "Receipt", "Added by", "Cancelled"], ...sp.map(e => [e.day, e.supplier, e.category, e.what, e.number, e.client, PAID_FROM[e.paid_from], M(e.pence), e.receipt ? "Yes" : "No", e.by, e.cancelled ? e.cancelled.reason : ""])];
    await audit(env, request, s.email, "finance_export", "profit and loss");
    return new Response("\uFEFF" + L.map(l => l.map(cell).join(",")).join("\r\n"), { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "no-store" } });
  }
  return bad("Not found.", 404);
}
