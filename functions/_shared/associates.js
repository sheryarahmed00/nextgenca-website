// Associates: accountants or firms NextGen outsources work TO (the reverse of partners, who send work to NextGen).
//   associates            the associate (person or firm), onboarding status, agreement signature, payment details note
//   associate_docs        their verification documents (photo ID, proof of address, qualification, insurance)
//   associate_kyc         online ID checks (Didit) of the associate
//   associate_jobs        a job NextGen gives the associate: service, client (name or code), period, due date, fee we pay
//   associate_job_files   files on a job: records from NextGen, work from the associate
//   associate_events      job history (status changes, notes)
//   associate_messages    chat between NextGen and the associate (per job, or general when job_id is NULL)
import { nowIso, audit, sendEmail, gbp, cleanText } from "./portal.js";

export const JOB_STATUSES = ["Offered", "Accepted", "In progress", "Query", "Submitted for review", "Changes requested", "Approved", "Paid", "Declined", "Cancelled"];
// progress bar the associate and staff see
export const JOB_STEPS = ["Offered", "Accepted", "In progress", "Submitted for review", "Approved", "Paid"];
export const DOC_KINDS = { photo_id: "Photo ID (passport or driving licence)", address: "Proof of address (last 3 months)", qualification: "Qualification or membership certificate", insurance: "Professional indemnity insurance", other: "Other document" };
export const REQUIRED_DOCS = ["photo_id", "address", "qualification"];
export const SERVICES = [
  "Bookkeeping", "VAT return", "Year-end accounts (limited company)", "Corporation tax return (CT600)", "Self Assessment tax return",
  "Sole trader accounts", "Payroll", "Management accounts", "Confirmation statement", "Review of client records", "Other work",
];

