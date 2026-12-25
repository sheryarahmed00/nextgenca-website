// Client tracking built on top of the jobs list (jobs.js):
//   clientHealth   red / amber / green for every client, with the reasons (staff only)
//   renewals       finished yearly work whose next year is coming up, so staff can send the next quote (staff only)
//   clientTracker  the "where is my work" steps shown to one client in their portal
//   todoList       what a client has just done that needs a person: paid, uploaded ID, approved or answered a draft (staff only)
// Nothing here emails anyone.
import { nowIso, gbp, ensureDocExtras } from "./portal.js";
import { listJobs } from "./jobs.js";
import { ensureQuoteTables } from "./autoflow.js";
import { ensureMonthlySchema } from "./monthly.js";
import { ensureChSchema } from "./companies-house.js";

// These lists read tables that other parts of the portal create on first use: on a brand new database, make them first.
let tablesReady = false;
async function ensureTables(env) {
  if (tablesReady) return;
  for (const f of [ensureQuoteTables, ensureMonthlySchema, ensureChSchema, ensureDocExtras]) try { await f(env); } catch (e) { console.log("tracking tables", e && e.message); }
  tablesReady = true;
}

const DAY = 864e5;
const today = () => new Date().toISOString().slice(0, 10);
const ageDays = at => at ? Math.floor((Date.now() - Date.parse(at)) / DAY) : 0;
const left = d => Math.round((Date.parse(d + "T00:00:00Z") - Date.parse(today() + "T00:00:00Z")) / DAY);
const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
const dayText = d => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// ---------- 1. client health ----------
async function dated(env, items) {
  const { ensureDeadlines, withDeadlines, rulesOf } = await import("./deadlines.js");
  await ensureDeadlines(env);
  return withDeadlines(items, (await env.DB.prepare("SELECT * FROM job_meta").all()).results, rulesOf({}));
}
export async function clientHealth(env) {
  const q = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).all()).results; } catch (e) { console.log("health", e && e.message); return []; } };
  const [clients, jobs, invoices, lines, chats, plans] = await Promise.all([
    q("SELECT id, stage, active, created_at FROM clients"),
    listJobs(env).then(r => dated(env, r.items)),
    q("SELECT client_id, number, amount_pence, created_at, client_says_paid_at FROM invoices WHERE status = 'unpaid'"),
    q("SELECT client_id, service, due_date, status FROM services WHERE due_date IS NOT NULL AND status NOT IN ('Submitted','Completed')"),
    // clients whose message is the last one in the chat: they are waiting for us
    q(`SELECT m.client_id, m.at, m.read_at FROM client_messages m WHERE m.side = 'client'
       AND m.id = (SELECT MAX(x.id) FROM client_messages x WHERE x.client_id = m.client_id)`),
    q("SELECT client_id FROM subscriptions WHERE status = 'past_due'"),
  ]);
  const out = {};
  for (const c of clients) {
    const red = [], amber = [];
    const my = jobs.filter(j => j.client_id === c.id && j.stage !== "Done");
    const missing = my.some(j => j.docs_missing.length);
    // dates confirmed on the job itself (a suggested date does not count)
    const own = my.filter(j => j.statutory_date && !j.work.some(w => w.due_date) && j.stage !== "Submitted").map(j => ({ service: j.service, due_date: j.statutory_date }));
    for (const s of lines.filter(x => x.client_id === c.id).concat(own)) {
      const n = left(s.due_date);
      if (n < 0) red.push(`${s.service}: deadline passed ${plural(-n, "day")} ago`);
      else if (n <= 7) red.push(`${s.service}: due ${n === 0 ? "today" : "in " + plural(n, "day")}`);
      else if (n <= 21 || (n <= 45 && missing)) amber.push(`${s.service}: due in ${n} days` + (missing ? ", documents still missing" : ""));
    }
    for (const j of my) {
      if (j.promise_left != null && j.promise_left < 0) red.push(`${j.service}: promised date passed ${plural(-j.promise_left, "day")} ago`);
      if (j.draft && j.draft.changes && !j.draft.approved_at) red.push("Asked for changes to the draft");
      else if (j.stage === "Draft with client" && ageDays(j.draft.sent) >= 7) amber.push(`Draft not approved for ${ageDays(j.draft.sent)} days`);
      if (j.stage === "Approved – to file") amber.push("Draft approved: ready to file");
      if (j.docs_missing.length && j.days_since_paid >= 7) amber.push(`${plural(j.docs_missing.length, "document")} missing, paid ${j.days_since_paid} days ago`);
    }
    for (const i of invoices.filter(x => x.client_id === c.id)) {
      const n = ageDays(i.created_at);
      if (i.client_says_paid_at) amber.push(`Says ${i.number} is paid: check the bank`);
      else if (n >= 14) red.push(`${gbp(i.amount_pence)} unpaid for ${n} days`);
      else if (n >= 3) amber.push(`${gbp(i.amount_pence)} unpaid for ${n} days`);
    }
    if (plans.some(p => p.client_id === c.id)) red.push("Monthly payment failed");
    const m = chats.find(x => x.client_id === c.id);
    if (m && !m.read_at) (ageDays(m.at) >= 1 ? red : amber).push(ageDays(m.at) >= 1 ? `Message unread for ${plural(ageDays(m.at), "day")}` : "New message");
    if (c.stage === "review") amber.push("ID waiting for our check");
    if (c.stage === "kyc" && c.active && ageDays(c.created_at) >= 3) amber.push(`No ID for ${ageDays(c.created_at)} days`);
    const busy = my.length || invoices.some(i => i.client_id === c.id) || lines.some(s => s.client_id === c.id) || ["kyc", "review"].includes(c.stage);
    const level = !c.active || c.stage === "rejected" ? "none" : red.length ? "red" : amber.length ? "amber" : busy ? "green" : "none";
    out[c.id] = { level, reasons: level === "none" ? [] : [...new Set(red.concat(amber))] };
  }
  return out;
}

