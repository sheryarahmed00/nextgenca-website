// CRM: one record per piece of possible business (not per person), on top of what the portal already has.
// Emails, website forms, calls, quotes, invoices and clients stay where they are; this file reads them and works out where each
// opportunity stands. Nothing here writes to a client: follow-ups are drafts, and only a staff member sends them.
import { nowIso, cleanText, ensureDocExtras, ensureClientNumbers } from "./portal.js";
import { ensureEnquirySchema, needsReply, isAutomatic, waitingSince } from "./enquiries.js";
import { ensureQuoteTables, expireQuotes } from "./autoflow.js";
import { ensureChat } from "./chat.js";
import { nextOpen, isOpen, openMinutes } from "./crm-time.js";

export const SOURCES = ["Website", "Sheryar's Gmail", "Fiza's Gmail", "WhatsApp", "Bark", "Fiverr", "Upwork", "Google Business Profile", "Facebook", "LinkedIn", "Client referral", "Manual", "Other"];
export const STAGES = ["New Enquiry", "Awaiting Our Reply", "Contacted", "Awaiting Client Reply", "Consultation Booked", "Consultation Completed", "Quotation Sent", "Follow-up Required", "Quotation Accepted", "Onboarding in Progress", "Payment Pending", "Converted / Paid", "On Hold", "Lost / Declined", "Spam / Irrelevant"];
const [NEW, OURS, CONTACTED, THEIRS, BOOKED, CALLED, QUOTED, FOLLOW, ACCEPTED, ONBOARD, PAY, WON, HOLD, LOST, SPAM] = STAGES;
export { WON, HOLD, LOST, SPAM, PAY, ONBOARD, ACCEPTED, QUOTED, NEW, BOOKED };
export const CLOSED = [WON, LOST, SPAM];
const BEFORE = [NEW, OURS, CONTACTED, THEIRS, BOOKED, CALLED, QUOTED, FOLLOW];
export const PEOPLE = ["Sheryar", "Fiza"];
export const LOST_WHY = ["Price", "Chose another accountant", "No answer from the client", "No longer needs it", "We do not offer this", "Other"];
export const KINDS = { f1: "First follow-up", f2: "Second follow-up", f3: "Final follow-up", q1: "First quote follow-up", q2: "Second quote follow-up", q3: "Final quote follow-up", pay: "Payment follow-up", after: "After the consultation", missed: "Missed consultation", later: "Contact again (they asked)", hand: "Follow-up" };
export const RULES = { on: true, alert: 60, steps: [24, 72, 168], pay: 72, from: 9, to: 18, days: [1, 2, 3, 4, 5], bank: true, closed: [], push: true };

