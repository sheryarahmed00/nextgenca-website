// Money received in Wise, from the read-only activity list and from statement files. Reading only: this file can send GET requests and nothing else.
// Secret, set by the owner in Cloudflare: WISE_READ_TOKEN, a token created in Wise with the "Read only" permission.
// Wise cannot tell us what a token may do, so the owner also confirms "read only" on the Finance page; without that nothing is read.
import { addTxs, addFacts, lastFacts, getState, setState, logSync, invoiceNumbers, sameName } from "./ledger.js";
import { sha256, nowIso } from "./portal.js";

export async function wiseReadiness(env) {
  if (!String(env.WISE_READ_TOKEN || "").trim()) return { ready: false, why: "The read-only token is not saved in Cloudflare yet (WISE_READ_TOKEN)." };
  if (await getState(env, "wise_readonly") !== "yes") return { ready: false, why: "The owner has not confirmed yet that this token was created as Read only." };
  return { ready: true };
}
async function get(env, path) {
  const base = env.DEV_MODE === "1" && env.FIN_WISE_BASE ? env.FIN_WISE_BASE : "https://api.wise.com/";
  const r = await fetch(base + path, { method: "GET", headers: { authorization: "Bearer " + String(env.WISE_READ_TOKEN).trim() } });
  if (!r.ok) throw new Error(r.status === 401 ? "Wise does not accept the token" : r.status === 403 ? "Wise does not allow this token to read the activity list" : "Wise answered " + r.status);
  return r.json();
}
const plain = s => String(s || "").replace(/<[^>]*>/g, "").replace(/\s+/g, " ").trim();
// "150 GBP", "+ 1,250.00 GBP" -> pence. Anything else is an error, never a guess.
export function moneyOf(text) {
  const m = plain(text).match(/^([+\-−])?\s*(\d{1,3}(?:,\d{3})*|\d+)(?:\.(\d{1,2}))?\s*([A-Z]{3})$/); if (!m) return null;
  return { pence: (Number(m[2].replace(/,/g, "")) * 100 + Number((m[3] || "").padEnd(2, "0"))) * (m[1] && m[1] !== "+" ? -1 : 1), currency: m[4] };
}

// The same payment can come from the feed and from a file. Same Wise number: the same line. Otherwise same day (one day either way), amount, currency and
// payer from the OTHER source: one candidate = the same payment (the reference is added to it); several = marked for a person.
async function storeAll(env, list, by) {
  const T = (await env.DB.prepare("SELECT id, external_id, source, at, gross_pence, currency, payer, reference FROM fin_tx WHERE provider = 'wise'").all()).results, F = await lastFacts(env);
  const byExt = new Map(T.map(t => [t.external_id, t])), alias = new Map(); for (const [k, v] of F) if (k.endsWith(":alias")) alias.set(v, Number(k.split(":")[0]));
  const byId = new Map(T.map(t => [t.id, t])), aliased = new Set(alias.values()), add = [], facts = [], twins = []; let known = 0;
  const ref = (o, t) => { if (t.reference && o.reference !== t.reference) facts.push({ id: o.id, field: "reference", value: t.reference }); known++; };
  for (const t of list) {
    const have = byExt.get(t.external_id);
    if (have) { if (have.gross_pence !== t.gross || have.currency !== t.currency) throw new Error("Wise number " + t.external_id + " is already in the ledger with another amount. Nothing was stored."); ref(have, t); continue; }
    if (alias.has(t.external_id)) { ref(byId.get(alias.get(t.external_id)), t); continue; }
    const near = T.filter(o => o.source !== t.source && o.gross_pence === t.gross && o.currency === t.currency && Math.abs(Date.parse(o.at) - Date.parse(t.at)) <= 36 * 36e5 && !aliased.has(o.id) && (!o.payer || !t.payer || sameName(o.payer, t.payer)));
    if (near.length === 1 && near[0].payer && t.payer) { facts.push({ id: near[0].id, field: "alias", value: t.external_id }); aliased.add(near[0].id); ref(near[0], t); continue; }
    add.push(t); if (near.length) twins.push([t.external_id, near.map(o => o.id).join(",")]);
  }
  const added = await addTxs(env, add);
  if (twins.length) { const ids = new Map((await env.DB.prepare("SELECT id, external_id FROM fin_tx WHERE provider = 'wise'").all()).results.map(t => [t.external_id, t.id])); for (const [x, v] of twins) facts.push({ id: ids.get(x), field: "twin", value: v }); }
  await addFacts(env, facts, by, F);
  return { added, known };
}