// ---------- 2. next year's work ----------
// Yearly work only. One-off work (registrations, letters, capital gains, appeals) never comes back by itself.
export function yearlyKind(service) {
  const s = String(service || "").toLowerCase();
  if (/capital gains|registration|appeal|penalt|certificate|accountant's letter|closing a company|formation|vat\b|payroll|confirmation statement|company switch/.test(s) && !/self assessment|annual accounts|company accounts/.test(s)) return null;
  if (/annual accounts|company accounts|ct600|corporation tax/.test(s)) return "accounts";
  if (/self assessment|landlord tax return|sole trader|partnership accounts|personal tax return|tax return|tax for non-residents/.test(s)) return "sa";
  return null;
}
// latest tax year named in a text, as its starting year: "2025/26", "2024-25 and 2025-26", "5 April 2026" -> 2025
export function taxYearOf(text) {
  const t = String(text || ""), found = [];
  for (const m of t.matchAll(/\b(20\d\d)\s*[\/–-]\s*(?:20)?(\d\d)\b/g)) if ((Number(m[1]) + 1) % 100 === Number(m[2])) found.push(Number(m[1]));
  for (const m of t.matchAll(/\b5(?:th)?\s+apr(?:il)?\s+(20\d\d)\b/gi)) found.push(Number(m[1]) - 1);
  return found.length ? Math.max(...found) : null;
}
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const iso = (y, m, d) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
const lastDay = (y, m) => new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
// latest full date named in a text: "YE 31 Mar 2026" -> 2026-03-31
export function yearEndOf(text) {
  const found = [];
  for (const m of String(text || "").matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3,9})\.?\s+(20\d\d)\b/gi)) {
    const mo = MONTHS.indexOf(m[2].slice(0, 3).toLowerCase());
    if (mo >= 0 && Number(m[1]) >= 1 && Number(m[1]) <= lastDay(Number(m[3]), mo)) found.push(iso(Number(m[3]), mo, Number(m[1])));
  }
  return found.sort().pop() || null;
}
function addYears(d, n) {
  const [y, m, day] = d.split("-").map(Number);
  return iso(y + n, m - 1, day === lastDay(y, m - 1) ? lastDay(y + n, m - 1) : day); // month ends stay month ends
}
// Online filing deadline of a Self Assessment job: always the 31 January after the (latest) tax year it covers
export function saDeadline(...texts) {
  const y = texts.map(taxYearOf).find(Boolean);
  return y ? `${y + 2}-01-31` : null;
}
// the year end a company job covers: its period, or a date in the scope that is clearly a year end (not a deadline)
function yearEndOfJob(j) {
  const p = yearEndOf(j.period); if (p) return p;
  const m = String(j.scope || "").match(/\b(?:year|period)s?\s+end(?:ed|ing|s)?\s+\d{1,2}(?:st|nd|rd|th)?\s+[a-z]{3,9}\.?\s+20\d\d|\bYE\s+\d{1,2}\s+[a-z]{3,9}\.?\s+20\d\d/gi);
  return m ? yearEndOf(m.join(" ")) : null;
}
const saPeriod = y => `${y}/${String(y + 1).slice(2)}`;