let ready = false;
export async function ensureCrm(env) {
  if (ready) return;
  if (await env.DB.prepare("SELECT 1 FROM sqlite_master WHERE name = 'crm_lead_del'").first()) { ready = true; return; }
  await ensureEnquirySchema(env); await ensureQuoteTables(env); await ensureChat(env); await ensureDocExtras(env); await ensureClientNumbers(env);
  const T = s => env.DB.prepare("CREATE TABLE IF NOT EXISTS " + s), X = s => env.DB.prepare("CREATE INDEX IF NOT EXISTS " + s);
  await env.DB.batch([
    T(`crm_leads (id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL UNIQUE, email TEXT, phone TEXT, name TEXT, company TEXT, source TEXT NOT NULL, service TEXT, about TEXT, assigned TEXT, value_pence INTEGER, tz TEXT,
      stage TEXT NOT NULL, stage_by TEXT NOT NULL, stage_at TEXT NOT NULL, lost_why TEXT, notes TEXT, prefer TEXT, opt_out INTEGER NOT NULL DEFAULT 0, auto_off INTEGER NOT NULL DEFAULT 0, test INTEGER NOT NULL DEFAULT 0,
      historic INTEGER NOT NULL DEFAULT 0, merged_into INTEGER, alerted_for TEXT, seen_at TEXT, created_at TEXT NOT NULL, added_at TEXT NOT NULL, added_by TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    X("i_crm_email ON crm_leads(email)"),
    T("crm_quotes (quote_id INTEGER PRIMARY KEY, lead_id INTEGER NOT NULL, at TEXT NOT NULL)"),
    T("crm_events (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, at TEXT NOT NULL, by TEXT NOT NULL, kind TEXT NOT NULL, text TEXT NOT NULL, old TEXT, new TEXT)"), X("i_crm_ev ON crm_events(lead_id, id)"),
    T("crm_comms (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, at TEXT NOT NULL, channel TEXT NOT NULL, side TEXT NOT NULL, text TEXT NOT NULL, by TEXT NOT NULL, added_at TEXT NOT NULL)"), X("i_crm_cm ON crm_comms(lead_id)"),
    T("crm_followups (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, kind TEXT NOT NULL, k TEXT NOT NULL UNIQUE, due_at TEXT NOT NULL, note TEXT, status TEXT NOT NULL DEFAULT 'open', moved INTEGER NOT NULL DEFAULT 0, why TEXT, by TEXT NOT NULL, created_at TEXT NOT NULL, closed_at TEXT)"), X("i_crm_fu ON crm_followups(lead_id)"),
    T("crm_appts (id INTEGER PRIMARY KEY AUTOINCREMENT, lead_id INTEGER NOT NULL, at TEXT NOT NULL, minutes INTEGER NOT NULL DEFAULT 30, staff TEXT NOT NULL, link TEXT, notes TEXT, status TEXT NOT NULL DEFAULT 'booked', outcome TEXT, moved_to INTEGER, cal TEXT UNIQUE, r30 INTEGER NOT NULL DEFAULT 0, r5 INTEGER NOT NULL DEFAULT 0, by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)"), X("i_crm_ap ON crm_appts(at)"),
    T("crm_notdup (a INTEGER NOT NULL, b INTEGER NOT NULL, by TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY (a, b))"),
    T("crm_skip (email TEXT PRIMARY KEY, by TEXT NOT NULL, at TEXT NOT NULL)"),
    // what happened stays what happened
    ...["UPDATE", "DELETE"].map(w => env.DB.prepare(`CREATE TRIGGER IF NOT EXISTS crm_ev_${w.toLowerCase()} BEFORE ${w} ON crm_events BEGIN SELECT RAISE(ABORT, 'history cannot be changed'); END`)),
    env.DB.prepare("CREATE TRIGGER IF NOT EXISTS crm_lead_del BEFORE DELETE ON crm_leads BEGIN SELECT RAISE(ABORT, 'enquiries are kept'); END"),
    env.DB.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('crm_from', ?)").bind(nowIso()),
  ]);
  ready = true;
}
export const event = (env, lead, by, kind, text, old = null, neu = null, at = nowIso()) => env.DB.prepare("INSERT INTO crm_events (lead_id, at, by, kind, text, old, new) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(lead, at, by, kind, String(text).slice(0, 600), old, neu);

// ---------- small helpers ----------
const low = v => String(v || "").trim().toLowerCase(), T = v => Date.parse(v || "") || 0, max = (...a) => a.reduce((m, x) => (x && x > m ? x : m), ""), after = (at, h) => new Date(T(at) + h * 36e5).toISOString();
export const phoneKey = v => { const d = String(v || "").replace(/\D/g, ""); return d.length >= 9 ? d.slice(-9) : ""; };
export const coKey = v => low(v).replace(/&/g, "and").replace(/\b(limited|ltd|llp|plc|the|uk|co|company)\b/g, "").replace(/[^a-z0-9]/g, "");
const TEST = /@(example\.(com|org|net)|test\.|mailinator)|^test\b|\btest(ing)? (client|user|account)\b/i;
export const isTest = (email, name) => TEST.test(low(email)) || TEST.test(low(name)) || low(email).endsWith("@nextgenca.co.uk");
// Only a hint for a person to confirm. A question is never read as a "no".
const DECLINE = /\b(not interested|no longer (need|require|interested|looking)|(gone|going|decided to go) with (another|someone|a different)|found (another|someone else|an(other)? accountant)|(decided|will|would) not (to )?(proceed|go ahead)|won'?t be (proceeding|going ahead)|don'?t (want|need) (it|this|to proceed|to go ahead)|too expensive|please (stop|do not|don'?t) (contact|email|call|message))/i;
const LATER = /\b(contact me|get (back )?in touch|get back to (you|me)|call me( back)?|speak|come back|let'?s talk|revisit|chase me)\b.{0,40}\b(next (week|month|year)|after|in (a few|two|three|\d+) (days|weeks|months)|new year|january|february|march|april|may|june|july|august|september|october|november|december)\b/i;
export async function rules(env) {
  const r = await env.DB.prepare("SELECT v FROM settings WHERE k = 'crm_rules'").first(); let v = {}; try { v = JSON.parse(r ? r.v : "{}"); } catch (e) {}
  return { ...RULES, ...v };
}
function sourceOf(e, m, referred) {
  if (referred) return "Client referral";
  const t = low([e.email, e.query, e.service, e.name].join(" ") + " " + ((m && m.first && m.first.subject) || ""));
  for (const [re, s] of [[/bark\.com|\bon bark\b/, "Bark"], [/fiverr/, "Fiverr"], [/upwork/, "Upwork"], [/heard about us:.*(facebook|instagram)/, "Facebook"], [/heard about us:.*linkedin|linkedin\.com/, "LinkedIn"], [/heard about us:.*google (map|business|profile)/, "Google Business Profile"], [/heard about us:.*(friend|referr|recommend|client)/, "Client referral"]]) if (re.test(t)) return s;
  if (e.form_at || (e.call_at && !e.sheryar_last_at && !e.fiza_last_at)) return "Website";
  if (m && m.wa && !m.mail) return "WhatsApp";
  if (e.fiza_last_at && !(e.sheryar_last_at && m && m.box === "Sheryar")) return "Fiza's Gmail";
  return e.sheryar_last_at ? "Sheryar's Gmail" : "Other";
}

// ---------- reading everything once ----------
async function read(env) {
  await expireQuotes(env);
  const B = async a => (await env.DB.batch(a.map(s => env.DB.prepare(s)))).map(r => r.results), since = new Date(Date.now() - 120 * 864e5).toISOString();
  const [leads, qmap, comms, fus, appts, notdup, skip, enq, quotes, invs, clients, msgs, tot, out, chats, refs, set] = await B([
    "SELECT * FROM crm_leads", "SELECT * FROM crm_quotes", "SELECT * FROM crm_comms ORDER BY at", "SELECT * FROM crm_followups ORDER BY id", "SELECT * FROM crm_appts ORDER BY at", "SELECT a, b FROM crm_notdup", "SELECT email FROM crm_skip",
    "SELECT * FROM enquiries",
    "SELECT id, number, lower(email) AS email, name, company, phone, service, fee_pence, status, valid_until, created_at, viewed_at, accepted_at, client_id, invoice_number, closed_at, reminded_at FROM quotes WHERE COALESCE(kind,'quote') = 'quote' ORDER BY id",
    "SELECT id, number, client_id, amount_pence, status, client_says_paid_at, paid_at, created_at, description FROM invoices ORDER BY id",
    "SELECT c.id, lower(c.email) AS email, c.name, c.company, c.phone, c.client_no, c.stage, c.active, EXISTS (SELECT 1 FROM documents d WHERE d.client_id = c.id AND d.category LIKE 'kyc%') AS id_in FROM clients c",
    `SELECT email, mailbox, at, side, sender, subject, CASE WHEN side = 'Client' THEN substr(body, 1, 700) END AS body FROM enquiry_messages WHERE at >= '${since}' ORDER BY at`,
    "SELECT email, SUM(side = 'Client') AS c, SUM(side != 'Client') AS o, MAX(at) AS last FROM enquiry_messages GROUP BY email",
    `SELECT email, mailbox, created_at AS at, status FROM enquiry_outbox WHERE status != 'failed' AND created_at >= '${since}'`,
    `SELECT client_id, side, at, substr(body, 1, 400) AS body FROM client_messages WHERE at >= '${since}' ORDER BY at`,
    "SELECT id FROM clients WHERE id IN (SELECT referred_id FROM referral_rewards)",
    "SELECT k, v FROM settings WHERE k IN ('crm_from', 'crm_rules', 'auto_quote')",
  ].map(s => s.includes("referral_rewards") && !refsOk ? "SELECT 0 AS id WHERE 0" : s));
  const S = Object.fromEntries(set.map(x => [x.k, x.v])); let rl = {}; try { rl = JSON.parse(S.crm_rules || "{}"); } catch (e) {}
  return { leads, qmap, comms, fus, appts, notdup, skip: new Set(skip.map(x => x.email)), enq, quotes, invs, clients, msgs, tot, out, chats, refs: new Set(refs.map(x => x.id)), from: S.crm_from, autoQuote: S.auto_quote === "1", rules: { ...RULES, ...rl } };
}
let refsOk = false;
async function refsReady(env) { if (!refsOk) { try { await env.DB.prepare("SELECT 1 FROM referral_rewards LIMIT 1").first(); refsOk = true; } catch (e) {} } }

const group = (rows, k) => { const m = new Map(); for (const r of rows) { const v = typeof k === "function" ? k(r) : r[k]; if (!v && v !== 0) continue; if (!m.has(v)) m.set(v, []); m.get(v).push(r); } return m; };
// Who wrote last in every conversation. Automatic mail (receipts, calendar notices, no-reply) counts as nothing at all.
function conversations(d) {
  const E = new Map(d.enq.map(e => [e.email, e])), C = new Map(d.clients.map(c => [c.email, c])), tot = new Map(d.tot.map(t => [t.email, t])), by = new Map();
  const add = (email, x) => { if (!by.has(email)) by.set(email, []); by.get(email).push(x); };
  for (const m of d.msgs) if (!(m.side === "Client" && isAutomatic(m.subject, m.body, m.email))) add(m.email, { at: m.at, us: m.side !== "Client", box: m.mailbox, subject: m.subject, body: m.body, how: m.mailbox === "WhatsApp" ? "WhatsApp" : "Email" });
  for (const o of d.out) add(o.email, { at: o.at, us: true, box: o.mailbox, how: "Email" });
  const mail = new Map(d.clients.map(c => [c.id, c.email]));
  for (const m of d.chats) if (mail.get(m.client_id)) add(mail.get(m.client_id), { at: m.at, us: m.side !== "client", body: m.body, how: "Portal chat" });
  for (const e of d.enq) {
    if (e.form_at) add(e.email, { at: e.form_at, us: false, form: true, body: e.query || "?", how: "Website form" });
    // conversations older than the messages we read here: the mail sync still knows who wrote last
    if (!by.has(e.email)) { const w = [[e.sheryar_last_at, e.sheryar_last_from, "Sheryar"], [e.fiza_last_at, e.fiza_last_from, "Fiza"]].filter(x => x[0]).sort((a, b) => (a[0] < b[0] ? 1 : -1))[0]; if (w) add(e.email, { at: w[0], us: w[1] !== "Client", box: w[2], body: e.sheryar_said || e.fiza_said || "", how: "Email" }); }
  }
  for (const l of by.values()) l.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return { E, C, tot, by };
}
// list: messages oldest first (from every channel). Returns where the conversation stands.
export function standing(list, off = "") {
  const r = { last: "", lastUs: null, lastThem: "", wait: null, silence: null, ours: 0, theirs: 0, never: false, hint: "", box: "", first: list[0] || null };
  let run = [], since = null;
  for (const m of list) {
    r.last = m.at; if (m.box && m.box !== "WhatsApp") { r.box = m.box; r.mail = true; } if (m.how === "WhatsApp") r.wa = true;
    if (m.us) { r.ours++; r.lastUs = m; run = []; if (!since) since = m.at; } else { r.theirs++; r.lastThem = m.at; run.push(m); since = null; }
  }
  const open = run.filter(m => m.at > off && (m.form || needsReply(m.subject, m.body, "")));
  if (open.length) r.wait = { at: open[0].at, n: run.filter(m => m.at > off).length };
  else if (since) r.silence = since;                       // we wrote and they have not answered since
  r.never = !r.ours && !!r.theirs;
  const say = run.length ? run[run.length - 1].body || "" : "", q = /\?/.test(say);
  r.said = open.length ? String(open[open.length - 1].body || "").replace(/\s+/g, " ").slice(0, 160) : ""; r.how = list.length ? list[list.length - 1].how : "";
  if (say && !q && DECLINE.test(say)) r.hint = "declined"; else if (say && LATER.test(say)) r.hint = "later";
  return r;
}

const DEAD = ["withdrawn", "replaced", "expired", "declined"], OPENQ = ["sent", "viewed"];
// Where one opportunity stands, from confirmed facts only. Returns { stage, at, why, hard }
function place(L, now) {
  const q = L.q, i = L.inv, c = L.client, s = L.talk;
  if (i && i.status === "paid") return { stage: WON, at: i.paid_at || i.created_at, why: i.number + " was paid", hard: 2 };
  if (i && i.status === "unpaid") return { stage: PAY, at: i.created_at, why: i.number + " was sent", hard: 2 };
  if (q && ["accepted", "invoiced"].includes(q.status)) { const on = c && (c.stage === "review" || c.id_in || c.stage === "active"); return { stage: on ? ONBOARD : ACCEPTED, at: q.accepted_at || q.created_at, why: on ? "Quote accepted, ID in" : q.number + " was accepted", hard: 2 }; }
  const due = L.open.find(f => f.due_at <= now), live = q && OPENQ.includes(q.status);
  const f = [];
  if (live) f.push({ stage: QUOTED, at: q.created_at, why: q.number + " was sent", hard: 1 });
  const a = L.appts.filter(x => ["booked", "done", "missed"].includes(x.status)), b = a.find(x => x.status === "booked"), last = a.filter(x => x.status !== "booked").pop();
  if (!live && b) f.push({ stage: BOOKED, at: b.created_at, why: "Consultation booked" });
  else if (!live && last && last.status === "done") f.push({ stage: CALLED, at: last.updated_at, why: "Consultation done" });
  if (s.wait) return { stage: s.never ? NEW : OURS, at: s.wait.at, why: s.never ? "Nobody has answered yet" : "They wrote and are waiting" };
  if (due) return { stage: FOLLOW, at: due.due_at, why: KINDS[due.kind] + " is due" };
  if (f.length) return f[0];
  if (s.silence) return { stage: s.lastUs.how === "Phone" ? CONTACTED : THEIRS, at: s.lastUs.at, why: s.lastUs.how === "Phone" ? "We spoke to them" : "We wrote, no answer yet" };
  if (s.ours) return { stage: CONTACTED, at: s.last, why: "They answered; nothing is open" };
  return { stage: NEW, at: L.created_at, why: "New" };
}
function decide(L, now) {
  const p = place(L, now), n = x => (x ? x : 0);
  if (L.stage_by === "auto") return p;
  const stay = { stage: L.stage, at: L.stage_at, why: "Set by " + (/^fiza/i.test(L.stage_by) ? "Fiza" : /^sheryar/i.test(L.stage_by) ? "Sheryar" : L.stage_by), kept: true };
  if (L.stage === SPAM || p.stage === L.stage) return stay;
  const newer = p.at > L.stage_at;
  if ([LOST, HOLD].includes(L.stage)) return newer && n(p.hard) ? p : stay;       // only a new quote, an acceptance or a payment brings these back
  if ([WON].includes(L.stage)) return stay;
  return newer ? p : stay;
}

// ---------- which follow-up is next ----------
// One open automatic follow-up per opportunity. A step that was done or cancelled is never made again for the same silence.
function plan(L, d, now) {
  const R = d.rules, s = L.talk, mine = d.fuBy.get(L.id) || [], openAuto = mine.filter(f => f.status === "open" && !["hand", "later"].includes(f.kind)), stop = why => ({ close: openAuto.map(f => [f, why]) });
  if (L.i_paid) return stop("Payment received"); if ([LOST, SPAM].includes(L.stage) && L.stage_by !== "auto") return { close: mine.filter(f => f.status === "open").map(f => [f, L.stage === LOST ? "Marked as lost" : "Marked as spam"]) };
  if (L.opt_out) return stop("They asked not to be contacted"); if (L.auto_off || !R.on) return stop("Follow-ups are switched off for this enquiry"); if (L.stage === HOLD && L.stage_by !== "auto") return stop("On hold");
  if (s.hint === "declined") return stop("They seem to have said no");
  const floor = L.historic ? L.added_at : "";           // old records: nothing starts until something new happens
  const steps = (p, anchor) => R.steps.map((h, i) => ({ kind: p + (i + 1), k: `${L.id}:${p}${i + 1}:${anchor}`, due: new Date(nextOpen(T(anchor) + h * 36e5, R)).toISOString() }));
  let want = null, reason = "";
  if (L.inv && L.inv.status === "unpaid") { if (!L.inv.client_says_paid_at && L.inv.created_at > floor) want = [{ kind: "pay", k: `${L.id}:pay:${L.inv.number}`, due: new Date(nextOpen(T(L.inv.created_at) + R.pay * 36e5, R)).toISOString() }]; reason = "The quote was accepted"; }
  else if (L.q && ["accepted", "invoiced"].includes(L.q.status)) return stop("The quote was accepted");
  else if (s.wait) return stop("They wrote back: our turn");
  else if (L.q && OPENQ.includes(L.q.status)) { const a = max(L.q.created_at, s.lastThem > L.q.created_at ? s.silence : ""); reason = "A quote was sent"; if (s.lastThem > L.q.created_at && !s.silence) return stop("They wrote back"); if (a > floor) want = steps("q", a); }
  else if (L.appts.some(a => a.status === "booked")) return stop("A consultation is booked");
  else { const last = L.appts.filter(a => ["done", "missed"].includes(a.status)).pop(); reason = "The quote is closed";
    if (last && last.updated_at > max(floor, s.lastUs && s.lastUs.how !== "Phone" ? s.lastUs.at : "")) want = [{ kind: last.status === "done" ? "after" : "missed", k: `${L.id}:${last.status}:${last.id}`, due: new Date(nextOpen(T(last.updated_at) + (last.status === "done" ? 36e5 : 0), R)).toISOString() }];
    else if (s.silence && s.silence > floor && s.theirs + s.ours) want = steps("f", s.silence); else if (!s.silence) return stop(s.lastThem ? "They wrote back" : "Nothing to follow up"); }
  if (!want) return stop(reason || "Nothing to follow up");
  if (mine.some(f => f.status === "open" && f.kind === "later")) return stop("They asked to be contacted later");
  const have = new Map(mine.map(f => [f.k, f])), keep = openAuto.find(f => f.moved && want.some(w => w.k === f.k)); if (keep) return { close: openAuto.filter(f => f !== keep).map(f => [f, "Replaced"]) };
  // written directly from Gmail or WhatsApp when it was due: that counts as done
  const done = openAuto.filter(f => s.lastUs && s.lastUs.at >= after(f.due_at, -6) && s.lastUs.at > f.created_at && want.some(w => w.k === f.k)), used = i => { const f = have.get(want[i].k); return f && (f.status !== "open" || done.includes(f)); };
  let at = -1; want.forEach((w, i) => { if (used(i)) at = i; });
  let n = at + 1; while (n + 1 < want.length && want[n + 1].due <= now) n++;       // several steps passed at once: only the latest
  const w = want[n], close = openAuto.filter(f => !w || f.k !== w.k).map(f => [f, done.includes(f) ? "We wrote to them" : want.some(x => x.k === f.k) ? "The next follow-up is due" : reason, done.includes(f)]);
  return { close, add: w && !have.has(w.k) ? w : null };
}

// ---------- the picture the pages are drawn from ----------
// write: also save what was worked out (new records, stages, follow-ups). Reading alone never changes anything.
// Two pages open at once must not add the same enquiry twice: only one of them writes, the other just reads.
export async function crm(env, { write = false } = {}) {
  await ensureCrm(env); await refsReady(env);
  if (!write) return await picture(env, false);
  let mine = 0; for (let i = 0; i < 4 && !mine; i++) { const t = Date.now(); mine = (await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('crm_lock', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v WHERE CAST(settings.v AS INTEGER) < ?").bind(String(t), t - 20000).run()).meta.changes; if (!mine) await new Promise(r => setTimeout(r, 250)); }
  try { return await picture(env, !!mine); } finally { if (mine) await env.DB.prepare("UPDATE settings SET v = '0' WHERE k = 'crm_lock'").run(); }
}
async function picture(env, write) {
  let d = await read(env);
  if (write && await intake(env, d)) d = await read(env);
  const now = nowIso(), V = conversations(d), sql = [];
  d.fuBy = group(d.fus, "lead_id"); d.V = V;
  const byId = new Map(d.leads.map(l => [l.id, l])), top = id => { let l = byId.get(id), n = 0; while (l && l.merged_into && n++ < 9) l = byId.get(l.merged_into); return l ? l.id : id; }, fam = group(d.leads, l => top(l.id));
  const Q = new Map(d.quotes.map(q => [q.id, q])), qBy = group(d.qmap.filter(x => Q.has(x.quote_id)), x => top(x.lead_id)), cBy = group(d.comms, x => top(x.lead_id)), aBy = group(d.appts, x => top(x.lead_id)), fBy = group(d.fus, x => top(x.lead_id));
  d.fuBy = fBy; const iNo = new Map(d.invs.map(i => [i.number, i])), usedInv = new Set(d.quotes.map(q => q.invoice_number).filter(Boolean));
  const roots = d.leads.filter(l => !l.merged_into), newest = new Map();       // a person's messages belong to their newest open enquiry
  const mails = l => [...new Set((fam.get(l.id) || [l]).map(x => x.email).filter(Boolean))];
  for (const l of [...roots].sort((a, b) => (a.created_at < b.created_at ? -1 : 1))) for (const e of mails(l)) { const cur = newest.get(e); if (!cur || ![LOST, SPAM, WON].includes(l.stage) || [LOST, SPAM, WON].includes(cur.stage)) newest.set(e, l); }
  const free = group(d.invs.filter(i => !usedInv.has(i.number)), "client_id");
  const out = roots.map(l => {
    const L = { ...l }, em = mails(l), E = em.map(e => V.E.get(e)).find(Boolean) || null;
    L.emails = em; L.enq = E; L.client = em.map(e => V.C.get(e)).find(Boolean) || null; L.appts = aBy.get(l.id) || [];
    L.quotes = (qBy.get(l.id) || []).map(x => Q.get(x.quote_id)).sort((a, b) => a.id - b.id); const live = L.quotes.filter(q => !DEAD.includes(q.status));
    L.q = live.pop() || L.quotes[L.quotes.length - 1] || null;
    L.invs = L.quotes.map(q => iNo.get(q.invoice_number)).filter(Boolean);
    if (!L.quotes.length && L.client) for (const e of em) if (newest.get(e) && (newest.get(e).id === l.id || roots.filter(r => r.email === e).length === 1)) L.invs.push(...(free.get(L.client.id) || []).filter(i => i.created_at >= l.created_at));
    L.inv = L.invs.filter(i => i.status === "unpaid").pop() || L.invs.filter(i => i.status === "paid").pop() || null; L.paid = L.invs.filter(i => i.status === "paid"); L.i_paid = !!L.inv && L.inv.status === "paid";
    const mine = em.some(e => newest.get(e) && newest.get(e).id === l.id), talk = [...(mine ? em.flatMap(e => V.by.get(e) || []) : []), ...(cBy.get(l.id) || []).filter(c => c.channel !== "Note").map(c => ({ at: c.at, us: c.side === "us", body: c.text, how: c.channel }))].sort((a, b) => (a.at < b.at ? -1 : 1));
    // messages from before this enquiry belong to an earlier piece of work for the same person
    const start = roots.some(r => r.id !== l.id && r.email && r.email === l.email && r.created_at < l.created_at) ? after(l.created_at, -1) : "";
    L.talk = standing(talk.filter(m => m.at >= start), (E && E.nag_off) || ""); L.mine = mine; if (L.q) L.talk.never = false; // a quote is an answer
    L.open = (fBy.get(l.id) || []).filter(f => f.status === "open");
    if (L.i_paid && L.stage !== WON) L.talk = { ...L.talk, job: true };
    // the older Enquiries tab can also say Lost or Not a lead
    if (E && ["Lost", "Not a lead"].includes(E.status) && E.updated_at > l.stage_at && ![LOST, SPAM].includes(l.stage) && !L.inv) { L.stage = E.status === "Lost" ? LOST : SPAM; L.stage_by = "Enquiries tab"; L.stage_at = E.updated_at; L.fromTab = true; }
    const p = plan(L, d, now);
    if (write) {
      for (const [f, why, done] of p.close || []) { sql.push(env.DB.prepare("UPDATE crm_followups SET status = ?, why = ?, closed_at = ? WHERE id = ? AND status = 'open'").bind(done ? "done" : "stopped", why, now, f.id)); sql.push(event(env, l.id, "auto", "follow", KINDS[f.kind] + (done ? " done: " : " stopped: ") + why)); }
      if (p.add) sql.push(env.DB.prepare("INSERT OR IGNORE INTO crm_followups (lead_id, kind, k, due_at, by, created_at) VALUES (?, ?, ?, ?, 'auto', ?)").bind(l.id, p.add.kind, p.add.k, p.add.due, now));
    }
    const gone = new Set((p.close || []).map(x => x[0].id)); L.open = L.open.filter(f => !gone.has(f.id)).concat(p.add ? [{ id: 0, lead_id: l.id, kind: p.add.kind, k: p.add.k, due_at: p.add.due, by: "auto", status: "open" }] : []).sort((a, b) => (a.due_at < b.due_at ? -1 : 1));
    const s = decide(L, now); L.why = s.why;
    if (L.fromTab ? write : write && s.stage !== l.stage) {
      const back = !s.kept;
      sql.push(env.DB.prepare("UPDATE crm_leads SET stage = ?, stage_by = ?, stage_at = ?, updated_at = ? WHERE id = ? AND stage_at = ?").bind(L.fromTab ? L.stage : s.stage, L.fromTab ? L.stage_by : "auto", L.fromTab ? L.stage_at : now, now, l.id, l.stage_at));
      sql.push(event(env, l.id, L.fromTab ? L.stage_by : "auto", "stage", L.fromTab ? "Marked in Enquiries & Calls" : s.why, l.stage, L.fromTab ? L.stage : s.stage)); if (back) L.stage_at = now;
    }
    if (!L.fromTab) L.stage = s.stage;
    // the lead waits for us (never for work already paid: that is a job, shown under Replies)
    L.wait = L.talk.wait && ![LOST, SPAM].includes(L.stage) ? L.talk.wait : null; L.again = [LOST, HOLD].includes(L.stage) && !!L.talk.lastThem && L.talk.lastThem > L.stage_at;
    L.last = max(L.talk.last, L.q && L.q.created_at, L.q && L.q.accepted_at, L.inv && (L.inv.paid_at || L.inv.created_at), ...L.appts.map(a => a.created_at), l.created_at);
    L.value = L.paid.length ? L.paid.reduce((n, i) => n + i.amount_pence, 0) : live.length || (L.q && !DEAD.includes(L.q.status)) ? L.q.fee_pence : l.value_pence || (L.q ? L.q.fee_pence : 0);
    L.unread = !!L.talk.lastThem && L.talk.lastThem > (l.seen_at || (l.historic ? l.added_at : ""));
    return L;
  });
  if (sql.length) for (let i = 0; i < sql.length; i += 60) await env.DB.batch(sql.slice(i, i + 60));
  if (sql.length && out.some(l => l.open.some(f => !f.id))) { const ids = new Map((await env.DB.prepare("SELECT id, k FROM crm_followups WHERE status = 'open'").all()).results.map(f => [f.k, f.id])); for (const l of out) for (const f of l.open) if (!f.id) f.id = ids.get(f.k) || 0; }
  duplicates(out, d.notdup);
  return { ...d, leads: out, all: d.leads, now };
}

// Same email, phone or company. Nothing is merged by itself; two different jobs for one person are not duplicates.
function duplicates(L, no) {
  const not = new Set(no.map(x => x.a + ":" + x.b)), keys = new Map();
  for (const l of L) { l.dup = []; l.related = []; if (l.stage === SPAM) continue; for (const [k, w] of [...l.emails.map(e => ["e" + e, "email"]), [phoneKey(l.phone) && "p" + phoneKey(l.phone), "phone number"], [coKey(l.company).length > 3 && "c" + coKey(l.company), "company"]]) if (k) { if (!keys.has(k)) keys.set(k, []); keys.get(k).push([l, w]); } }
  for (const g of keys.values()) for (const [a, w] of g) for (const [b] of g) {
    if (a === b || a.dup.some(x => x.id === b.id) || a.related.some(x => x.id === b.id)) continue;
    const pair = Math.min(a.id, b.id) + ":" + Math.max(a.id, b.id), other = not.has(pair) || (a.quotes.length && b.quotes.length) || ((a.quotes.length || a.paid.length) && b.service && a.service && low(a.service) !== low(b.service)) || ((b.quotes.length || b.paid.length) && b.service && a.service && low(a.service) !== low(b.service));
    (other ? a.related : a.dup).push({ id: b.id, number: b.number, name: b.name, same: w, stage: b.stage });
  }
}

// ---------- taking in new enquiries and quotes ----------
export async function addLeads(env, rows) { for (let i = 0; ; i++) try { return await insertLeads(env, rows); } catch (e) { if (i > 2 || rows.length > 40 || !/UNIQUE/.test(String(e && e.message))) throw e; } }
async function insertLeads(env, rows) {      // rows: { email, name, … , events: [[by, kind, text]] }. One number each, in order.
  if (!rows.length) return [];
  const y = new Date().getUTCFullYear(), base = `NGCA-E-${y}-`, m = await env.DB.prepare("SELECT MAX(CAST(substr(number, ?) AS INTEGER)) AS n FROM crm_leads WHERE number LIKE ?").bind(base.length + 1, base + "%").first(), now = nowIso(); let n = m.n || 0; const ids = [];
  for (let i = 0; i < rows.length; i += 40) {
    const r = await env.DB.batch(rows.slice(i, i + 40).map(x => env.DB.prepare(`INSERT INTO crm_leads (number, email, phone, name, company, source, service, about, assigned, value_pence, tz, stage, stage_by, stage_at, notes, prefer, test, historic, seen_at, created_at, added_at, added_by, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(base + String(++n).padStart(4, "0"), x.email || null, x.phone || null, x.name || null, x.company || null, SOURCES.includes(x.source) ? x.source : "Other", x.service || null, x.about || null, x.assigned || null, x.value_pence || null, x.tz || null, x.stage || NEW, x.stage_by || "auto", x.stage_by && x.stage_by !== "auto" ? now : x.created_at || now, x.notes || null, x.prefer || null, isTest(x.email, x.name) ? 1 : 0, x.historic ? 1 : 0, x.by && x.by !== "auto" ? now : null, x.created_at || now, now, x.by || "auto", now)));
    r.forEach(z => ids.push(z.meta.last_row_id));
  }
  for (let i = 0; i < ids.length; i += 60) await env.DB.batch(ids.slice(i, i + 60).map((id, j) => event(env, id, rows[i + j].by || "auto", "added", (rows[i + j].historic ? "Added from the old records" : "New enquiry") + " · " + (rows[i + j].source || "Other"))));
  return ids;
}
export function leadFrom(e, d, extra) {
  const t = standing(d.V.by.get(e.email) || []), c = d.V.C.get(e.email), src = sourceOf(e, t, c && d.refs.has(c.id)), about = e.query || (t.first && t.first.body) || e.fiza_said || e.sheryar_said || "";
  return { email: e.email, name: e.name || (c && c.name), phone: e.phone || (c && c.phone), company: c && c.company, source: src, service: e.service || null, about: String(about).slice(0, 3000), assigned: e.call_with || (e.form_at && !t.ours ? null : t.box || null), created_at: [e.form_at, t.first && t.first.at, e.created_at].filter(Boolean).sort()[0], notes: null, ...extra };
}
async function intake(env, d) {
  d.V = conversations(d); let n = 0;
  const have = new Set(d.leads.map(l => l.email).filter(Boolean)), paid = new Set(d.invs.filter(i => i.status === "paid").map(i => i.client_id)), rows = [];
  for (const e of d.enq) {
    if (have.has(e.email) || d.skip.has(e.email) || e.status === "Not a lead" || isAutomatic("", "", e.email)) continue;
    const c = d.V.C.get(e.email); if (c && paid.has(c.id)) continue;             // an existing client's mail about a job is not a new enquiry
    const t = standing(d.V.by.get(e.email) || []), fresh = max(e.form_at, t.lastThem, e.call_booked_at) >= d.from; if (!fresh) continue;
    const old = min(e.form_at, t.first && t.first.at, e.created_at) < d.from; rows.push(leadFrom(e, d, { historic: old }));
  }
  const ids = await addLeads(env, rows); n += ids.length; ids.forEach((id, i) => d.leads.push({ id, email: rows[i].email, created_at: rows[i].created_at, stage: NEW }));
  // quotes: to the person's open enquiry without a live quote, otherwise a second opportunity for the same person
  const mapped = new Map(d.qmap.map(x => [x.quote_id, x.lead_id])), Q = new Map(d.quotes.map(q => [q.id, q])), live = id => d.qmap.some(x => x.lead_id === id && Q.has(x.quote_id) && !DEAD.includes(Q.get(x.quote_id).status)), sql = [], now = nowIso();
  for (const q of d.quotes) {
    if (mapped.has(q.id)) continue;
    const c = d.leads.filter(l => l.email === q.email && !l.merged_into).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)); if (d.skip.has(q.email) || (!c.length && q.created_at < d.from) || (DEAD.includes(q.status) && !c.length)) continue;
    let l = c.find(x => ![WON, SPAM].includes(x.stage) && !live(x.id)) || (DEAD.includes(q.status) ? c[0] : null);
    if (!l) { const cl = d.V.C.get(q.email), e = d.V.E.get(q.email), src = c.length ? d.leads.find(x => x.id === c[c.length - 1].id).source : null; const row = { ...(e ? leadFrom(e, d) : {}), email: q.email, name: q.name, company: q.company, phone: q.phone, service: q.service, about: "Quote " + q.number + ": " + q.service, created_at: q.created_at, historic: q.created_at < d.from, assigned: null };
      if (cl && paid.has(cl.id) && !c.length) row.source = "Other"; else if (src) row.source = src; const [id] = await addLeads(env, [row]); n++; l = { id, email: q.email, created_at: q.created_at, stage: NEW, source: row.source }; d.leads.push(l); }
    d.qmap.push({ quote_id: q.id, lead_id: l.id }); n++;
    sql.push(env.DB.prepare("INSERT OR IGNORE INTO crm_quotes (quote_id, lead_id, at) VALUES (?, ?, ?)").bind(q.id, l.id, now), env.DB.prepare("UPDATE crm_leads SET service = COALESCE(service, ?), company = COALESCE(company, ?) WHERE id = ?").bind(q.service, q.company, l.id), event(env, l.id, "auto", "quote", `Quote ${q.number}: ${q.service}, £${(q.fee_pence / 100).toFixed(2)}`, null, null, q.created_at));
  }
  // consultations booked on the website come in with the calendar sync
  const by = group(d.leads.filter(l => !l.merged_into), "email"), cal = new Map(d.appts.filter(a => a.cal).map(a => [a.cal, a]));
  for (const e of d.enq) {
    if (!e.call_at || !by.has(e.email)) continue; const l = by.get(e.email).sort((a, b) => (a.created_at < b.created_at ? 1 : -1))[0], k = e.email + "|" + e.call_at, a = cal.get(k), res = e.call_result_for === e.call_at ? e.call_result : null, st = res || "booked";
    if (!a) {
      for (const o of d.appts.filter(x => x.cal && x.cal.startsWith(e.email + "|") && x.status === "booked" && x.at > now)) sql.push(env.DB.prepare("UPDATE crm_appts SET status = 'moved', updated_at = ? WHERE id = ?").bind(now, o.id));
      sql.push(env.DB.prepare("INSERT OR IGNORE INTO crm_appts (lead_id, at, staff, status, cal, by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'calendar', ?, ?)").bind(l.id, e.call_at, e.call_with || "Sheryar", st, k, e.call_booked_at || now, now), event(env, l.id, "auto", "call", "Consultation in the calendar", null, e.call_at, e.call_booked_at || now)); n++;
    } else if (res && a.status !== res) { sql.push(env.DB.prepare("UPDATE crm_appts SET status = ?, updated_at = ? WHERE id = ?").bind(res, now, a.id)); n++; }
  }
  for (let i = 0; i < sql.length; i += 60) await env.DB.batch(sql.slice(i, i + 60));
  return n;
}
const min = (...a) => a.filter(Boolean).sort()[0] || "";

