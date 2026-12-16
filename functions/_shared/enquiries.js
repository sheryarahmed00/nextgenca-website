// Enquiries & Calls: one row per prospective client (matched by email).
// Filled automatically by the Google Apps Script sync that runs in Sheryar's and
// Fiza's Google accounts (POST /api/enquiries-sync). Status and notes are typed
// by the team in the admin page and are never overwritten by the sync.

import { sendEmail } from "./portal.js";

export const ENQ_STATUSES = ["New", "Call booked", "Quote sent", "Engagement sent", "Paid", "Draft shared", "Draft approved", "Submitted", "Completed", "Monthly client", "Lost", "Not a lead"]; // "Monthly client" is set by hand and sits after Completed, so the automatic portal link never moves it
export const MAILBOXES = { Sheryar: "sheryar", Fiza: "fiza" };

let ready = false;
export async function ensureEnquirySchema(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS enquiries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      name TEXT, phone TEXT, service TEXT, query TEXT,
      form_at TEXT, call_at TEXT, call_booked_at TEXT, call_with TEXT,
      sheryar_last_at TEXT, sheryar_last_from TEXT, sheryar_said TEXT, sheryar_count INTEGER, sheryar_link TEXT,
      fiza_last_at TEXT, fiza_last_from TEXT, fiza_said TEXT, fiza_count INTEGER, fiza_link TEXT,
      status TEXT NOT NULL DEFAULT 'New', notes TEXT,
      created_at TEXT NOT NULL, synced_at TEXT, updated_at TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_enq_status ON enquiries(status)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS enquiry_messages (
      msg_id TEXT PRIMARY KEY, email TEXT NOT NULL, mailbox TEXT NOT NULL, at TEXT NOT NULL,
      side TEXT NOT NULL, sender TEXT, subject TEXT, body TEXT, synced_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_enqmsg_email ON enquiry_messages(email, at)`),
    // replies written in the portal; the Gmail program of that mailbox sends them (as a normal reply in the same thread)
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS enquiry_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, mailbox TEXT NOT NULL,
      reply_to TEXT, subject TEXT, body TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued', sent_at TEXT, error TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sync_senders (email TEXT PRIMARY KEY, aud TEXT NOT NULL, created_at TEXT NOT NULL)`),
  ]);
  try { await env.DB.prepare("UPDATE enquiries SET status = 'Completed' WHERE status = 'Work done'").run(); } catch (e) {}
  // reminders to the team while a client waits for our reply
  for (const c of ["nag_for TEXT", "nag_sent_at TEXT", "nag_off TEXT", "call_result TEXT", "call_result_for TEXT", "call_cancel_state TEXT", "call_cancel_error TEXT"]) { try { await env.DB.prepare("ALTER TABLE enquiries ADD COLUMN " + c).run(); } catch (e) {} }
  ready = true;
}

