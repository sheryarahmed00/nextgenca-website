// How the Gmail sync of each mailbox is doing: shown in Enquiries, watched for stops, and "Sync now".
// The scripts (functions/_apps-script/gmail-sync.gs) report here every minute. Alerts go to staff only, never to clients.
import { nowIso, sendEmail, cleanText } from "./portal.js";
import { MAILBOXES } from "./enquiries.js";

const LATE = 60 * 60000;        // no successful read for an hour = alert
const STATES = ["ok", "catching_up", "paused", "error"];
let ready = false;
export async function ensureSync(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS mail_sync (mailbox TEXT PRIMARY KEY, version INTEGER, state TEXT, pending INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, used INTEGER,
    error TEXT, retry_at TEXT, checkpoint TEXT, last_seen TEXT, asked_at TEXT, asked_by TEXT, alerted_at TEXT)`).run();
  try { await env.DB.prepare("ALTER TABLE enquiry_outbox ADD COLUMN sending_at TEXT").run(); } catch (e) { /* already there */ }
  ready = true;
}
const lastOk = async (env, name) => { const x = await env.DB.prepare("SELECT v FROM settings WHERE k = ?").bind("mailbox_sync_" + name).first(); return x ? x.v : null; };
export const markOk = (env, name) => env.DB.prepare("INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind("mailbox_sync_" + name, nowIso()).run();

// Called for every report of a mailbox. Returns true when staff pressed "Sync now" (handed over once).
export async function syncReport(env, name, b) {
  await ensureSync(env);
  const now = nowIso(), s = b.status && typeof b.status === "object" ? b.status : null, num = v => Math.max(0, Math.min(1e6, Math.floor(Number(v) || 0)));
  await env.DB.prepare("INSERT INTO mail_sync (mailbox, version, last_seen) VALUES (?, ?, ?) ON CONFLICT(mailbox) DO UPDATE SET version = excluded.version, last_seen = excluded.last_seen").bind(name, num(b.v) || 1, now).run();
  if (s) {
    const iso = v => { const d = new Date(v || ""); return isNaN(d) ? null : d.toISOString(); };
    const state = STATES.includes(s.state) ? s.state : "error";
    await env.DB.prepare("UPDATE mail_sync SET state = ?, pending = ?, skipped = ?, used = ?, error = ?, retry_at = ?, checkpoint = COALESCE(?, checkpoint) WHERE mailbox = ?")
      .bind(state, num(s.pending), num(s.skipped), num(s.used), cleanText(String(s.error || ""), 200) || null, iso(s.retry_at), iso(s.checkpoint), name).run();
    if (state === "ok" || state === "catching_up") await markOk(env, name);
  }
  // a reply that was handed over but never confirmed: do not send it again by itself (it may have gone), tell staff instead
  await env.DB.prepare("UPDATE enquiry_outbox SET status = 'failed', error = 'Not confirmed. Check the Sent folder before sending it again.' WHERE mailbox = ? AND status = 'sending' AND sending_at < ?").bind(name, new Date(Date.now() - 15 * 60000).toISOString()).run();
  if (!b.beat) return false;
  const r = await env.DB.prepare("UPDATE mail_sync SET asked_at = NULL WHERE mailbox = ? AND asked_at IS NOT NULL").bind(name).run();
  return !!r.meta.changes;
}

export async function syncStatus(env) {
  await ensureSync(env);
  const rows = Object.fromEntries((await env.DB.prepare("SELECT * FROM mail_sync").all()).results.map(r => [r.mailbox, r]));
  const out = [];
  for (const name of Object.keys(MAILBOXES)) {
    const r = rows[name] || {}, ok = await lastOk(env, name), late = !ok || Date.now() - Date.parse(ok) > LATE, silent = !r.last_seen || Date.now() - Date.parse(r.last_seen) > 10 * 60000 && !((r.version || 1) < 2 && !late); // version 1 does not report every minute
    out.push({ mailbox: name, lastOk: ok, state: silent ? "silent" : r.state === "paused" || r.state === "error" ? r.state : late ? "late" : r.state || "ok", late, pending: r.pending || 0, skipped: r.skipped || 0,
      error: r.error || "", retryAt: r.state === "paused" ? r.retry_at : null, used: r.used, version: r.version || 1, asked: !!r.asked_at });
  }
  return out;
}
export async function askSync(env, name, by) {
  await ensureSync(env);
  await env.DB.prepare("INSERT INTO mail_sync (mailbox, asked_at, asked_by) VALUES (?, ?, ?) ON CONFLICT(mailbox) DO UPDATE SET asked_at = excluded.asked_at, asked_by = excluded.asked_by").bind(name, nowIso(), by).run();
}

// One alert when a mailbox has not been read for an hour, one message when it works again. Checked from several places
// (the other mailbox, the backup script, open staff pages), so a script that has stopped completely is noticed too.
let checked = 0;
export async function maybeSyncAlert(env, force) {
  if (!force && Date.now() - checked < 60000) return;
  checked = Date.now();
  try {
    const to = String(env.NOTIFY_EMAIL || "").trim(), ago = v => v ? new Date(v).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "never";
    for (const s of await syncStatus(env)) {
      if (!s.lastOk) continue; // never connected: nothing has stopped
      const r = await env.DB.prepare("SELECT alerted_at FROM mail_sync WHERE mailbox = ?").bind(s.mailbox).first();
      const open = !!(r && r.alerted_at);
      if (s.late && !open) {
        await env.DB.prepare("INSERT INTO mail_sync (mailbox) VALUES (?) ON CONFLICT(mailbox) DO NOTHING").bind(s.mailbox).run();
        const c = await env.DB.prepare("UPDATE mail_sync SET alerted_at = ? WHERE mailbox = ? AND alerted_at IS NULL").bind(nowIso(), s.mailbox).run();
        if (!c.meta.changes) continue; // another request has just sent it
        const why = s.state === "paused" ? "Gmail's daily limit was reached. It tries again by itself" + (s.retryAt ? " (next: " + ago(s.retryAt) + ")" : "") + " and then fills in what was missed."
          : s.state === "silent" ? "The script in that Google account has stopped reporting. Open script.google.com in that account and check the \"NextGen Enquiries Sync\" project."
          : "The last error was: " + (s.error || "not known") + ".";
        if (to) await sendEmail(env, to, `${s.mailbox}'s email sync has stopped (last worked ${ago(s.lastOk)})`, `New emails and replies in ${s.mailbox}'s inbox are not reaching the portal.\n\nLast successful sync: ${ago(s.lastOk)}\n${why}\n\nYou can press "Sync now" in the portal: Enquiries & Calls.\nUntil it works again, please look in that Gmail inbox directly.`, { toStaff: true });
      } else if (!s.late && open) {
        const c = await env.DB.prepare("UPDATE mail_sync SET alerted_at = NULL WHERE mailbox = ? AND alerted_at IS NOT NULL").bind(s.mailbox).run();
        if (c.meta.changes && to) await sendEmail(env, to, `${s.mailbox}'s email sync works again`, `The portal is reading ${s.mailbox}'s inbox again.${s.pending ? ` It is still filling in ${s.pending} conversations.` : " Everything that was missed has been filled in."}`, { toStaff: true });
      }
    }
  } catch (e) { console.log("sync alert failed", e && e.message); }
}