export async function syncWise(env, by, { max = 20 } = {}) {
  const rd = await wiseReadiness(env), out = { seen: 0, added: 0 };
  if (!rd.ready) return { error: rd.why, notReady: true };
  try {
    const started = nowIso(), last = await getState(env, "wise:last");
    let pid = await getState(env, "wise:profile");
    if (!pid) { const p = (await get(env, "v2/profiles")).filter(x => /business/i.test(x.type)); if (p.length !== 1) throw new Error(p.length + " business profiles found in Wise; exactly one is expected"); pid = String(p[0].id); await setState(env, "wise:profile", pid); }
    const since = last ? new Date(Date.parse(last) - 14 * 864e5).toISOString() : "2026-11-01T00:00:00.000Z";
    let cursor = "", pages = 0; const rows = [];
    do {
      const l = await get(env, `v1/profiles/${encodeURIComponent(pid)}/activities?size=100&since=${encodeURIComponent(since)}${cursor ? "&nextCursor=" + encodeURIComponent(cursor) : ""}`);
      if (!Array.isArray(l.activities)) throw new Error("The Wise activity list has a new format");
      rows.push(...l.activities); cursor = l.cursor || ""; pages++;
    } while (cursor && pages < max);
    if (cursor) throw new Error("More activity than can be read at once; upload a statement file for the older period");
    // read everything first; nothing is stored when one line cannot be understood
    // money in: a deposit, or a transfer shown with a plus. Money we added ourselves ("To GBP") and everything going out is left out.
    const isIn = a => a.status === "COMPLETED" && !/^To [A-Z]{3}$/.test(plain(a.title)) && (a.type === "BALANCE_DEPOSIT" || (a.type === "TRANSFER" && (/^\s*\+/.test(plain(a.primaryAmount)) || /<positive>/i.test(String(a.primaryAmount)))));
    const list = rows.filter(isIn).map(a => {
      const v = moneyOf(a.primaryAmount); if (!v || !a.resource || !a.resource.id || isNaN(Date.parse(a.createdOn))) throw new Error("A Wise deposit could not be read (new format). Nothing was stored.");
      const title = plain(a.title), note = plain(a.description), num = invoiceNumbers(title + " " + note)[0];
      return { provider: "wise", account: "wise", source: "wise", external_id: String(a.resource.id), kind: "payment", at: new Date(a.createdOn).toISOString(), gross: Math.abs(v.pence), fee: null, net: Math.abs(v.pence), currency: v.currency, method: "Bank transfer", payer: title, reference: num ? note || title : note, detail: "" };
    });
    out.seen = list.length; out.added = (await storeAll(env, list, "wise")).added;
    out.withRef = list.filter(t => invoiceNumbers(t.reference + " " + t.payer).length).length;
    await setState(env, "wise:last", started); await setState(env, "wise:refs", JSON.stringify({ deposits: list.length, withRef: out.withRef, at: started }));
    await logSync(env, "wise", out, by); return out;
  } catch (e) { out.error = String(e && e.message || e); await logSync(env, "wise", out, by); return out; }
}