const EMAIL_RE = /^[^\s@<>"']{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,}$/;
export function enqEmail(v) {
  const e = String(v || "").trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : "";
}
// keeps line breaks (for message bodies and form text)
export function enqBody(v, max) {
  return String(v ?? "").replace(/\r/g, "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
    .replace(/\n{3,}/g, "\n\n").trim().slice(0, max) || null;
}
export function enqText(v, max) {
  return String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max) || null;
}
export function enqDate(v) {
  if (!v) return null;
  const d = new Date(v);
  return isNaN(d) ? null : d.toISOString();
}
export function enqLink(v) {
  const s = String(v || "").trim();
  return /^https:\/\/mail\.google\.com\/[^\s"'<>]{1,500}$/.test(s) ? s : null;
}

// Keeps Enquiries in step with the client portal: a quote sent, an engagement letter issued, a paid invoice or
// finished work moves the enquiry forward by itself (never backwards, and never out of Lost / Not a lead).
// A portal client who never emailed (e.g. came by WhatsApp) is added, so every won client shows under "Closed – won".
export async function linkPortalToEnquiries(env) {
  const now = new Date().toISOString();
  const want = {}; // email -> { status, name, service }
  const put = (email, status, name, service) => {
    email = String(email || "").toLowerCase(); if (!email) return;
    const cur = want[email];
    if (!cur || ENQ_STATUSES.indexOf(status) > ENQ_STATUSES.indexOf(cur.status)) want[email] = { status, name: name || (cur && cur.name), service: service || (cur && cur.service) };
  };
  try {
    const q = await env.DB.prepare("SELECT email, name, service FROM quotes WHERE status IN ('sent','viewed','accepted','invoiced') AND COALESCE(kind,'quote') = 'quote'").all();
    for (const r of q.results) put(r.email, "Quote sent", r.name, r.service);
  } catch (e) { /* no quotes table yet */ }
  const c = await env.DB.prepare(`SELECT c.email, c.name, c.wanted_service,
      (SELECT e.service FROM engagements e WHERE e.client_id = c.id ORDER BY e.id DESC LIMIT 1) AS eng,
      (SELECT COUNT(*) FROM invoices i WHERE i.client_id = c.id AND i.status = 'paid') AS paid,
      (SELECT COUNT(*) FROM services s WHERE s.client_id = c.id AND s.status IN ('Submitted','Completed')) AS done,
      (SELECT COUNT(*) FROM documents d WHERE d.client_id = c.id AND d.category = 'draft') AS drafts,
      (SELECT COUNT(*) FROM documents d WHERE d.client_id = c.id AND d.category = 'draft' AND d.approved_at IS NOT NULL) AS approved,
      (SELECT COUNT(*) FROM services s WHERE s.client_id = c.id AND s.status NOT IN ('Submitted','Completed')) AS open,
      (SELECT COUNT(*) FROM services s WHERE s.client_id = c.id AND s.status = 'Submitted') AS filed
    FROM clients c WHERE c.stage != 'rejected'`).all();
  for (const r of c.results) {
    const service = r.eng || r.wanted_service;
    // filed with HMRC / Companies House: Submitted; Completed once every work line is marked Completed
    if (r.done && !r.open && !r.filed) put(r.email, "Completed", r.name, service);
    else if (r.filed) put(r.email, "Submitted", r.name, service);
    else if (r.approved) put(r.email, "Draft approved", r.name, service);
    else if (r.drafts) put(r.email, "Draft shared", r.name, service);
    else if (r.paid) put(r.email, "Paid", r.name, service);
    else if (r.eng) put(r.email, "Engagement sent", r.name, service);
  }
  const emails = Object.keys(want);
  for (let i = 0; i < emails.length; i += 50) {
    const part = emails.slice(i, i + 50);
    const ex = await env.DB.prepare(`SELECT email, status FROM enquiries WHERE email IN (${part.map(() => "?").join(",")})`).bind(...part).all();
    const have = Object.fromEntries(ex.results.map(x => [x.email, x.status]));
    const stmts = [];
    for (const email of part) {
      const w = want[email], cur = have[email];
      if (cur === undefined) stmts.push(env.DB.prepare("INSERT OR IGNORE INTO enquiries (email, name, service, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)").bind(email, w.name || null, w.service || null, w.status, now, now));
      else if (!["Lost", "Not a lead"].includes(cur) && ENQ_STATUSES.indexOf(w.status) > ENQ_STATUSES.indexOf(cur)) stmts.push(env.DB.prepare("UPDATE enquiries SET status = ?, service = COALESCE(service, ?), updated_at = ? WHERE email = ?").bind(w.status, w.service || null, now, email));
    }
    if (stmts.length) await env.DB.batch(stmts);
  }
}

// ---------------------------------------------------------------- "client is waiting" reminders to the team
// A client wrote last (or filled the website form) and nobody has answered for 3 hours: the team is emailed,
// and again every 3 hours until someone replies. 08:00-21:00 UK only, for up to 7 days per client email.
// Stops when we reply, when the enquiry is Lost / Not a lead / Completed, or "No reply needed" is pressed.
export const NAG_HOURS = 3;
export function waitingSince(e) {
  const s = Date.parse(e.sheryar_last_at || "") || 0, f = Date.parse(e.fiza_last_at || "") || 0;
  if (!s && !f) return e.form_at && e.status === "New" ? { at: e.form_at, mailbox: null } : null;
  const m = s >= f ? { at: e.sheryar_last_at, from: e.sheryar_last_from, mailbox: "Sheryar" } : { at: e.fiza_last_at, from: e.fiza_last_from, mailbox: "Fiza" };
  return m.from === "Client" ? m : null;
}
// Does this inbound email still need an answer from us? Automated mail and plain acknowledgements do not.
const AUTO_SENDER = /^(no-?reply|do-?not-?reply|notifications?|notify|mailer-daemon|postmaster|bounces?|alerts?|automated|system)@/i;
const AUTO_TEXT = /\b(verify your|verification (code|link|email)|confirm your (email|account|address)|activate your account|one[- ]time (code|password|passcode)|password reset|reset your password|unsubscribe|do not reply|please don't reply|this is an automated|automatically generated|order confirmation|payment receipt|receipt for your|has been merged|merge has been|account(s)? (have|has) been merged|your (ticket|case|request) (number|reference|id)|we have received your (request|enquiry|message))\b/i;
const ASKS = /\?|\b(please (send|confirm|advise|let|call|ring|provide|share|update|check|review|reply|respond|explain|clarify|arrange|book|tell|help|issue|prepare|amend|correct|resend|chase)|could you|can you|would you|will you|are you able|let me know|let us know|kindly|i need|we need|i would like|i'd like|we would like|we'd like|is it possible|is there any|when (can|will|do|would)|how (do|can|much|long|would)|what (is|are|do|does|should|would)|which (one|option)|do you|does this|did you)\b/i;
const ACK = /\b(thank|thanks|cheers|noted|great|perfect|lovely|brilliant|sounds good|will do|i('|’)ll|we('|’)ll|i will|we will|look(ing)? forward|on the (google )?meet|on the call|joined|got it|received|appreciate|no problem|no worries|all good|that's fine|that is fine|have a (good|great|lovely|nice)|merry christmas|happy (christmas|holidays|new year)|in the meantime|waiting (for|on)|i('|’)m waiting|we('|’)re waiting|will wait|bear with)\b/i;
export function needsReply(subject, body, sender) {
  const text = String(body || "").replace(/\s+/g, " ").trim();
  const all = String(subject || "") + " " + text;
  if (AUTO_SENDER.test(String(sender || ""))) return false;
  if (AUTO_TEXT.test(all)) return false;
  if (ASKS.test(text)) return true;               // a question or a request
  if (ACK.test(text)) return false;               // thanks / noted / we'll come back to you / waiting on someone
  return text.length > 0;                         // anything else written to us: treat as needing an answer
}

// The client's emails after our last reply (Gmail in either mailbox, a reply written in the portal, or a portal chat
// message), and whether any of them still needs an answer. null = nothing to remind about.
export async function pendingReply(env, e) {
  const base = waitingSince(e);
  if (!base) return null;
  if (!base.mailbox) return Object.assign({ first: base.at }, base);       // website form never answered
  const msgs = (await env.DB.prepare("SELECT at, side, sender, subject, body FROM enquiry_messages WHERE email = ? ORDER BY at DESC LIMIT 40").bind(e.email).all()).results;
  if (!msgs.length) return Object.assign({ first: base.at }, base);
  let ours = msgs.filter(m => m.side !== "Client").reduce((a, m) => (m.at > a ? m.at : a), "");
  try { const o = await env.DB.prepare("SELECT MAX(created_at) AS t FROM enquiry_outbox WHERE email = ? AND status != 'failed'").bind(e.email).first(); if (o && o.t > ours) ours = o.t; } catch (x) {}
  try {
    const c = await env.DB.prepare("SELECT MAX(m.at) AS t FROM client_messages m JOIN clients c ON c.id = m.client_id WHERE lower(c.email) = lower(?) AND m.side = 'firm'").bind(e.email).first();
    if (c && c.t > ours) ours = c.t;
  } catch (x) {}
  const after = msgs.filter(m => m.side === "Client" && m.at > ours);
  if (!after.length) return null;
  // emails already covered by "No reply needed" never count again; a newer one on the same thread does
  const real = after.filter(m => !(e.nag_off && m.at <= e.nag_off)).filter(m => needsReply(m.subject, m.body, m.sender && /@/.test(m.sender) ? m.sender : e.email));
  if (!real.length || AUTO_SENDER.test(e.email)) return null;
  return { at: after[0].at, first: real[real.length - 1].at, mailbox: base.mailbox };
}
// The latest client email, used by "No reply needed" so every email up to now is covered.
export async function latestClientAt(env, e) {
  const w = waitingSince(e);
  let at = w ? w.at : null;
  try { const r = await env.DB.prepare("SELECT MAX(at) AS t FROM enquiry_messages WHERE email = ? AND side = 'Client'").bind(e.email).first(); if (r && r.t && (!at || r.t > at)) at = r.t; } catch (x) {}
  return at;
}

export async function maybeNagWaiting(env, { force } = {}) {
  try {
    await ensureEnquirySchema(env);
    const uk = new Date(new Date().toLocaleString("en-US", { timeZone: "Europe/London" }));
    if (!force && (uk.getHours() < 8 || uk.getHours() >= 21)) return 0;
    const now = Date.now(), nowS = new Date(now).toISOString();
    if (!force) {
      const last = await env.DB.prepare("SELECT v FROM settings WHERE k = 'enq_nag_run'").first();
      if (last && now - Date.parse(last.v) < 10 * 60000) return 0;
      await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('enq_nag_run', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(nowS).run();
    }
    const r = await env.DB.prepare("SELECT * FROM enquiries WHERE status NOT IN ('Lost', 'Not a lead', 'Completed')").all();
    // a reply sent from a mailbox that has not reported in lately is not in the portal yet: don't nag on old data
    const FRESH = 40 * 60000;
    const seen = {};
    for (const name of Object.keys(MAILBOXES)) { const x = await env.DB.prepare("SELECT v FROM settings WHERE k = ?").bind("mailbox_sync_" + name).first(); seen[name] = x ? Date.parse(x.v) : 0; }
    const stale = Object.keys(seen).filter(n => !(now - seen[n] < FRESH));
    const due = [];
    for (const e of r.results) {
      const w = await pendingReply(env, e); if (!w) continue;
      // website form not answered: every mailbox must be up to date; an email: every mailbox too, as the reply may come from the other one
      if (stale.length) continue;
      const age = now - Date.parse(w.first || w.at);
      if (!(age > NAG_HOURS * 3600000) || age > 7 * 864e5) continue;
      if (e.nag_off && e.nag_off >= w.at) continue;   // "No reply needed" covers every email up to that one
      if (e.nag_for === w.at && e.nag_sent_at && now - Date.parse(e.nag_sent_at) < NAG_HOURS * 3600000 - 5 * 60000) continue;
      due.push({ e, w, hours: Math.floor(age / 3600000) });
    }
    // a mailbox that stopped reporting in for 2 hours: tell the team once a day, so the sync gets fixed
    for (const n of Object.keys(seen)) {
      if (!seen[n] || now - seen[n] < 2 * 3600000) continue;
      const k = "mailbox_stale_warned_" + n, today = nowS.slice(0, 10);
      const w = await env.DB.prepare("SELECT v FROM settings WHERE k = ?").bind(k).first();
      if (w && w.v === today) continue;
      await env.DB.prepare("INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, today).run();
      const to = String(env.NOTIFY_EMAIL || "").trim();
      if (to) await sendEmail(env, to, `${n}'s inbox has not synced with the portal since ${new Date(seen[n]).toLocaleString("en-GB", { timeZone: "Europe/London", hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" })}`,
        `The portal has not heard from ${n}'s mailbox (${MAILBOXES[n]}@nextgenca.co.uk) for over 2 hours, so new emails and replies from that inbox are not showing in Enquiries & Calls.\n\n"Reply needed" reminders are paused until it syncs again, so you don't get reminders for clients who were already answered.\n\nTo fix: open script.google.com in ${n}'s Google account, open the NextGen sync script and check its trigger (every 15 minutes) and the Executions list for errors.`, { noCc: true });
    }
    if (!due.length) return 0;
    due.sort((a, b) => b.hours - a.hours);
    const how = h => h < 48 ? h + " hours" : Math.floor(h / 24) + " days";
    const lines = due.map(({ e, w, hours }) => `- ${e.name || e.email} <${e.email}>: waiting ${how(hours)}${w.mailbox ? " (in " + w.mailbox + "'s inbox)" : " (website form, not answered yet)"}${e.service ? " - " + e.service : ""}`);
    const to = new Set([String(env.NOTIFY_EMAIL || "").trim().toLowerCase()].filter(Boolean));
    for (const d of due) if (d.w.mailbox && MAILBOXES[d.w.mailbox]) to.add(MAILBOXES[d.w.mailbox] + "@nextgenca.co.uk");
    const subject = due.length === 1 ? `Reply needed: ${due[0].e.name || due[0].e.email} has waited ${how(due[0].hours)}` : `Reply needed: ${due.length} clients are waiting`;
    const text = `These clients wrote to us and have had no reply for more than ${NAG_HOURS} hours:\n\n${lines.join("\n")}\n\nReply from the portal: https://nextgenca.co.uk/portal-admin (Enquiries & Calls > the client > Messages & reply).\nIf an email needs no answer, open the client and press "No reply needed".\n\nThis reminder repeats every ${NAG_HOURS} hours (08:00-21:00) until someone replies.`;
    for (const addr of to) await sendEmail(env, addr, subject, text, { noCc: true });
    await env.DB.batch(due.map(({ e, w }) => env.DB.prepare("UPDATE enquiries SET nag_for = ?, nag_sent_at = ? WHERE id = ?").bind(w.at, nowS, e.id)));
    return due.length;
  } catch (err) { console.log("nag failed", err && err.message); return 0; }
}
