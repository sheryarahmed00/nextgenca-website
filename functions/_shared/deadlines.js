// Deadlines of a job. Two separate dates, never mixed up:
//   statutory = the legal date (HMRC, Companies House). Only a person sets or confirms it. The portal may suggest one, clearly marked.
//   internal  = the day we want to be finished ourselves.
// Which of the two a kind of work must have is chosen in Settings. Nothing here emails a client.
import { nowIso } from "./portal.js";
import { ensureJobMeta } from "./jobs.js";

export const WORK_KINDS = [
  ["sa", "Self Assessment and landlord returns", /self assessment|landlord|sole trader|partnership|personal tax|tax return|non-resident|departure/, 1, 1],
  ["cgt", "Capital gains (60-day) returns", /capital gains|60-day/, 1, 1],
  ["company", "Company accounts and Corporation Tax", /accounts|ct600|corporation tax|confirmation statement/, 1, 1],
  ["vat", "VAT and CIS returns", /vat returns?|cis returns?|^vat(?! reg)/, 1, 1],
  ["payroll", "Payroll", /payroll|pension/, 1, 1],
  ["closing", "Closing a company", /clos(e|ing) (a|the) company|strike|dissol/, 1, 1],
  ["registration", "Registrations and company formation", /registration|register|formation|incorporat/, 0, 1],
  ["other", "Everything else (letters, reviews, advice)", /.*/, 0, 1],
];
const ORDER = ["cgt", "closing", "registration", "vat", "payroll"]; // the specific kinds win over words like "accounts" or "tax return"
export function workKind(service) {
  const s = String(service || "").toLowerCase(), hit = k => WORK_KINDS.find(x => x[0] === k)[2].test(s);
  if (/management accounts|lender|certificate|accountant's letter|historical|review/.test(s) && !/ct600|self assessment/.test(s)) return "other";
  return ORDER.find(hit) || ["company", "sa"].find(hit) || "other";
}
export function rulesOf(st) {
  let saved = {}; try { saved = JSON.parse((st && st.deadline_rules) || "{}"); } catch (e) {}
  return Object.fromEntries(WORK_KINDS.map(([k, label, , s, i]) => [k, { label, statutory: saved[k] ? !!saved[k].statutory : !!s, internal: saved[k] ? !!saved[k].internal : !!i }]));
}
export function cleanRules(v) {
  let x; try { x = typeof v === "string" ? JSON.parse(v) : v; } catch (e) { return null; }
  if (!x || typeof x !== "object") return null;
  return JSON.stringify(Object.fromEntries(WORK_KINDS.map(([k]) => [k, { statutory: !!(x[k] && x[k].statutory), internal: !!(x[k] && x[k].internal) }])));
}
let ready = false;
export async function ensureDeadlines(env) {
  if (ready) return;
  await ensureJobMeta(env);
  for (const c of ["statutory_date TEXT", "statutory_note TEXT", "statutory_by TEXT", "statutory_at TEXT", "no_statutory INTEGER NOT NULL DEFAULT 0", "internal_date TEXT"]) { try { await env.DB.prepare("ALTER TABLE job_meta ADD COLUMN " + c).run(); } catch (e) { /* already there */ } }
  ready = true;
}
const leftDays = d => d ? Math.floor((Date.parse(d + "T23:59:59Z") - Date.now()) / 864e5) : null;
// adds the deadline picture to each job of listJobs
export function withDeadlines(items, metaRows, rules) {
  const meta = new Map(metaRows.map(m => [m.invoice_id, m]));
  return items.map(j => {
    const m = meta.get(j.id) || {}, kind = workKind(j.service), rule = rules[kind], open = !["Done"].includes(j.stage);
    const statutory = m.statutory_date || (j.due_auto ? null : j.due_date) || null, filed = j.stage === "Submitted" || j.stage === "Done";
    const missing = [];
    if (open && !filed && rule.statutory && !statutory && !m.no_statutory) missing.push("statutory");
    if (open && !filed && rule.internal && !m.internal_date) missing.push("internal");
    return Object.assign(j, {
      kind, statutory_date: statutory, statutory_by: m.statutory_date ? m.statutory_by : null, statutory_at: m.statutory_date ? m.statutory_at : null, statutory_note: m.statutory_note || null, no_statutory: !!m.no_statutory,
      suggested_date: !statutory && !m.no_statutory && j.due_auto ? j.due_date : null,
      internal_date: m.internal_date || null, internal_left: leftDays(m.internal_date), deadline_missing: missing,
      due_date: statutory, due_auto: false, days_left: leftDays(statutory),
    });
  });
}
export async function setDeadline(env, invoiceId, b, by) {
  await ensureDeadlines(env);
  const day = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !isNaN(Date.parse(v)) && new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v ? v : null;
  const inv = await env.DB.prepare("SELECT id FROM invoices WHERE id = ?").bind(invoiceId).first();
  if (!inv) return "Job not found.";
  await env.DB.prepare("INSERT OR IGNORE INTO job_meta (invoice_id) VALUES (?)").bind(invoiceId).run();
  const now = nowIso(), up = (sql, ...v) => env.DB.prepare(`UPDATE job_meta SET ${sql}, updated_by = ?, updated_at = ? WHERE invoice_id = ?`).bind(...v, by, now, invoiceId).run();
  if (b.type === "statutory") {
    if (b.none) { await up("statutory_date = NULL, statutory_note = ?, statutory_by = ?, statutory_at = ?, no_statutory = 1", String(b.note || "").slice(0, 200) || null, by, now); return ""; }
    if (b.date && !day(b.date)) return "Choose a date.";
    await up("statutory_date = ?, statutory_note = ?, statutory_by = ?, statutory_at = ?, no_statutory = 0", day(b.date), String(b.note || "").slice(0, 200) || null, b.date ? by : null, b.date ? now : null);
    return "";
  }
  if (b.type === "internal") {
    if (b.date && !day(b.date)) return "Choose a date.";
    const m = await env.DB.prepare("SELECT statutory_date FROM job_meta WHERE invoice_id = ?").bind(invoiceId).first();
    if (b.date && m && m.statutory_date && b.date > m.statutory_date) return "The internal date is after the statutory deadline. Choose an earlier day.";
    await up("internal_date = ?", day(b.date)); return "";
  }
  return "Choose which deadline.";
}
export async function missingDeadlines(env, items) {
  return items.filter(j => j.deadline_missing && j.deadline_missing.length);
}