export async function ensureRenewals(env) {
  try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS renewals_off (client_id INTEGER NOT NULL, kind TEXT NOT NULL, period TEXT NOT NULL, by_email TEXT, at TEXT, PRIMARY KEY (client_id, kind, period))").run(); } catch (e) {}
}
export async function renewals(env, jobsIn) {
  await ensureRenewals(env); await ensureTables(env);
  const q = async sql => { try { return (await env.DB.prepare(sql).all()).results; } catch (e) { console.log("renewals", e && e.message); return []; } };
  const jobs = jobsIn || (await listJobs(env)).items;
  const [off, quotes, lines, plans, clients, register] = await Promise.all([
    q("SELECT client_id, kind, period FROM renewals_off"),
    q("SELECT lower(email) AS email, service, period, scope, status, created_at FROM quotes WHERE COALESCE(kind,'quote') = 'quote' AND status IN ('sent','viewed','accepted','invoiced')"),
    q("SELECT * FROM services").then(l => l.filter(x => !x.ch_key)), // lines read from Companies House are not work we did
    q("SELECT client_id FROM subscriptions WHERE status IN ('active','past_due','paused')"),
    q("SELECT id, active FROM clients"),
    q("SELECT client_id, accounts_due, accounts_period_end FROM ch_companies WHERE accounts_due IS NOT NULL AND accounts_period_end IS NOT NULL"),
  ]);
  const onPlan = new Set(plans.map(p => p.client_id)), offKey = new Set(off.map(o => [o.client_id, o.kind, o.period].join("|")));
  const active = new Set(clients.filter(c => c.active).map(c => c.id));
  const groups = new Map();
  for (const j of jobs) {
    const kind = yearlyKind(j.service);
    if (!kind || !active.has(j.client_id) || onPlan.has(j.client_id)) continue; // monthly plans already cover the next year
    const k = j.client_id + "|" + kind;
    if (!groups.has(k)) groups.set(k, { kind, jobs: [] });
    groups.get(k).jobs.push(j);
  }
  const items = [], now = today();
  for (const { kind, jobs: js } of groups.values()) {
    const last = js.slice().sort((a, b) => String(b.paid_at).localeCompare(String(a.paid_at)))[0];
    if (js.some(j => !["Done", "Submitted"].includes(j.stage))) continue; // this year's work is not finished yet
    const mine = quotes.filter(x => x.email === String(last.email).toLowerCase() && yearlyKind(x.service) === kind);
    const texts = js.map(j => [j.service, j.period, j.scope].join(" "))
      .concat(lines.filter(l => l.client_id === last.client_id && yearlyKind(l.service) === kind).map(l => l.service + " " + (l.period || "")));
    const qTexts = mine.map(x => [x.service, x.period, x.scope].join(" "));
    let guess = false, period, contact, deadline;
    if (kind === "sa") {
      let y = [...texts, ...qTexts].map(taxYearOf).filter(Boolean).sort((a, b) => b - a)[0];
      if (!y) { // no year written on the job: take the last tax year that had ended when it was paid
        const p = String(last.paid_at).slice(0, 10), py = Number(p.slice(0, 4)); guess = true;
        y = p > py + "-04-05" ? py - 1 : py - 2;
      }
      y++; while (`${y + 2}-01-31` < now) y++; // old years only: offer the year that can still be filed on time
      period = saPeriod(y); contact = `${y + 1}-04-06`; deadline = `${y + 2}-01-31`;
    } else {
      if (js.some(j => /closure|closing|strik|ds01|dissol/i.test([j.service, j.period, j.scope].join(" ")))) continue; // the company is being closed
      const ends = js.map(yearEndOfJob).concat(lines.filter(l => l.client_id === last.client_id && yearlyKind(l.service) === kind).map(l => yearEndOf(l.period)), mine.map(x => yearEndOf(x.period)));
      let e = ends.filter(Boolean).sort().pop();
      const ch = register.find(x => x.client_id === last.client_id);
      if (!e && !ch) continue; // without a year end we cannot say when the next one is
      const due = x => iso(Number(x.slice(0, 4)), Number(x.slice(5, 7)) - 1 + 10, 0); // 9 months after a month-end year end
      let official = null;
      if (ch && (!e || ch.accounts_period_end > e)) { e = ch.accounts_period_end; official = ch.accounts_due; } // the real date from Companies House
      else { e = addYears(e, 1); while (due(e) < now) e = addYears(e, 1); }
      period = "Year ended " + dayText(e); contact = iso(Number(e.slice(0, 4)), Number(e.slice(5, 7)) - 1, Number(e.slice(8)) + 1); deadline = official || due(e);
    }
    if (offKey.has([last.client_id, kind, period].join("|"))) continue;
    items.push({
      client_id: last.client_id, client_no: last.client_no, client: last.client, company: last.company, email: last.email, phone: last.phone,
      kind, service: kind === "sa" ? "Self Assessment tax return" : /dormant/i.test(last.service) ? "Dormant company accounts" : "Limited company accounts and corporation tax", period, guess, contact_on: contact, year_ends: new Date(Date.parse(contact + "T00:00:00Z") - DAY).toISOString().slice(0, 10), deadline,
      days_left: left(deadline), starts_in: left(contact), due_now: contact <= now, last_service: last.service, last_period: last.period, last_fee_pence: last.amount_pence, last_fee: gbp(last.amount_pence),
    });
  }
  items.sort((a, b) => a.deadline.localeCompare(b.deadline) || (a.client_no || 0) - (b.client_no || 0));
  return { items, due: items.filter(x => x.due_now).length };
}
export async function skipRenewal(env, clientId, kind, period, by) {
  await ensureRenewals(env);
  await env.DB.prepare("INSERT OR IGNORE INTO renewals_off (client_id, kind, period, by_email, at) VALUES (?, ?, ?, ?, ?)").bind(clientId, kind, period, by, nowIso()).run();
}

