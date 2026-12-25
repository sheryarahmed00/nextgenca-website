// Payment ledger: every bank and card transaction once, and every match or correction as a new line.
// Nothing here can move money. The database itself refuses to change or delete a line (see the triggers).
//
// Preview mode (the default): matches are kept in the ledger only. No invoice changes and no email is sent.
// Live settling needs BOTH variables in Cloudflare: FINANCE_LIVE = "1" and FINANCE_LIVE_FROM = "YYYY-MM-DD" (older payments never settle anything).
import { nowIso, audit, gbp, cleanText, ensureClientNumbers } from "./portal.js";

export const isLive = env => env.FINANCE_LIVE === "1" && /^\d{4}-\d{2}-\d{2}$/.test(String(env.FINANCE_LIVE_FROM || ""));
export const modeOf = env => isLive(env) ? "live" : "preview";

let ready = false;
export async function ensureLedger(env) {
  if (ready) return;
  if (await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE name = 'fin_links_rules'").first()) { ready = true; return; } // everything is there
  await ensureClientNumbers(env);
  const T = [
    // gross = what the payer paid. surcharge = card fee the client paid on top of the invoice. fee = what the provider kept. Money going out is negative.
    `CREATE TABLE IF NOT EXISTS fin_tx (id INTEGER PRIMARY KEY AUTOINCREMENT, uid TEXT NOT NULL UNIQUE, provider TEXT NOT NULL, account TEXT NOT NULL, external_id TEXT NOT NULL, kind TEXT NOT NULL,
      state TEXT NOT NULL, at TEXT NOT NULL, gross_pence INTEGER NOT NULL, surcharge_pence INTEGER NOT NULL DEFAULT 0, fee_pence INTEGER, net_pence INTEGER, currency TEXT NOT NULL, method TEXT, payer TEXT,
      reference TEXT, parent_ext TEXT, detail TEXT, source TEXT NOT NULL, import_id INTEGER, created_at TEXT NOT NULL)`,
    // facts learned later (a reference from the statement file, a dispute's result): added, never overwritten; the newest counts
    "CREATE TABLE IF NOT EXISTS fin_facts (id INTEGER PRIMARY KEY AUTOINCREMENT, tx_id INTEGER NOT NULL, field TEXT NOT NULL, value TEXT NOT NULL, by TEXT NOT NULL, at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS fin_alloc (id INTEGER PRIMARY KEY AUTOINCREMENT, tx_id INTEGER NOT NULL, invoice_id INTEGER NOT NULL, pence INTEGER NOT NULL, mode TEXT NOT NULL, how TEXT NOT NULL, reverses_id INTEGER UNIQUE, reason TEXT, by TEXT NOT NULL, at TEXT NOT NULL)",
    // a Wise deposit that is a Stripe payout: a transfer between our own accounts
    "CREATE TABLE IF NOT EXISTS fin_links (id INTEGER PRIMARY KEY AUTOINCREMENT, tx_id INTEGER NOT NULL, payout_id INTEGER NOT NULL, undo INTEGER NOT NULL DEFAULT 0, reverses_id INTEGER UNIQUE, how TEXT NOT NULL, reason TEXT, by TEXT NOT NULL, at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS fin_imports (id INTEGER PRIMARY KEY AUTOINCREMENT, hash TEXT NOT NULL UNIQUE, name TEXT NOT NULL, rows INTEGER NOT NULL, added INTEGER NOT NULL, known INTEGER NOT NULL, by TEXT NOT NULL, at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS fin_syncs (id INTEGER PRIMARY KEY AUTOINCREMENT, source TEXT NOT NULL, at TEXT NOT NULL, ok INTEGER NOT NULL, seen INTEGER NOT NULL DEFAULT 0, added INTEGER NOT NULL DEFAULT 0, error TEXT, by TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS fin_state (k TEXT PRIMARY KEY, v TEXT NOT NULL, at TEXT NOT NULL)",
    // an invoice's payment details as they were before staff changed or removed them
    "CREATE TABLE IF NOT EXISTS fin_history (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, was TEXT NOT NULL, action TEXT NOT NULL, by TEXT NOT NULL, at TEXT NOT NULL)",
    "CREATE TABLE IF NOT EXISTS fin_receipts (invoice_id INTEGER PRIMARY KEY, at TEXT NOT NULL)",
    "CREATE INDEX IF NOT EXISTS i_fin_alloc_tx ON fin_alloc(tx_id)", "CREATE INDEX IF NOT EXISTS i_fin_alloc_inv ON fin_alloc(invoice_id)", "CREATE INDEX IF NOT EXISTS i_fin_facts ON fin_facts(tx_id)",
  ];
  for (const t of ["fin_tx", "fin_facts", "fin_alloc", "fin_links", "fin_imports", "fin_syncs", "fin_history", "fin_receipts"]) {
    T.push(`CREATE TRIGGER IF NOT EXISTS ${t}_keep BEFORE DELETE ON ${t} BEGIN SELECT RAISE(ABORT, 'ledger_line_kept'); END`);
    T.push(`CREATE TRIGGER IF NOT EXISTS ${t}_fixed BEFORE UPDATE ON ${t} BEGIN SELECT RAISE(ABORT, 'ledger_line_fixed'); END`);
  }
  // money rules, checked by the database at the moment of writing, so two people pressing at once cannot break them
  const s = (col, id) => `(SELECT COALESCE(SUM(pence),0) FROM fin_alloc WHERE ${col} = ${id} AND mode = NEW.mode)`;
  T.push(`CREATE TRIGGER IF NOT EXISTS fin_alloc_rules BEFORE INSERT ON fin_alloc WHEN NEW.reverses_id IS NULL BEGIN
    SELECT RAISE(ABORT, 'bad_amount') WHERE NEW.pence <= 0;
    SELECT RAISE(ABORT, 'not_a_payment') WHERE NOT EXISTS (SELECT 1 FROM fin_tx WHERE id = NEW.tx_id AND kind = 'payment' AND state = 'succeeded' AND currency = 'GBP');
    SELECT RAISE(ABORT, 'is_a_payout') WHERE EXISTS (SELECT 1 FROM fin_links l WHERE l.tx_id = NEW.tx_id AND l.undo = 0 AND NOT EXISTS (SELECT 1 FROM fin_links r WHERE r.reverses_id = l.id));
    SELECT RAISE(ABORT, 'bad_invoice') WHERE NOT EXISTS (SELECT 1 FROM invoices WHERE id = NEW.invoice_id AND status IN ('paid','unpaid'));
    SELECT RAISE(ABORT, 'more_than_payment') WHERE ${s("tx_id", "NEW.tx_id")} + NEW.pence > (SELECT gross_pence - surcharge_pence FROM fin_tx WHERE id = NEW.tx_id);
    SELECT RAISE(ABORT, 'more_than_invoice') WHERE ${s("invoice_id", "NEW.invoice_id")} + NEW.pence > (SELECT amount_pence FROM invoices WHERE id = NEW.invoice_id); END`);
  T.push(`CREATE TRIGGER IF NOT EXISTS fin_alloc_undo BEFORE INSERT ON fin_alloc WHEN NEW.reverses_id IS NOT NULL BEGIN
    SELECT RAISE(ABORT, 'bad_reversal') WHERE NOT EXISTS (SELECT 1 FROM fin_alloc a WHERE a.id = NEW.reverses_id AND a.reverses_id IS NULL AND a.pence = -NEW.pence AND a.tx_id = NEW.tx_id AND a.invoice_id = NEW.invoice_id AND a.mode = NEW.mode); END`);
  T.push(`CREATE TRIGGER IF NOT EXISTS fin_links_rules BEFORE INSERT ON fin_links WHEN NEW.reverses_id IS NULL BEGIN
    SELECT RAISE(ABORT, 'already_matched') WHERE (SELECT COALESCE(SUM(pence),0) FROM fin_alloc WHERE tx_id = NEW.tx_id) != 0;
    SELECT RAISE(ABORT, 'already_linked') WHERE EXISTS (SELECT 1 FROM fin_links l WHERE (l.tx_id = NEW.tx_id OR l.payout_id = NEW.payout_id) AND l.undo = 0 AND NOT EXISTS (SELECT 1 FROM fin_links r WHERE r.reverses_id = l.id));
    SELECT RAISE(ABORT, 'not_a_payout') WHERE NOT EXISTS (SELECT 1 FROM fin_tx p, fin_tx w WHERE p.id = NEW.payout_id AND p.kind = 'payout' AND w.id = NEW.tx_id AND w.provider = 'wise' AND w.kind = 'payment' AND w.gross_pence = -p.gross_pence AND w.currency = p.currency); END`);
  for (const q of T) await env.DB.prepare(q).run();
  ready = true;
}
const WHY = {
  more_than_payment: "That is more than is left of this payment.", more_than_invoice: "That is more than is still open on this invoice.", bad_amount: "Enter an amount above zero.",
  not_a_payment: "Only a completed payment in pounds can be matched to an invoice.", is_a_payout: "This is a Stripe payout, not a client payment.", bad_invoice: "This invoice is cancelled or does not exist.",
  bad_reversal: "This entry cannot be reversed.", already_matched: "This payment is matched to an invoice. Reverse that first.", already_linked: "One of the two is already linked.", not_a_payout: "The amount or currency is not the same as the payout.",
};
export function ruleText(e) {
  const m = String(e && e.message || e); const k = Object.keys(WHY).find(x => m.includes(x));
  return k ? WHY[k] : /UNIQUE/.test(m) ? "This was already done." : null;
}

export async function getState(env, k) { const r = await env.DB.prepare("SELECT v FROM fin_state WHERE k = ?").bind(k).first(); return r ? r.v : null; }
export async function setState(env, k, v) { await env.DB.prepare("INSERT INTO fin_state (k, v, at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v, at = excluded.at").bind(k, String(v), nowIso()).run(); }

const txLine = (env, t) => env.DB.prepare(`INSERT OR IGNORE INTO fin_tx (uid, provider, account, external_id, kind, state, at, gross_pence, surcharge_pence, fee_pence, net_pence, currency, method, payer, reference, parent_ext, detail, source, import_id, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).bind(`${t.provider}:${t.account}:${t.external_id}`, t.provider, t.account, t.external_id, t.kind, t.state || "succeeded", t.at, t.gross, t.surcharge || 0,
    t.fee ?? null, t.net ?? null, t.currency, t.method || null, cleanText(t.payer, 150) || null, cleanText(t.reference, 200) || null, t.parent || null, cleanText(t.detail, 300) || null, t.source, t.import_id || null, nowIso());
const inBatches = async (env, list) => { let n = 0; for (let i = 0; i < list.length; i += 50) for (const r of await env.DB.batch(list.slice(i, i + 50))) n += r.meta.changes || 0; return n; };
// Adds transactions, each one once. Returns how many are new.
export const addTxs = (env, list) => inBatches(env, list.map(t => txLine(env, t)));
const factLine = (env, id, field, value, by) => env.DB.prepare("INSERT INTO fin_facts (tx_id, field, value, by, at) VALUES (?, ?, ?, ?, ?)").bind(id, field, value, by, nowIso());
export const lastFacts = async env => { const m = new Map(); for (const f of (await env.DB.prepare("SELECT tx_id, field, value FROM fin_facts WHERE field != 'note' ORDER BY id").all()).results) m.set(f.tx_id + ":" + f.field, f.value); return m; };
// Later facts [{ id, field, value }], written only when different from the last one.
export async function addFacts(env, list, by, known) {
  known = known || await lastFacts(env); const todo = [];
  for (const f of list) { const v = cleanText(f.value, 1000), k = f.id + ":" + f.field; if (!v || known.get(k) === v) continue; known.set(k, v); todo.push(factLine(env, f.id, f.field, v, by)); }
  return inBatches(env, todo);
}
export async function addFact(env, id, field, value, by) { const v = cleanText(value, 1000); if (!v) return 0; if (field === "note") { await factLine(env, id, field, v, by).run(); return 1; } return addFacts(env, [{ id, field, value: v }], by); }
export async function logSync(env, source, r, by) {
  await env.DB.prepare("INSERT INTO fin_syncs (source, at, ok, seen, added, error, by) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(source, nowIso(), r.error ? 0 : 1, r.seen || 0, r.added || 0, r.error ? cleanText(r.error, 300) : null, by).run();
}
// Before staff change or remove an invoice's payment details: keep what was there.
export async function keepInvoice(env, inv, action, by) {
  try {
    await ensureLedger(env);
    await env.DB.prepare("INSERT INTO fin_history (invoice_id, was, action, by, at) VALUES (?, ?, ?, ?, ?)").bind(inv.id, JSON.stringify({ number: inv.number, client_id: inv.client_id, amount_pence: inv.amount_pence, description: inv.description, status: inv.status, paid_at: inv.paid_at, paid_method: inv.paid_method, created_at: inv.created_at }), action, by, nowIso()).run();
    return true;
  } catch (e) { console.log("invoice history", e && e.message); return false; }
}

export async function matchedPence(env, invoiceId) { await ensureLedger(env); const r = await env.DB.prepare("SELECT COALESCE(SUM(pence),0) AS p FROM fin_alloc WHERE invoice_id = ?").bind(invoiceId).first(); return r.p; }

// ---------- reading ----------
// Full invoice numbers in a text ("ngca inv 2026 0037" counts; "0037" or "INV 37" does not).
export function invoiceNumbers(text) {
  const out = new Set();
  for (const m of String(text || "").matchAll(/(?<![A-Z0-9])NGCA[\s\-_./]*INV[\s\-_./]*(\d{4})[\s\-_./]*(\d{4})(?!\d)/gi)) out.add(`NGCA-INV-${m[1]}-${m[2]}`);
  return [...out];
}
const words = s => new Set(String(s || "").toLowerCase().normalize("NFD").replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter(w => w.length > 2 && !/^(ltd|limited|llp|plc|the|and|mrs|miss|company|services)$/.test(w)));
export function sameName(a, b) { const x = words(a), y = words(b); if (!x.size || !y.size) return false; let n = 0; for (const w of x) if (y.has(w)) n++; return n >= Math.min(2, x.size, y.size); }
export const looksStripe = t => /(^|[^a-z])stripe([^a-z]|$)/i.test(`${t.payer || ""} ${t.reference || ""}`);
const dayGap = (a, b) => (Date.parse(a) - Date.parse(b)) / 864e5;

export async function book(env) {
  await ensureLedger(env);
  const mode = modeOf(env), all = async (q, ...b) => (await env.DB.prepare(q).bind(...b).all()).results;
  const [tx, facts, alloc, links, inv] = await Promise.all([
    all("SELECT * FROM fin_tx ORDER BY at, id"), all("SELECT * FROM fin_facts ORDER BY id"), all("SELECT * FROM fin_alloc WHERE mode = ? ORDER BY id", mode), all("SELECT * FROM fin_links ORDER BY id"),
    all("SELECT i.id, i.number, i.client_id, i.description, i.amount_pence, i.status, i.client_says_paid_at, i.paid_at, i.paid_method, i.created_at, c.name AS client, c.client_no, c.company FROM invoices i JOIN clients c ON c.id = i.client_id ORDER BY i.id"),
  ]);
  const byId = new Map(tx.map(t => [t.id, t])), iId = new Map(inv.map(i => [i.id, i])), iNo = new Map(inv.map(i => [i.number.toUpperCase(), i])), ext = new Map(tx.map(t => [`${t.account}:${t.external_id}`, t]));
  for (const t of tx) { t.facts = {}; t.notes = []; t.alloc = []; t.used = 0; t.refunded = 0; t.payable = t.gross_pence - t.surcharge_pence; }
  for (const i of inv) { i.got = 0; i.from = []; }
  for (const f of facts) { const t = byId.get(f.tx_id); if (!t) continue; if (f.field === "note") t.notes.push({ text: f.value, by: f.by, at: f.at }); else t.facts[f.field] = f.value; }
  const undone = new Set(alloc.filter(a => a.reverses_id).map(a => a.reverses_id));
  for (const a of alloc) {
    const t = byId.get(a.tx_id), i = iId.get(a.invoice_id); if (!t) continue;
    a.number = i ? i.number : "removed invoice"; a.client = i ? i.client : ""; a.client_id = i ? i.client_id : null; a.undone = undone.has(a.id);
    t.alloc.push(a); t.used += a.pence; if (i) { i.got += a.pence; if (!a.reverses_id && !a.undone) i.from.push(t.id); }
  }
  const linkUndone = new Set(links.filter(l => l.reverses_id).map(l => l.reverses_id));
  for (const l of links) if (!l.undo && !linkUndone.has(l.id)) { const w = byId.get(l.tx_id), p = byId.get(l.payout_id); if (w && p) { w.payout = { id: p.id, ext: p.external_id, link: l.id, by: l.by, at: l.at }; p.landed = w.id; } }
  for (const t of tx) {
    t.ref = t.facts.reference || t.reference || ""; t.who = t.payer || t.facts.payer || "";
    if (t.kind === "refund" && t.parent_ext) { const p = ext.get(`${t.account}:${t.parent_ext}`); if (p) { p.refunded += -t.gross_pence; t.parent = p.id; } }
    if (t.kind === "dispute" && t.parent_ext) { const p = ext.get(`${t.account}:${t.parent_ext}`); if (p) { t.parent = p.id; p.disputed = p.facts.dispute || "open"; } }
    if (t.facts.dispute) t.disputed = t.facts.dispute;
  }
  // what each payment is, oldest first, so of two payments for one invoice the second is the duplicate
  const claimed = new Map(), payouts = tx.filter(p => p.kind === "payout" && !p.landed);
  for (const t of tx) judge(t, { iNo, inv, claimed, payouts, byId, tx });
  return { mode, tx, inv, links };
}

function judge(t, c) {
  t.suggest = []; t.why = ""; const V = t.views = new Set();
  const set = (status, why) => { t.status = status; if (why) t.why = why; };
  if (t.fee_pence > 0 || t.kind === "fee") V.add("fees");
  if (t.kind === "payout") { V.add("payouts"); return set(["failed", "canceled"].includes(t.facts.payout) ? "Payout failed" : t.landed ? "Arrived in Wise" : "Payout sent"); }
  if (t.kind === "refund") { V.add("refunds"); return set("Refund"); }
  if (t.kind === "dispute") { V.add("disputes"); return set("Dispute"); }
  if (t.kind !== "payment") return set(t.kind === "fee" ? "Stripe fee" : "Other");
  if (t.state === "failed") { V.add("failed"); return set("Failed", t.detail || ""); }
  if (t.state !== "succeeded") return set("Pending");
  if (t.refunded > 0) V.add("refunds");
  if (t.disputed) V.add("disputes");
  if (t.payout) { V.add("payouts"); return set("Stripe payout", "Transfer from Stripe, not income"); }

  // a deposit that is, or may be, a payout from Stripe
  if (t.provider === "wise") {
    const near = c.payouts.filter(p => p.currency === t.currency && -p.gross_pence === t.gross_pence && dayGap(t.at, p.facts.arrival || p.at) >= -2 && dayGap(t.at, p.facts.arrival || p.at) <= 7);
    const sure = c.payouts.filter(p => -p.gross_pence === t.gross_pence && [p.external_id, p.facts.trace].some(x => x && t.ref.includes(x)));
    if (looksStripe(t) || sure.length || (near.length && !invoiceNumbers(`${t.ref} ${t.who}`).length)) {
      t.payouts = (sure.length ? sure : near).map(p => ({ id: p.id, ext: p.external_id, at: p.at, sure: sure.length === 1 }));
      if (looksStripe(t) || sure.length) { V.add("payouts"); return set("Stripe payout", sure.length === 1 ? "The payout number agrees. Confirm the link." : t.payouts.length ? "From Stripe. Choose the payout to confirm it." : "From Stripe, but no payout with this amount was found yet."); }
      t.why = "Same amount and date as a Stripe payout: check before matching. "; t.maybePayout = true;
    }
    if (t.facts.twin && !t.facts.not_twin) { V.add("dup"); return set("Duplicate", "The same payment may be in the statement file and in the Wise feed. Check it."); }
  }

  if (t.provider === "stripe" && /partner top-up PARTNER-\d+/i.test(t.ref) && !t.used) return set("Partner top-up", "Prepaid balance of a partner firm, not an invoice");
  const left = t.payable - t.used, nums = invoiceNumbers(`${t.ref} ${t.who}`), found = nums.map(n => c.iNo.get(n)).filter(Boolean);
  if (t.used > 0) {
    V.add("matched");
    const invs = t.alloc.filter(a => !a.reverses_id && !a.undone).map(a => c.inv.find(i => i.id === a.invoice_id)).filter(Boolean);
    if (left > 0) { V.add("over"); return set("Overpaid", gbp(left) + " is not matched to an invoice"); }
    if (invs.some(i => i.got < i.amount_pence)) { V.add("part"); return set("Part payment", invs.filter(i => i.got < i.amount_pence).map(i => gbp(i.amount_pence - i.got) + " still open on " + i.number).join(", ")); }
    return set("Matched");
  }
  const free = i => i.amount_pence - i.got - (c.claimed.get(i.id) || 0);
  const offer = (i, pence, why) => t.suggest.push({ invoice_id: i.id, number: i.number, client: i.client, client_id: i.client_id, pence, why });
  if (t.currency !== "GBP") { V.add("unmatched"); return set("Unmatched", "Paid in " + t.currency + ". Match by hand after conversion."); }
  if (found.length === 1 && nums.length === 1) {
    const i = found[0]; t.about = i.id;
    if (i.status === "cancelled") { V.add("unmatched"); return set("Unmatched", i.number + " is cancelled"); }
    const f = free(i);
    if (f <= 0) { V.add("dup"); V.add("unmatched"); return set("Duplicate", i.number + " already has its full payment"); }
    if (left === f && !t.maybePayout) {
      c.claimed.set(i.id, (c.claimed.get(i.id) || 0) + left); V.add("suggested"); offer(i, left, "Invoice number, currency and amount agree");
      t.exact = i.status === "unpaid"; return set("Exact match", i.status === "paid" ? i.number + " is already marked paid. This links the money to it." : "Ready to confirm");
    }
    V.add("suggested");
    if (left < f) { V.add("part"); c.claimed.set(i.id, (c.claimed.get(i.id) || 0) + left); offer(i, left, "Part payment: " + gbp(f - left) + " would stay open"); return set("Suggested", t.why + "Part payment for " + i.number); }
    if (left > f) { V.add("over"); c.claimed.set(i.id, (c.claimed.get(i.id) || 0) + f); offer(i, f, gbp(left - f) + " more than the invoice"); return set("Suggested", t.why + "More than " + i.number); }
    offer(i, left, "Invoice number and amount agree"); return set("Suggested", t.why);
  }
  if (nums.length > 1) {
    let rest = left; for (const i of found) { const p = Math.min(rest, Math.max(0, free(i))); if (i.status !== "cancelled" && p > 0) { offer(i, p, "Named in the reference"); rest -= p; } }
    V.add(t.suggest.length ? "suggested" : "unmatched"); t.split = true; return set(t.suggest.length ? "Suggested" : "Unmatched", "The reference names " + nums.length + " invoices");
  }
  // no usable number: a person decides. Name and amount only put likely invoices first.
  const bare = (t.ref.match(/\d{2,}/g) || []).map(Number);
  const like = c.inv.filter(i => i.status !== "cancelled" && free(i) > 0).map(i => {
    const nm = sameName(t.who, i.client) || sameName(t.who, i.company), am = free(i) === left, no = bare.includes(Number(i.number.slice(-4)));
    return { i, n: (nm ? 2 : 0) + (am ? 1 : 0) + (no ? 2 : 0), why: [nm && "same name", no && "short number in the reference", am && "same amount"].filter(Boolean).join(", "), ok: am || (nm && no) };
  }).filter(x => x.ok).sort((a, b) => b.n - a.n || dayGap(b.i.created_at, a.i.created_at)).slice(0, 3);
  for (const x of like) offer(x.i, Math.min(left, free(x.i)), x.why === "same amount" ? "Only the amount is the same: check carefully" : x.why[0].toUpperCase() + x.why.slice(1));
  V.add(like.length ? "suggested" : "unmatched");
  set(like.length ? "Suggested" : "Unmatched", t.why + (nums.length ? nums[0] + " does not exist" : t.ref ? "No full invoice number in the reference" : "No reference"));
}

// ---------- writing ----------
export async function match(env, request, by, txId, parts, how = "person") {
  await ensureLedger(env);
  const mode = modeOf(env), at = nowIso(), t = await env.DB.prepare("SELECT * FROM fin_tx WHERE id = ?").bind(txId).first();
  if (!t) return { error: "Transaction not found." };
  const list = (parts || []).map(p => ({ id: Number(p.invoice_id), pence: Math.round(Number(p.pence)) })).filter(p => p.id && Number.isFinite(p.pence));
  if (!list.length || list.length > 20) return { error: "Choose an invoice and an amount." };
  if (new Set(list.map(p => p.id)).size !== list.length) return { error: "Each invoice can be chosen once." };
  if (looksStripe(t) && t.provider === "wise") return { error: "This deposit comes from Stripe. Link it to the payout instead." };
  try { await env.DB.batch(list.map(p => env.DB.prepare("INSERT INTO fin_alloc (tx_id, invoice_id, pence, mode, how, by, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(txId, p.id, p.pence, mode, how, by, at))); }
  catch (e) { const w = ruleText(e); if (!w) throw e; return { error: w }; }
  await audit(env, request, by, "finance_matched", `tx#${txId} ${gbp(list.reduce((a, p) => a + p.pence, 0))} to ${list.map(p => "invoice#" + p.id).join(", ")} (${mode}, ${how})`);
  const settled = []; for (const p of list) if (await settle(env, request, by, p.id, t)) settled.push(p.id);
  return { ok: true, mode, settled };
}
export async function reverse(env, request, by, allocId, reason) {
  await ensureLedger(env);
  const a = await env.DB.prepare("SELECT * FROM fin_alloc WHERE id = ?").bind(allocId).first();
  if (!a) return { error: "Entry not found." };
  try { await env.DB.prepare("INSERT INTO fin_alloc (tx_id, invoice_id, pence, mode, how, reverses_id, reason, by, at) VALUES (?, ?, ?, ?, 'reversal', ?, ?, ?, ?)").bind(a.tx_id, a.invoice_id, -a.pence, a.mode, a.id, reason, by, nowIso()).run(); }
  catch (e) { const w = ruleText(e); if (!w) throw e; return { error: w }; }
  await audit(env, request, by, "finance_reversed", `entry#${a.id} tx#${a.tx_id} invoice#${a.invoice_id} ${gbp(a.pence)}: ${reason}`);
  return { ok: true };
}
export async function linkPayout(env, request, by, txId, payoutId, how = "person") {
  await ensureLedger(env);
  try { await env.DB.prepare("INSERT INTO fin_links (tx_id, payout_id, how, by, at) VALUES (?, ?, ?, ?, ?)").bind(txId, payoutId, how, by, nowIso()).run(); }
  catch (e) { const w = ruleText(e); if (!w) throw e; return { error: w }; }
  await audit(env, request, by, "finance_payout_linked", `tx#${txId} payout tx#${payoutId} (${how})`); return { ok: true };
}
export async function unlinkPayout(env, request, by, linkId, reason) {
  await ensureLedger(env);
  const l = await env.DB.prepare("SELECT * FROM fin_links WHERE id = ? AND undo = 0").bind(linkId).first(); if (!l) return { error: "Link not found." };
  try { await env.DB.prepare("INSERT INTO fin_links (tx_id, payout_id, undo, reverses_id, how, reason, by, at) VALUES (?, ?, 1, ?, 'reversal', ?, ?, ?)").bind(l.tx_id, l.payout_id, l.id, reason, by, nowIso()).run(); }
  catch (e) { const w = ruleText(e); if (!w) throw e; return { error: w }; }
  await audit(env, request, by, "finance_payout_unlinked", `link#${l.id} tx#${l.tx_id}: ${reason}`); return { ok: true };
}

// Live only: an unpaid invoice whose full amount is matched is marked paid, with the usual confirmation email, once ever.
async function settle(env, request, by, invoiceId, t) {
  if (!isLive(env) || t.at.slice(0, 10) < env.FINANCE_LIVE_FROM) return false;
  const i = await env.DB.prepare("SELECT id, amount_pence, status, (SELECT COALESCE(SUM(pence),0) FROM fin_alloc WHERE invoice_id = invoices.id AND mode = 'live') AS got FROM invoices WHERE id = ?").bind(invoiceId).first();
  if (!i || i.status !== "unpaid" || i.got !== i.amount_pence) return false;
  const first = await env.DB.prepare("INSERT OR IGNORE INTO fin_receipts (invoice_id, at) VALUES (?, ?)").bind(invoiceId, nowIso()).run();
  if (!first.meta.changes) return false; // a receipt was already issued for this invoice
  const { markInvoicePaid } = await import("./stripe.js");
  const r = await markInvoicePaid(env, request, invoiceId, t.provider === "wise" ? "Bank transfer (Wise)" : "Card (Stripe)", by, t.external_id);
  return !!(r.ok && !r.already);
}

// Exact matches only (number + GBP + full open amount + one unpaid invoice). In preview they stay in the ledger.
export async function runAuto(env, request) {
  if (await getState(env, "auto") !== "on") return 0;
  const b = await book(env); let n = 0;
  for (const t of b.tx) if (t.exact && t.suggest.length === 1) { const r = await match(env, request, "auto", t.id, t.suggest, "auto"); if (r.ok) n++; }
  return n;
}
