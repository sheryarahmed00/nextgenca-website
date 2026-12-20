// Deadline reminders. Each piece of work (services row) can have a due date. While it is not
// filed (status Submitted or Completed), the client is emailed 60, 45, 30, 15, 10 and 5 days before.
// Runs once a day, started by the Gmail sync that calls the portal every few minutes (no extra scheduler).
import { nowIso, sendEmail, audit, getSettings } from "./portal.js";

export const REMINDER_DAYS = [60, 45, 30, 15, 10, 5];
const FILED = ["Submitted", "Completed"];

let ready = false;
export async function ensureDueSchema(env) {
  if (ready) return;
  for (const col of ["due_date TEXT", "due_label TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE services ADD COLUMN " + col).run(); } catch (e) { /* already there */ }
  }
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS reminders (id INTEGER PRIMARY KEY AUTOINCREMENT, service_id INTEGER NOT NULL, days INTEGER NOT NULL, days_left INTEGER, sent_to TEXT, sent_at TEXT NOT NULL, UNIQUE(service_id, days))`).run();
  ready = true;
}

export function daysLeft(due, now = new Date()) {
  const d = Date.parse(String(due).slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(d)) return null;
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  return Math.round((d - today) / 86400000);
}

const niceDate = d => new Date(String(d).slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

// Which reminder (if any) is due now for this work: the tightest step the date has reached that was not sent yet.
export function stepFor(left, sentDays) {
  if (left === null || left < 0) return null;
  const reached = REMINDER_DAYS.filter(t => left <= t);
  if (!reached.length) return null;
  const step = Math.min(...reached);
  return sentDays.some(d => d <= step) ? null : step;
}

async function sendOne(env, request, sv, step, left, actor) {
  const missing = await env.DB.prepare("SELECT label FROM checklist WHERE client_id = ? AND done_at IS NULL").bind(sv.client_id).all();
  let approvals = { results: [] };
  try { approvals = await env.DB.prepare("SELECT title FROM documents WHERE client_id = ? AND needs_approval = 1 AND approved_at IS NULL").bind(sv.client_id).all(); } catch (e) {}
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  const what = sv.due_label || "deadline";
  const when = left === 0 ? "today" : left === 1 ? "tomorrow" : `in ${left} days`;
  const need = [];
  if (missing.results.length) need.push("Please upload:\n" + missing.results.map(x => "  - " + x.label).join("\n"));
  if (approvals.results.length) need.push("Please check and approve:\n" + approvals.results.map(x => "  - " + x.title).join("\n"));
  const body = `Dear ${sv.client_name},\n\nA reminder that the ${what} for ${sv.service}${sv.period ? " (" + sv.period + ")" : ""} is ${niceDate(sv.due_date)}, ${when}.\n\n`
    + (need.length ? `To file on time we still need the following from you:\n\n${need.join("\n\n")}\n\nYou can do both in your client portal:\n${site}/portal\n\nLate filing can mean penalties, so please send these as soon as you can.`
      : `We have what we need from you and are working on it. You do not need to do anything now. You can follow the status in your client portal:\n${site}/portal`)
    + `\n\nIf anything has changed, reply to this email or call us.\n\nKind regards,\nNextGen Chartered Accountant`;
  const ok = await sendEmail(env, sv.client_email, `Reminder: ${sv.service} due ${niceDate(sv.due_date)} (${left === 0 ? "today" : left + (left === 1 ? " day" : " days") + " left"})`, body);
  if (!ok) return false;
  // mark this step and every earlier (larger) step as done, so missed ones are not sent late
  const now = nowIso();
  await env.DB.batch(REMINDER_DAYS.filter(t => t >= step).map(t => env.DB.prepare("INSERT OR IGNORE INTO reminders (service_id, days, days_left, sent_to, sent_at) VALUES (?, ?, ?, ?, ?)").bind(sv.id, t, t === step ? left : null, t === step ? sv.client_email : null, now)));
  await audit(env, request, actor, "deadline_reminder_sent", `service#${sv.id} client#${sv.client_id} ${sv.service} due ${sv.due_date} (${left} days left, ${step}-day reminder)${need.length ? " action needed" : ""}`);
  return true;
}