// ---------- 3. what one client sees ----------
export async function clientTracker(env, clientId) {
  const items = await dated(env, (await listJobs(env, { clientId })).items); // only dates a person has set or confirmed
  const cut = new Date(Date.now() - 30 * DAY).toISOString();
  return items.filter(j => j.stage !== "Done" || String(j.done_at) >= cut).slice(0, 8).map(j => {
    const filing = !!yearlyKind(j.service) || /\b(vat returns?|cis returns?|ct600|capital gains|confirmation statement|tax for non-residents)\b/i.test(j.service);
    const st = j.stage, w = j.work;
    const docsIn = j.docs_needed && !j.docs_missing.length ? j.docs_items.map(d => d.done_at).filter(Boolean).sort().pop() : null;
    const noDocsYet = !j.docs_needed && w.length > 0 && w.every(x => x.status === "Waiting for client");
    const started = w.some(x => ["Under review", "In progress"].includes(x.status));
    const names = ["Paid", "Documents", "Being prepared"].concat(filing || j.draft ? ["Your approval"] : [], filing ? ["Filed"] : [], ["Finished"]);
    const dates = { "Paid": j.paid_at, "Documents": docsIn, "Your approval": j.draft && j.draft.approved_at, "Finished": j.done_at };
    let at, note;
    const got = j.docs_received.length;
    if (st === "Done") { at = "end"; note = "All finished. Your documents are in the Documents tab."; }
    else if (st === "Submitted") { const f = w.filter(x => ["Submitted", "Completed"].includes(x.status)).length; at = f < w.length && filing ? "Filed" : "Finished"; note = f < w.length ? `${f} of ${w.length} parts filed. We are finishing the rest.` : filing ? "Filed. We are finishing the last items." : "Nearly there. We are finishing the last items."; }
    else if (st === "Approved – to file") { at = filing ? "Filed" : "Finished"; note = filing ? "Thank you for approving. We will file it next." : "Thank you for approving. We are finishing it."; }
    else if (j.draft && j.draft.changes) { at = "Being prepared"; note = "We are making the changes you asked for."; }
    else if (st === "Draft with client") { at = "Your approval"; note = "Your draft is ready. Please check it and approve it."; }
    else if (st === "Waiting for documents") { at = "Documents"; note = `We have ${got} of ${j.docs_needed}. We still need: ${j.docs_missing.join(", ")}.`; }
    else if (noDocsYet) { at = "Documents"; note = "Please upload your documents so we can start."; }
    else { at = "Being prepared"; note = started ? "We are working on it now." : "We have what we need. Your work is in our queue."; }
    const now = at === "end" ? names.length : names.indexOf(at);
    return {
      service_ids: w.map(x => x.id), service: j.service, period: j.period, done: st === "Done", now,
      your_turn: ["Documents", "Your approval"].includes(at), note,
      due_date: st === "Done" || st === "Submitted" ? null : j.due_date,
      steps: names.map((n, i) => ({ name: n, at: i < now ? dates[n] || null : null })),
    };
  });
}