export async function ensureAssociateSchema(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS associates (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, company TEXT, phone TEXT,
      country TEXT, address TEXT, body TEXT, member_no TEXT, skills TEXT, pay_terms TEXT, pay_note TEXT,
      status TEXT NOT NULL DEFAULT 'invited', details_at TEXT, signed_name TEXT, signed_at TEXT, signed_ip TEXT, agreement_text TEXT, agreement_hash TEXT,
      approved_at TEXT, approved_by TEXT, notes TEXT, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS associate_docs (id INTEGER PRIMARY KEY AUTOINCREMENT, associate_id INTEGER NOT NULL, kind TEXT NOT NULL, filename TEXT NOT NULL,
      content_type TEXT, size INTEGER, storage_key TEXT NOT NULL, uploaded_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS associate_kyc (session_id TEXT PRIMARY KEY, associate_id INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS associate_jobs (id INTEGER PRIMARY KEY AUTOINCREMENT, associate_id INTEGER NOT NULL, service TEXT NOT NULL, client_label TEXT NOT NULL,
      client_id INTEGER, period TEXT, due_date TEXT, fee_pence INTEGER NOT NULL DEFAULT 0, instructions TEXT, deliverables TEXT, status TEXT NOT NULL DEFAULT 'Offered', status_note TEXT,
      client_fee_pence INTEGER, service_id INTEGER, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, accepted_at TEXT, submitted_at TEXT, approved_at TEXT, paid_at TEXT, paid_ref TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS associate_job_files (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, side TEXT NOT NULL, title TEXT NOT NULL, filename TEXT NOT NULL,
      content_type TEXT, size INTEGER, storage_key TEXT NOT NULL, uploaded_by TEXT, uploaded_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS associate_events (id INTEGER PRIMARY KEY AUTOINCREMENT, job_id INTEGER NOT NULL, at TEXT NOT NULL, status TEXT, note TEXT, by TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS associate_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, associate_id INTEGER NOT NULL, job_id INTEGER, side TEXT NOT NULL, author TEXT NOT NULL,
      body TEXT NOT NULL, at TEXT NOT NULL, read_at TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_amsg ON associate_messages(associate_id, id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_ajob ON associate_jobs(associate_id)`),
  ]);
}

export async function associateOfEmail(env, email) {
  await ensureAssociateSchema(env);
  return env.DB.prepare("SELECT * FROM associates WHERE email = ? AND status != 'removed'").bind(String(email || "").toLowerCase()).first();
}
export const jobRef = id => "A-" + String(id).padStart(4, "0");

// details -> documents -> agreement -> review (NextGen checks) -> active
export function stepOf(a, docs, kycOk) {
  if (a.status === "suspended") return "suspended";
  if (a.status === "active") return "active";
  if (!a.details_at) return "details";
  const kinds = new Set(docs.map(d => d.kind));
  if (!(kycOk || kinds.has("photo_id")) || !kinds.has("address") || !kinds.has("qualification")) return "documents";
  if (!a.signed_at) return "agreement";
  return "review";
}

export const PAY_TERMS = { per_job: "within 14 days of NextGen approving each job", monthly: "monthly: approved jobs are paid by the 10th of the following month" };

export function agreementText(a) {
  const pay = PAY_TERMS[a.pay_terms] || PAY_TERMS.per_job;
  return `SUBCONTRACTOR AGREEMENT

Between: S. Ahmed ACA, trading as NextGen Chartered Accountant, ICAEW member firm C011010236, Runham Close, Luton LU4 0HA ("NextGen")
And: ${a.company ? a.company + " (" + a.name + ")" : a.name}, ${a.address || ""}${a.country ? ", " + a.country : ""} ("the Associate")

1. The work
1.1 NextGen may offer the Associate pieces of work ("Jobs") through the NextGen associate portal. Each Job states the service, the period, the deadline, what NextGen will provide, what the Associate must deliver and the fee.
1.2 The Associate may accept or decline each Job. Once accepted, the Associate will complete it with reasonable skill and care, to the professional and ethical standards of their professional body, and by the deadline. If a deadline cannot be met, the Associate tells NextGen through the portal as soon as they know.
1.3 NextGen reviews all work before it is used. The Associate will make reasonable corrections NextGen asks for at no extra cost.
1.4 The Associate does not sign, file or submit anything to HMRC, Companies House or any other body on behalf of a NextGen client unless the Job says so in writing.

2. NextGen's clients
2.1 The clients belong to NextGen. The Associate will not contact a NextGen client directly, and all questions go through NextGen in the portal.
2.2 During this agreement and for 12 months after it ends, the Associate will not offer services to, or accept work from, any NextGen client whose details they received through a Job, unless NextGen agrees in writing.

3. Confidentiality
3.1 All client information and NextGen information is confidential. The Associate uses it only to do the Job and does not disclose it to anyone, except where the law requires.
3.2 This continues after the agreement ends.

4. Data protection (UK GDPR Article 28)
4.1 For client personal data, NextGen is the controller and the Associate is the processor. The Associate will:
  (a) process personal data only on NextGen's documented instructions (the Job), including for any transfer outside the UK;
  (b) ensure anyone working on the data is bound by confidentiality;
  (c) keep the data secure (strong passwords, encrypted devices, no public or shared computers, no personal email or messaging apps for client files), and use the portal to exchange files;
  (d) not use another subcontractor without NextGen's prior written consent;
  (e) help NextGen respond to data subject requests and meet its security and breach obligations;
  (f) tell NextGen without delay, and within 24 hours, of any personal data breach;
  (g) delete all client data from their own systems within 30 days of the Job being approved, unless the law requires it to be kept, and confirm this if asked;
  (h) give NextGen the information needed to show these obligations are met.

5. Anti-money laundering
5.1 If the Associate knows or suspects money laundering or terrorist financing in connection with a Job, they will tell NextGen's money laundering reporting officer (Sheryar Ahmed) at once, through the portal or by email, and will not discuss it with the client or anyone else ("tipping off").
5.2 The Associate confirms they are supervised for AML by their professional body or another supervisor where the law requires.

6. Fees and payment
6.1 The fee for each Job is shown on the Job. Payment terms: ${pay}. Fees are paid by bank transfer to the account the Associate gives NextGen.
6.2 The Associate is an independent contractor, not an employee. They are responsible for their own tax, National Insurance and any VAT. If they are VAT registered, they add VAT to their invoice.
6.3 No fee is due for a Job that is declined, cancelled before work starts, or not delivered.

7. Ownership of the work
7.1 All work produced for a Job belongs to NextGen once paid for. The Associate may not reuse it.

8. Insurance and standards
8.1 The Associate keeps appropriate professional indemnity insurance where their professional body requires it, and tells NextGen of any disciplinary action or condition on their practising status.

9. Ending this agreement
9.1 Either side may end this agreement by written notice through the portal. Jobs already accepted are completed and paid unless both sides agree otherwise. NextGen may end it at once for a serious breach (including of sections 2, 3, 4 or 5).

10. General
10.1 This agreement is governed by the law of England and Wales.
10.2 The Associate signs electronically in the portal. NextGen keeps a copy of the signed text, the name, date, time and IP address.`;
}

export async function hashText(t) {
  const h = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function jobEvent(env, jobId, status, note, by) {
  await env.DB.prepare("INSERT INTO associate_events (job_id, at, status, note, by) VALUES (?, ?, ?, ?, ?)").bind(jobId, nowIso(), status || null, note ? String(note).slice(0, 2000) : null, by || null).run();
}

// messages between NextGen ("firm") and the associate. job_id NULL = general chat.
export async function msgList(env, associateId, jobId, after, reader) {
  const r = await env.DB.prepare(`SELECT id, job_id, side, author, body, at, read_at FROM associate_messages WHERE associate_id = ? AND ${jobId ? "job_id = ?" : "job_id IS NULL"} AND id > ? ORDER BY id LIMIT 500`)
    .bind(...(jobId ? [associateId, jobId, Number(after) || 0] : [associateId, Number(after) || 0])).all();
  const other = reader === "associate" ? "firm" : "associate";
  if (r.results.some(m => m.side === other && !m.read_at))
    await env.DB.prepare(`UPDATE associate_messages SET read_at = ? WHERE associate_id = ? AND ${jobId ? "job_id = ?" : "job_id IS NULL"} AND side = ? AND read_at IS NULL`).bind(...(jobId ? [nowIso(), associateId, jobId, other] : [nowIso(), associateId, other])).run();
  return r.results.map(m => ({ id: m.id, side: m.side === "associate" ? "client" : "firm", author: reader === "associate" && m.side === "firm" ? "NextGen" : m.author, body: m.body, at: m.at, read: !!m.read_at }));
}
export async function msgPost(env, a, jobId, side, author, text) {
  const body = cleanText(text, 3000);
  if (!body) return { error: "Write your message first." };
  const now = nowIso();
  const recent = await env.DB.prepare("SELECT at FROM associate_messages WHERE associate_id = ? AND side = ? ORDER BY id DESC LIMIT 1").bind(a.id, side).first();
  const quiet = !recent || Date.now() - new Date(recent.at).getTime() > 10 * 60 * 1000;
  const r = await env.DB.prepare("INSERT INTO associate_messages (associate_id, job_id, side, author, body, at) VALUES (?, ?, ?, ?, ?, ?)").bind(a.id, jobId || null, side, author, body, now).run();
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  let where = "general chat";
  if (jobId) { const j = await env.DB.prepare("SELECT id, service, client_label FROM associate_jobs WHERE id = ?").bind(jobId).first(); if (j) where = `${jobRef(j.id)} ${j.service} (${j.client_label})`; }
  try {
    if (quiet && side === "associate" && env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Associate message: ${a.name} – ${where}`, `${a.name} wrote (${where}):\n\n${body}\n\nReply in the portal: ${site}/portal-admin (Associates tab)`);
    if (quiet && side === "firm") await sendEmail(env, a.email, "New message from NextGen", `Dear ${a.name},\n\nNextGen has sent you a message about ${where}. Log in to read it and reply:\n${site}/associate\n\nNextGen Chartered Accountant`, { noCc: true });
  } catch (e) { console.log("associate msg email", e && e.message); }
  return { ok: true, id: r.meta.last_row_id, at: now };
}

export function publicJob(j, unread) {
  return { id: j.id, ref: jobRef(j.id), service: j.service, client_label: j.client_label, period: j.period, due_date: j.due_date, fee_pence: j.fee_pence,
    instructions: j.instructions, deliverables: j.deliverables, status: j.status, status_note: j.status_note, created_at: j.created_at, updated_at: j.updated_at,
    accepted_at: j.accepted_at, submitted_at: j.submitted_at, approved_at: j.approved_at, paid_at: j.paid_at, paid_ref: j.paid_ref, unread: unread || 0 };
}

export async function associateKycApply(env, request, sessionId, status, decision) {
  try {
    await ensureAssociateSchema(env);
    const k = await env.DB.prepare("SELECT * FROM associate_kyc WHERE session_id = ?").bind(sessionId).first();
    if (!k) return { ok: false };
    let summary = "";
    try {
      const idv = decision && (decision.id_verification || (decision.id_verifications || [])[0]);
      if (idv) summary = [idv.full_name || [idv.first_name, idv.last_name].filter(Boolean).join(" "), idv.document_type, idv.issuing_state_name || idv.issuing_state].filter(Boolean).join(", ").slice(0, 300);
    } catch (e) {}
    await env.DB.prepare("UPDATE associate_kyc SET status = ?, summary = COALESCE(NULLIF(?, ''), summary), updated_at = ? WHERE session_id = ?").bind(String(status).slice(0, 40), summary, nowIso(), sessionId).run();
    await audit(env, request, "didit", "associate_kyc_" + String(status).toLowerCase().replace(/\s+/g, "_"), `associate#${k.associate_id} ${sessionId}`);
    return { ok: true };
  } catch (e) { console.log("associateKycApply", e && e.message); return { ok: false }; }
}

export async function money(env, associateId) {
  const r = await env.DB.prepare(`SELECT
      COALESCE(SUM(CASE WHEN status = 'Approved' THEN fee_pence END), 0) AS due,
      COALESCE(SUM(CASE WHEN status = 'Paid' THEN fee_pence END), 0) AS paid,
      COALESCE(SUM(CASE WHEN status IN ('Accepted','In progress','Query','Submitted for review','Changes requested') THEN fee_pence END), 0) AS in_work
    FROM associate_jobs WHERE associate_id = ?`).bind(associateId).first();
  return r;
}
export { gbp };