// ---------- in the background (started by the mail sync, which already runs all day) ----------
// Staff phones only: nothing here writes to a client.
export async function crmTick(env) {
  try {
    await ensureCrm(env); const now = Date.now(), R = await rules(env), push = async m => { if (R.push) { const { pushToStaff } = await import("./push.js"); await pushToStaff(env, m); } };
    const soon = (await env.DB.prepare("SELECT a.*, l.name, l.email, l.service FROM crm_appts a JOIN crm_leads l ON l.id = a.lead_id WHERE a.status = 'booked' AND a.at > ? AND a.at <= ? AND (a.r30 = 0 OR a.r5 = 0)").bind(new Date(now).toISOString(), new Date(now + 31 * 60000).toISOString()).all()).results;
    for (const a of soon) {
      const left = (Date.parse(a.at) - now) / 60000, five = left <= 6, col = five ? "r5" : "r30"; if (a[col]) continue;
      const r = await env.DB.prepare(`UPDATE crm_appts SET ${col} = 1${five ? ", r30 = 1" : ""} WHERE id = ? AND ${col} = 0`).bind(a.id).run(); if (!r.meta.changes) continue;
      await event(env, a.lead_id, "auto", "remind", `Staff reminder: consultation in ${Math.max(1, Math.round(left))} minutes`).run();
      await push({ title: `In ${Math.max(1, Math.round(left))} minutes: ${a.name || a.email || "consultation"}`, body: a.staff + (a.service ? " · " + a.service : ""), url: "/portal-admin" });
    }
    const st = await env.DB.prepare("SELECT v FROM settings WHERE k = 'crm_run'").first(); if (st && now - Number(st.v) < 10 * 60000) return;
    await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('crm_run', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(String(now)).run();
    const d = await crm(env, { write: true }); await alerts(env, d, push);
  } catch (e) { console.log("crm", e && e.message); }
}
// a new enquiry nobody has answered for one working hour: told once, in the portal and on staff phones
export async function alerts(env, d, push) {
  if (!isOpen(Date.now(), d.rules)) return 0;
  const due = d.leads.filter(l => !l.test && l.wait && l.talk.never && l.alerted_for !== l.wait.at && !(l.historic && l.wait.at < l.added_at) && openMinutes(T(l.wait.at), Date.now(), d.rules, d.rules.alert + 1) >= d.rules.alert); if (!due.length) return 0;
  await env.DB.batch(due.flatMap(l => [env.DB.prepare("UPDATE crm_leads SET alerted_for = ? WHERE id = ?").bind(l.wait.at, l.id), event(env, l.id, "auto", "alert", `Staff told: no answer for ${d.rules.alert} working minutes`)]));
  if (push) await push(due.length === 1 ? { title: "Not answered yet: " + (due[0].name || due[0].email || "new enquiry"), body: due[0].service || "New enquiry", url: "/portal-admin" } : { title: due.length + " new enquiries not answered yet", body: due.slice(0, 3).map(l => l.name || l.email).join(", "), url: "/portal-admin" });
  return due.length;
}
export { waitingSince, cleanText };