// ---------- 4. To do: only things a client has done that need a person ----------
// Everything else (documents, deadlines, work in progress) lives in Jobs.
const PAY_FROM = "2026-12-22"; // payments before the list existed are not brought up again
export async function ensureTodo(env) {
  try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS todo_seen (k TEXT PRIMARY KEY, by_email TEXT, at TEXT)").run(); } catch (e) {}
  try { await env.DB.prepare("ALTER TABLE clients ADD COLUMN id_checked_at TEXT").run(); } catch (e) { /* already there */ }
}
export async function todoList(env) {
  await ensureTodo(env); await ensureTables(env);
  const q = async sql => { try { return (await env.DB.prepare(sql).all()).results; } catch (e) { console.log("todo", e && e.message); return []; } };
  const who = "c.id AS client_id, c.client_no, c.name";
  const [seen, says, paid, ids, drafts, letters] = await Promise.all([
    q("SELECT k FROM todo_seen"),
    q(`SELECT i.id, i.number, i.amount_pence, i.client_says_paid_at AS at, ${who} FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.status = 'unpaid' AND i.client_says_paid_at IS NOT NULL`),
    q(`SELECT i.id, i.number, i.amount_pence, i.description, i.paid_method, i.paid_at AS at, ${who} FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.status = 'paid' AND i.paid_at >= '${PAY_FROM}' ORDER BY i.paid_at DESC LIMIT 100`),
    q(`SELECT ${who}, c.stage, (SELECT MAX(d.created_at) FROM documents d WHERE d.client_id = c.id AND d.category LIKE 'kyc%' AND d.uploaded_by = 'client') AS at, c.created_at FROM clients c
       WHERE c.active = 1 AND (c.stage = 'review' OR (c.stage NOT IN ('kyc','rejected') AND c.id_checked_at IS NULL
         AND EXISTS (SELECT 1 FROM documents d WHERE d.client_id = c.id AND d.category LIKE 'kyc%' AND d.uploaded_by = 'client' AND d.created_at >= '2026-12-20')))`),
    q(`SELECT d.id, d.title, d.approved_at, COALESCE(d.change_requested,0) AS changes, d.client_reply, COALESCE(d.approved_at, d.replied_at, d.created_at) AS at, ${who} FROM documents d JOIN clients c ON c.id = d.client_id
       WHERE (d.change_requested = 1 AND d.approved_at IS NULL) OR (d.approved_at > datetime('now','-30 days')
         AND EXISTS (SELECT 1 FROM services s WHERE s.client_id = c.id AND s.status NOT IN ('Submitted','Completed','Not started')))`),
    q(`SELECT d.id, d.title, d.created_at AS at, ${who} FROM documents d JOIN clients c ON c.id = d.client_id WHERE d.category = 'hmrc_letter' AND d.uploaded_by = 'client'`),
  ]);
  const off = new Set(seen.map(x => x.k)), base = x => ({ client_id: x.client_id, client_no: x.client_no, name: x.name, at: x.at });
  const items = [
    ...letters.map(x => ({ ...base(x), type: "letter", key: "letter:" + x.id, title: "Sent an HMRC letter", sub: x.title.replace(/^HMRC letter:?\s*/, "") || "Read it and check the date on it" })),
    ...says.map(x => ({ ...base(x), type: "says_paid", title: "Says " + gbp(x.amount_pence) + " is paid", sub: x.number + " · check the bank, then mark it paid" })),
    ...paid.map(x => ({ ...base(x), type: "paid", key: "paid:" + x.id, title: "Paid " + gbp(x.amount_pence), sub: String(x.description || "").split(" · ")[0] + " · " + x.number + (x.paid_method ? " · " + x.paid_method : "") })),
    ...ids.map(x => ({ ...base(x), at: x.at || x.created_at, type: x.stage === "review" ? "id_review" : "id", title: "Uploaded ID", sub: x.stage === "review" ? "Check it, then set the fee" : "Look at the photos in Documents" })),
    ...drafts.map(x => x.approved_at ? { ...base(x), type: "approved", key: "draft:" + x.id + ":" + x.approved_at, title: "Approved: " + x.title, sub: "File it and mark the work Submitted" }
      : { ...base(x), type: "changes", key: "changes:" + x.id + ":" + x.at, title: "Wants changes: " + x.title, sub: String(x.client_reply || "See their message").slice(0, 160) }),
  ].filter(x => !x.key || !off.has(x.key)).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  return { items };
}
export async function todoSeen(env, key, by) {
  await ensureTodo(env);
  await env.DB.prepare("INSERT OR IGNORE INTO todo_seen (k, by_email, at) VALUES (?, ?, ?)").bind(key, by, nowIso()).run();
}