// Sends every reminder that is due. onlyServiceId + force: staff pressed "Send reminder now".
export async function runReminders(env, request, { actor = "reminders", onlyServiceId = null, force = false } = {}) {
  await ensureDueSchema(env);
  const rows = await env.DB.prepare(`SELECT s.*, c.name AS client_name, c.email AS client_email, c.active AS client_active
    FROM services s JOIN clients c ON c.id = s.client_id
    WHERE s.due_date IS NOT NULL AND s.due_date != '' AND s.status NOT IN ('Submitted','Completed') ${onlyServiceId ? "AND s.id = ?" : ""}`).bind(...(onlyServiceId ? [onlyServiceId] : [])).all();
  let sent = 0; const overdue = [];
  for (const sv of rows.results) {
    if (!sv.client_active) continue;
    const left = daysLeft(sv.due_date);
    if (left === null) continue;
    if (left < 0) { overdue.push(sv); continue; }
    const done = await env.DB.prepare("SELECT days FROM reminders WHERE service_id = ?").bind(sv.id).all();
    let step = stepFor(left, done.results.map(x => x.days));
    if (force && step === null) step = left <= 60 ? Math.min(...REMINDER_DAYS.filter(t => left <= t)) : 60;
    if (step === null) continue;
    if (force) await env.DB.prepare("DELETE FROM reminders WHERE service_id = ? AND days = ?").bind(sv.id, step).run();
    if (await sendOne(env, request, sv, step, left, actor)) sent++;
  }
  // tell staff once about work that has passed its due date without being filed
  if (!onlyServiceId && env.NOTIFY_EMAIL) {
    for (const sv of overdue) {
      const r = await env.DB.prepare("INSERT OR IGNORE INTO reminders (service_id, days, days_left, sent_to, sent_at) VALUES (?, -1, ?, ?, ?)").bind(sv.id, daysLeft(sv.due_date), env.NOTIFY_EMAIL, nowIso()).run();
      if (r.meta.changes) await sendEmail(env, env.NOTIFY_EMAIL, `OVERDUE: ${sv.service} for ${sv.client_name}`, `${sv.service}${sv.period ? " (" + sv.period + ")" : ""} for ${sv.client_name} <${sv.client_email}> was due on ${niceDate(sv.due_date)} and is not marked as Submitted or Completed in the portal.\n\nIf it has been filed, change the status and the reminders stop.\n\n${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
    }
  }
  return { sent, checked: rows.results.length, overdue: overdue.length };
}

// Once a day, from 08:00 UK time. Called on each Gmail sync; cheap when there is nothing to do.
export async function maybeRunReminders(env, request) {
  try {
    const uk = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/London" }));
    if (uk.getHours() < 8) return;
    const today = `${uk.getFullYear()}-${String(uk.getMonth() + 1).padStart(2, "0")}-${String(uk.getDate()).padStart(2, "0")}`;
    const st = await getSettings(env);
    if (st.reminders_last_run === today) return;
    await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('reminders_last_run', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(today).run();
    try { const { refreshAllCompanies } = await import("./companies-house.js"); await refreshAllCompanies(env, request); } catch (e) { console.log("companies house failed", e && e.message); }
    await runReminders(env, request);
    try { const { runChase } = await import("./chase.js"); await runChase(env, request); } catch (e) { console.log("chase failed", e && e.message); }
    // automatic quote follow-ups and the morning summary for staff
    try { const { runDaily } = await import("./extras.js"); await runDaily(env, request); } catch (e) { console.log("daily extras failed", e && e.message); }
    // daily self-check of every client-facing part, emailed to Sheryar
    try { const { runHealth, sendHealth } = await import("./health.js"); await sendHealth(env, request, await runHealth(env, request)); } catch (e) { console.log("health check failed", e && e.message); }
  } catch (e) { console.log("reminders failed", e && e.message); }
}

// A quote with a deadline: record the work straight away so the reminders can run before documents arrive.
export async function startWorkWithDeadline(env, clientId, { service, period, due_date, due_label }) {
  if (!due_date) return;
  await ensureDueSchema(env);
  const now = nowIso();
  await env.DB.prepare("INSERT INTO services (client_id, service, period, notes, status, start_date, due_date, due_label, created_at, updated_at) VALUES (?, ?, ?, ?, 'Waiting for client', ?, ?, ?, ?, ?)")
    .bind(clientId, service, period || null, "Waiting for your documents.", now.slice(0, 10), due_date, due_label || null, now, now).run();
}