// ---------- statement file ----------
export function readCsv(text) {
  const rows = []; let row = [], v = "", q = false; const s = String(text).replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { v += '"'; i++; } else q = false; } else v += c; }
    else if (c === '"') q = true; else if (c === ",") { row.push(v); v = ""; } else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(v); rows.push(row); row = []; v = ""; } else v += c;
  }
  if (q) throw new Error("The file ends in the middle of a line"); if (v || row.length) { row.push(v); rows.push(row); }
  return rows.filter(r => r.some(x => x.trim()));
}
function dateOf(s) {
  s = String(s || "").trim(); let m = s.match(/^(\d{2})[-/](\d{2})[-/](\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/); let d;
  if (m) d = [m[3], m[2], m[1], m[4] || "12", m[5] || "00", m[6] || "00"]; else { m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/); if (!m) return null; d = [m[1], m[2], m[3], m[4] || "12", m[5] || "00", m[6] || "00"]; }
  const t = new Date(`${d[0]}-${d[1]}-${d[2]}T${d[3]}:${d[4]}:${d[5]}.000Z`); return isNaN(t) || t.getUTCDate() !== Number(d[2]) ? null : t.toISOString();
}
const pence = s => { const m = String(s || "").trim().replace(/,/g, "").match(/^(-)?(\d+)(?:\.(\d{1,2})0*)?$/); return m ? (Number(m[2]) * 100 + Number((m[3] || "").padEnd(2, "0"))) * (m[1] ? -1 : 1) : null; };
// Two Wise exports are known: the balance statement and the transaction history. Only money coming in is kept; payments out are counted and left out.
export function parseStatement(text) {
  const rows = readCsv(text); if (rows.length < 2) throw new Error("The file has no transactions.");
  const h = rows[0].map(x => x.trim().toLowerCase()), col = (...n) => { for (const x of n) { const i = h.indexOf(x); if (i >= 0) return i; } return -1; };
  const A = { id: col("transferwise id", "wise id"), at: col("date time", "date"), day: col("date"), amt: col("amount"), cur: col("currency"), ref: col("payment reference"), who: col("payer name"), text: col("description"), fee: col("total fees") };
  const B = { id: col("id"), dir: col("direction"), st: col("status"), at: col("finished on", "created on"), amt: col("target amount (after fees)"), cur: col("target currency"), ref: col("reference"), who: col("source name") };
  const kind = A.id >= 0 && A.at >= 0 && A.amt >= 0 && A.cur >= 0 ? "statement" : B.id >= 0 && B.dir >= 0 && B.at >= 0 && B.amt >= 0 && B.cur >= 0 ? "history" : null;
  if (!kind) throw new Error("This is not a Wise statement (CSV). In Wise choose Statements, then CSV.");
  const items = [], errors = [], seen = new Set(); let out = 0, dup = 0; const C = kind === "statement" ? A : B;
  rows.slice(1).forEach((r, n) => {
    const line = n + 2, g = i => i < 0 ? "" : String(r[i] ?? "").trim();
    if (r.length !== h.length) return errors.push({ line, why: "The line has " + r.length + " columns, the header " + h.length });
    const amount = pence(g(C.amt)), at = dateOf(g(C.at)) || dateOf(g(A.day)), cur = g(C.cur).toUpperCase(), id = g(C.id);
    if (amount == null) return errors.push({ line, why: "Amount not readable: " + g(C.amt).slice(0, 30) });
    if (kind === "history" ? !/^in$/i.test(g(B.dir)) : amount <= 0) return void out++;
    if (kind === "history" && g(B.st) && !/^completed$/i.test(g(B.st))) return void out++;
    if (!at) return errors.push({ line, why: "Date not readable: " + g(C.at).slice(0, 30) });
    if (Date.parse(at) > Date.now() + 864e5) return errors.push({ line, why: "The date is in the future" });
    if (!/^[A-Z]{3}$/.test(cur)) return errors.push({ line, why: "Currency not readable" });
    if (!id) return errors.push({ line, why: "The Wise number is missing" });
    // conversions between own balances and fees are not payments from a client
    if (!g(C.who) && (/^(BALANCE|CARD|CASHBACK|INTEREST|FEE)[-_]/i.test(id) || /^(topped up|added money|money added)/i.test(g(A.text)))) return void out++;
    const ext = (id.match(/(\d+)$/) || [, id])[1]; if (seen.has(ext)) return void dup++; seen.add(ext);
    const text = g(A.text), who = g(C.who) || ((text.match(/received money from (.+?)(?: with reference|$)/i) || [])[1] || "");
    const ref = g(C.ref) || ((text.match(/with reference (.+)$/i) || [])[1] || "");
    items.push({ provider: "wise", account: "wise", source: "file", external_id: ext, kind: "payment", at, gross: amount, fee: kind === "statement" ? Math.abs(pence(g(A.fee)) || 0) : null, net: amount, currency: cur, method: "Bank transfer", payer: who, reference: ref, detail: text });
  });
  return { kind, items, errors, out, dup, lines: rows.length - 1 };
}
export async function importStatement(env, name, text, by, confirm) {
  const p = parseStatement(text), hash = await sha256(text), old = await env.DB.prepare("SELECT at, by FROM fin_imports WHERE hash = ?").bind(hash).first();
  const info = { kind: p.kind, lines: p.lines, incoming: p.items.length, out: p.out, repeated: p.dup, errors: p.errors.slice(0, 20), bad: p.errors.length, withRef: p.items.filter(i => invoiceNumbers(i.reference).length).length, total: p.items.filter(i => i.currency === "GBP").reduce((a, i) => a + i.gross, 0),
    from: p.items.map(i => i.at).sort()[0] || null, to: p.items.map(i => i.at).sort().pop() || null };
  if (old) return { ...info, error: "This file was already imported on " + old.at.slice(0, 10) + "." };
  if (p.errors.length) return { ...info, error: "Nothing was imported: " + p.errors.length + " line(s) could not be read." };
  if (!p.items.length) return { ...info, error: "No incoming payment in this file." };
  if (!confirm) return { ...info, check: true };
  const { added, known } = await storeAll(env, p.items, by);
  await env.DB.prepare("INSERT INTO fin_imports (hash, name, rows, added, known, by, at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(hash, String(name || "statement.csv").slice(0, 120), p.items.length, added, known, by, nowIso()).run();
  await logSync(env, "file", { seen: p.items.length, added }, by);
  return { ...info, ok: true, added, known };
}
