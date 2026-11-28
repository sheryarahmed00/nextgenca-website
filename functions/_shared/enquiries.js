// Enquiries & Calls: one row per prospective client (matched by email).
// Filled automatically by the Google Apps Script sync that runs in Sheryar's and
// Fiza's Google accounts (POST /api/enquiries-sync). Status and notes are typed
// by the team in the admin page and are never overwritten by the sync.

export const ENQ_STATUSES = ["New", "Call booked", "Quote sent", "Engagement sent", "Paid", "Draft shared", "Draft approved", "Completed", "Lost", "Not a lead"];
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
      (SELECT COUNT(*) FROM services s WHERE s.client_id = c.id AND s.status NOT IN ('Submitted','Completed')) AS open
    FROM clients c WHERE c.stage != 'rejected'`).all();
  for (const r of c.results) {
    const service = r.eng || r.wanted_service;
    if (r.done && !r.open) put(r.email, "Completed", r.name, service);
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
