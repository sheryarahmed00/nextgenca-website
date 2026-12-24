// Shared helpers for the NextGen client portal (Cloudflare Pages Functions).
// Bindings needed (Cloudflare Pages > Settings > Bindings):
//   DB   = D1 database      DOCS = R2 bucket
// Secrets / variables:
//   OTP_PEPPER      long random string (secret)
//   RESEND_API_KEY  API key for sending login codes (secret)
//   ADMIN_EMAILS    comma separated, e.g. "sheryar@nextgenca.co.uk"
//   MAIL_FROM       e.g. "NextGen Client Portal <portal@nextgenca.co.uk>"
//   NOTIFY_EMAIL    where new orders and uploads are announced
//   DEV_MODE        "1" only on a local machine: prints login codes to the log instead of emailing

export const SESSION_COOKIE = "__Host-ng_portal";
export const SESSION_IDLE_MS = 5 * 60 * 1000;             // 5 minutes without activity
export const SESSION_SETUP_IDLE_MS = 30 * 60 * 1000;      // a new client who has not chosen a password yet
export const SESSION_MAX_MS = 12 * 60 * 60 * 1000;        // 12 hours absolute
// "Keep this computer signed in" (Settings, only for the people in keepSignedInEmails): that one session stays alive
// as long as it is used at least once in 30 days. It ends with Log out, switching the option off, or a login reset.
export const SESSION_KEEP_IDLE_MS = 30 * 24 * 60 * 60 * 1000;
export const keepSignedInEmails = env => String(env.KEEP_SIGNED_IN_EMAILS || "sheryar@nextgenca.co.uk").toLowerCase().split(",").map(x => x.trim()).filter(Boolean);
export const OTP_TTL_MS = 10 * 60 * 1000;                 // codes live 10 minutes
export const OTP_MAX_ATTEMPTS = 5;
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;         // 20 MB

export const SERVICES = [
  "Limited company accounts and corporation tax", "Annual accounts for Companies House", "Corporation tax return (CT600)", "Dormant company accounts",
  "Sole trader and partnership accounts", "Self Assessment tax return", "Landlord tax return",
  "Capital gains tax and 60-day property return", "UK tax for non-residents", "Bookkeeping",
  "Catch-up bookkeeping", "VAT registration", "VAT returns", "Making Tax Digital", "Payroll",
  "Director-only payroll", "Payslips, P45, P60 and P11D", "Auto-enrolment pensions", "CIS returns",
  "Company formation", "Companies House filing and confirmation statement", "Director and shareholder changes",
  "Closing a company", "HMRC registrations", "HMRC letters, enquiries and penalties",
  "Accountant's letter / income certificate", "Management accounts", "Cash flow forecast and budget",
  "Business plan", "Business tax planning", "Salary and dividends planning", "Sole trader to limited company switch",
  "Accounting software setup", "Part-time Finance Director", "Pricing and margin review",
  "Outsourcing for accountancy firms", "Other",
];
export const SERVICE_STATUSES = ["Not started", "Waiting for client", "Under review", "In progress", "Submitted", "Completed"];
export const ORDER_STATUSES = ["New", "Accepted", "In progress", "Completed", "Cancelled"];

const ALLOWED_EXT = {
  pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png",
  csv: "text/csv", txt: "text/plain",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel", doc: "application/msword",
  heic: "image/heic", heif: "image/heif", webp: "image/webp",
};
export const STAGES = ["kyc", "review", "agreement", "payment", "active", "rejected"];
export const DEFAULT_LETTER = `ENGAGEMENT LETTER

Date: {date}
Client: {name}{company_line}

Thank you for choosing NextGen Chartered Accountant (a trading name of S. Ahmed ACA), an ICAEW member firm. This letter sets out the work we will do for you and the terms we work on.

1. The service
{service}{period_line}
{scope}

2. Our fee
{fee} (fixed fee). NextGen is not VAT registered, so no VAT is added. The fee is payable before work starts. Work outside the scope above will be agreed with you in writing first.

3. Your responsibilities
You will give us complete and accurate records and information on time, and tell us about any changes that affect the work. You remain responsible for the accuracy of any return we file for you, and you will approve each return before we submit it.

4. Our responsibilities
We will carry out the work with reasonable skill and care, in line with the ICAEW Code of Ethics and UK law. We will tell you about filing deadlines we are aware of.

5. Anti-money laundering
UK law requires us to verify your identity before we act for you. We may need to report suspicions of money laundering to the National Crime Agency, and we are not allowed to tell you if we do.

6. Your data
We keep your information confidential and process it under UK GDPR, as set out in our privacy notice at https://nextgenca.co.uk/privacy. We keep records for at least 5 years after our work ends.

7. Complaints
If you are unhappy with our service, please tell us. Email info@nextgenca.co.uk with the subject "Complaint" or call +44 7591 246395. We will acknowledge your complaint within 5 working days and send you a written response, normally within 4 weeks. Our complaints procedure is at https://nextgenca.co.uk/complaints.

8. Ending the engagement
Either of us can end this engagement in writing. Fees for work already done remain payable.

By signing below you confirm that you have read and agree to these terms.`;
export const DEFAULT_CHECKLIST = {
  "Limited company accounts and corporation tax": ["Business bank statements for the year", "Sales and purchase invoices", "Previous year accounts (if any)", "Loans and director loan details"],
  "Annual accounts for Companies House": ["Business bank statements for the year", "Payment provider reports (e.g. Stripe)", "Business expense details", "Loans and director loan details"],
  "Corporation tax return (CT600)": ["Company accounts for the year (or bank statements)", "Company UTR", "Details of assets bought (for capital allowances)"],
  "Dormant company accounts": ["Confirmation the company did not trade", "Company authentication code"],
  "Sole trader and partnership accounts": ["Bank statements for the year", "Sales records", "Expense receipts", "Your UTR"],
  "Self Assessment tax return": ["Your UTR and National Insurance number", "P60 or payslips", "Bank interest statements", "Details of any other income", "Pension contributions"],
  "Landlord tax return": ["Your UTR", "Rent received statements", "Mortgage interest statement", "Letting agent statements", "Repair and running cost receipts"],
  "Capital gains tax and 60-day property return": ["Purchase completion statement", "Sale completion statement", "Costs of improvements", "Your UTR (if you have one)"],
  "UK tax for non-residents": ["Passport", "Country of residence and tax number", "Details of UK income", "Your UTR (if you have one)"],
  "Bookkeeping": ["Bank statements", "Sales invoices", "Purchase receipts"],
  "Catch-up bookkeeping": ["Bank statements for the whole period", "Sales invoices", "Purchase receipts"],
  "VAT registration": ["Company number and UTR (or your UTR if self-employed)", "Expected turnover for the next 12 months", "Date of your first VAT-able sale", "Business bank details", "Proof of business activity (contract, invoice or order)"],
  "VAT registration (non-UK business)": ["Home country VAT/tax number", "Company registration extract in English (or an English translation)", "Two documents showing the director's home address", "UK customer contract or purchase order", "Expected date of first UK sale", "Bank details for VAT refunds"],
  "VAT returns": ["Sales invoices for the quarter", "Purchase receipts for the quarter", "Bank statements for the quarter"],
  "Making Tax Digital": ["Access to your accounting software", "Your Government Gateway or VAT details"],
  "Payroll": ["Employee list with start dates", "P45s for new starters", "Hours or salary for each employee"],
  "Director-only payroll": ["Director's National Insurance number and date of birth", "Salary amount", "PAYE reference (if registered)"],
  "Payslips, P45, P60 and P11D": ["Employee details", "Pay for each period", "Benefits in kind (for P11D)"],
  "Auto-enrolment pensions": ["Employee list with ages and pay", "Pension provider details (if any)", "PAYE reference"],
  "CIS returns": ["Subcontractor names and UTRs", "Payments to each subcontractor", "Materials costs"],
  "Company formation": ["Proposed company name", "Director and shareholder details", "Registered office address", "What the company will do"],
  "Companies House filing and confirmation statement": ["Company authentication code", "Any changes to directors or shareholders"],
  "Director and shareholder changes": ["Details and date of the change", "Company authentication code"],
  "Closing a company": ["Final bank statements", "Confirmation all debts are paid", "Company authentication code"],
  "HMRC registrations": ["National Insurance number", "Phone number", "Date you started trading and what your business does", "Trading name and business address (if different from home)", "Existing UTR (if you have one)"],
  "HMRC letters, enquiries and penalties": ["Copy of the HMRC letter", "Any earlier letters or replies"],
  "Accountant's letter / income certificate": ["Latest tax return or SA302", "Who the letter is for (lender or landlord)", "Recent bank statements"],
  "Management accounts": ["Bank statements for the period", "Sales and purchase invoices", "Access to your accounting software"],
  "Cash flow forecast and budget": ["Last 12 months bank statements", "Expected sales and costs"],
  "Business plan": ["Business idea and goals", "Expected sales and costs", "Funding needed"],
  "Business tax planning": ["Latest accounts or tax return", "Expected income this year"],
  "Salary and dividends planning": ["Latest company accounts", "Director's other income"],
  "Sole trader to limited company switch": ["Latest sole trader accounts", "Your UTR and National Insurance number", "Proposed company name"],
  "Accounting software setup": ["Bank accounts to connect", "Opening balances"],
};

// Looks like a business set up outside the UK: a foreign company suffix, or a country email domain other than .uk.
export function looksOverseas(client = {}) {
  const co = String(client.company || "");
  if (/[\s,](d\.?\s?o\.?\s?o|gmbh|s\.?a\.?r\.?l|s\.?a\.?s|b\.?v|n\.?v|s\.?p\.?a|s\.?r\.?l|sp\.? z o\.?\s?o|a\/s|aps|oy|ab|kft|s\.?r\.?o|pty(\s+ltd)?|llc|inc|fzco|fze|pvt(\s+ltd)?)\.?\s*$/i.test(co)) return true;
  const tld = (String(client.email || "").toLowerCase().split("@")[1] || "").split(".").pop();
  return !!tld && tld.length === 2 && tld !== "uk";
}
// The checklist for a piece of work, picked for this client (e.g. the non-UK VAT list for an overseas company).
export function smartChecklist(service, client = {}) {
  const svc = String(service || "");
  if (/^VAT registration/i.test(svc) && looksOverseas(client)) return DEFAULT_CHECKLIST["VAT registration (non-UK business)"].slice();
  return (DEFAULT_CHECKLIST[svc] || []).slice();
}
// Adds the items this client does not already have (same wording, open or done). Returns how many were added.
export async function addChecklist(env, clientId, labels, engagementId = null) {
  const have = new Set((await env.DB.prepare("SELECT label FROM checklist WHERE client_id = ?").bind(clientId).all()).results.map(x => x.label.trim().toLowerCase()));
  const add = [...new Set(labels.map(l => String(l).trim().slice(0, 150)).filter(Boolean))].filter(l => !have.has(l.toLowerCase()));
  if (!add.length) return 0;
  const now = nowIso();
  await env.DB.batch(add.map(label => env.DB.prepare("INSERT INTO checklist (client_id, engagement_id, label, created_at) VALUES (?, ?, ?, ?)").bind(clientId, engagementId, label, now)));
  return add.length;
}

import { signatureHtml, signatureText } from "./signature.js";
import { pushForEmail, pushForStaffEmail } from "./push.js";

// ---------- responses ----------
const BASE_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-robots-tag": "noindex, nofollow",
};
export function json(data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...BASE_HEADERS, ...extra } });
}
export const bad = (msg, status = 400) => json({ error: msg }, status);

// ---------- crypto ----------
const enc = new TextEncoder();
function hex(buf) { return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, "0")).join(""); }
export function randomToken(bytes = 32) {
  const a = new Uint8Array(bytes); crypto.getRandomValues(a); return hex(a);
}
export function randomCode() {
  // 6 digits, uniform (reject values that would bias the modulo)
  const a = new Uint32Array(1);
  do { crypto.getRandomValues(a); } while (a[0] >= 4294000000);
  return String(a[0] % 1000000).padStart(6, "0");
}
export async function hmac(env, value) {
  if (!env.OTP_PEPPER || env.OTP_PEPPER.length < 24) throw new Error("OTP_PEPPER secret missing or too short");
  const key = await crypto.subtle.importKey("raw", enc.encode(env.OTP_PEPPER), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", key, enc.encode(value)));
}
export function safeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i); return r === 0;
}

// ---------- input ----------
export function cleanEmail(v) {
  const e = String(v || "").trim().toLowerCase();
  return e.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}$/.test(e) ? e : null;
}
export function cleanText(v, max = 2000) {
  return String(v ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "").trim().slice(0, max);
}
export function cleanDate(v) {
  const s = String(v || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}
export function clientIp(request) { return request.headers.get("cf-connecting-ip") || "0.0.0.0"; }
export function isAdminEmail(env, email) {
  return String(env.ADMIN_EMAILS || "").toLowerCase().split(",").map(s => s.trim()).filter(Boolean).includes(email);
}

// Blocks cross-site requests: every state-changing call must come from our own pages.
export function sameOrigin(request) {
  if (request.method === "GET" || request.method === "HEAD") return true;
  const url = new URL(request.url);
  const origin = request.headers.get("origin");
  if (!origin || origin !== url.origin) return false;
  return request.headers.get("x-portal") === "1";
}

// ---------- schema ----------
let schemaReady = false;
export async function ensureSchema(env) {
  if (schemaReady) return;
  if (!env.DB) throw new Error("D1 binding DB missing");
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS clients (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, name TEXT NOT NULL, company TEXT, phone TEXT, active INTEGER NOT NULL DEFAULT 1, stage TEXT NOT NULL DEFAULT 'active', wanted_service TEXT, signup_note TEXT, reject_reason TEXT, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS engagements (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, service TEXT NOT NULL, period TEXT, scope TEXT, fee_pence INTEGER NOT NULL, letter_text TEXT NOT NULL, letter_hash TEXT NOT NULL, status TEXT NOT NULL, signed_name TEXT, signed_at TEXT, signed_ip TEXT, signed_ua TEXT, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS invoices (id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL UNIQUE, client_id INTEGER NOT NULL, engagement_id INTEGER, description TEXT NOT NULL, amount_pence INTEGER NOT NULL, status TEXT NOT NULL, client_says_paid_at TEXT, paid_at TEXT, paid_method TEXT, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS checklist (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, engagement_id INTEGER, label TEXT NOT NULL, document_id INTEGER, done_at TEXT, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS services (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, service TEXT NOT NULL, period TEXT, notes TEXT, status TEXT NOT NULL, start_date TEXT, completed_date TEXT, fee TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS documents (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, service_id INTEGER, title TEXT NOT NULL, category TEXT NOT NULL DEFAULT 'general', filename TEXT NOT NULL, r2_key TEXT NOT NULL UNIQUE, size INTEGER NOT NULL, content_type TEXT NOT NULL, uploaded_by TEXT NOT NULL, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS orders (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, service TEXT NOT NULL, details TEXT, status TEXT NOT NULL, firm_note TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS otps (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, code_hash TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS sessions (token_hash TEXT PRIMARY KEY, email TEXT NOT NULL, role TEXT NOT NULL, client_id INTEGER, created_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, ip TEXT, ua TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS rate (k TEXT PRIMARY KEY, n INTEGER NOT NULL, window_start INTEGER NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT, ip TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_services_client ON services(client_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_documents_client ON documents(client_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_orders_client ON orders(client_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_otps_email ON otps(email)`),
  ]);
  // checklist items the client can answer in writing (NI number, phone, dates …) instead of uploading a file
  try { await env.DB.prepare("ALTER TABLE checklist ADD COLUMN answer TEXT").run(); } catch (e) { /* already there */ }
  // checklist items added to one job (paid order) that has no engagement letter
  try { await env.DB.prepare("ALTER TABLE checklist ADD COLUMN invoice_id INTEGER").run(); } catch (e) { /* already there */ }
  try { await env.DB.prepare("ALTER TABLE sessions ADD COLUMN keep INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* already there */ }
  // fingerprint of each uploaded file, so a client cannot send the same file twice
  try { await env.DB.prepare("ALTER TABLE documents ADD COLUMN sha256 TEXT").run(); } catch (e) { /* already there */ }
  schemaReady = true;
}

// ---------- rate limiting (fixed window, stored in D1) ----------
export async function rateLimit(env, key, limit, windowMs) {
  const now = Date.now();
  const row = await env.DB.prepare("SELECT n, window_start FROM rate WHERE k = ?").bind(key).first();
  if (!row || now - row.window_start > windowMs) {
    await env.DB.prepare("INSERT INTO rate (k, n, window_start) VALUES (?, 1, ?) ON CONFLICT(k) DO UPDATE SET n = 1, window_start = excluded.window_start").bind(key, now).run();
    return true;
  }
  if (row.n >= limit) return false;
  await env.DB.prepare("UPDATE rate SET n = n + 1 WHERE k = ?").bind(key).run();
  return true;
}

// ---------- audit ----------
export async function audit(env, request, actor, action, detail = "") {
  try {
    await env.DB.prepare("INSERT INTO audit (at, actor, action, detail, ip) VALUES (?, ?, ?, ?, ?)")
      .bind(new Date().toISOString(), actor, action, cleanText(detail, 500), clientIp(request)).run();
  } catch (e) { /* never block the request on logging */ }
}

// ---------- sessions ----------
export function readCookie(request, name) {
  const c = request.headers.get("cookie") || "";
  for (const part of c.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return v.join("=");
  }
  return null;
}
export function sessionCookie(token, maxAgeSec) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`;
}
export async function createSession(env, request, email, role, clientId) {
  const token = randomToken(32);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO sessions (token_hash, email, role, client_id, created_at, last_seen, ip, ua) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(await hmac(env, "s:" + token), email, role, clientId ?? null, now, now, clientIp(request), cleanText(request.headers.get("user-agent"), 200)).run();
  return token;
}
export async function getSession(env, request) {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return null;
  const h = await hmac(env, "s:" + token);
  const s = await env.DB.prepare("SELECT * FROM sessions WHERE token_hash = ?").bind(h).first();
  if (!s) return null;
  const now = Date.now();
  const kept = s.keep === 1 && s.role === "admin" && keepSignedInEmails(env).includes(String(s.email).toLowerCase());
  let idle = SESSION_IDLE_MS;
  if (s.role === "client" && now - s.last_seen > SESSION_IDLE_MS && now - s.last_seen <= SESSION_SETUP_IDLE_MS) {
    try { if (!(await env.DB.prepare("SELECT 1 FROM client_auth WHERE client_id = ? AND enabled = 1").bind(s.client_id).first())) idle = SESSION_SETUP_IDLE_MS; } catch (e) {}
  }
  if (kept ? now - s.last_seen > SESSION_KEEP_IDLE_MS : (now - s.last_seen > idle || now - s.created_at > SESSION_MAX_MS)) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(h).run();
    return null;
  }
  // Re-check the account is still allowed (admin removed / client deactivated -> session dies)
  if (s.role === "admin" && !isAdminEmail(env, s.email)) return null;
  if (s.role === "client") {
    const c = await env.DB.prepare("SELECT active FROM clients WHERE id = ?").bind(s.client_id).first();
    if (!c || !c.active) return null;
  }
  if (now - s.last_seen > 30 * 1000) {
    await env.DB.prepare("UPDATE sessions SET last_seen = ? WHERE token_hash = ?").bind(now, h).run();
  }
  return { ...s, token_hash: h };
}
export async function destroySession(env, request) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token && /^[a-f0-9]{64}$/.test(token)) {
    await env.DB.prepare("DELETE FROM sessions WHERE token_hash = ?").bind(await hmac(env, "s:" + token)).run();
  }
}

// ---------- email ----------
// Emails of the partner firm(s) with an open case for this applicant (empty if none, or if partner tables do not exist yet).
export async function partnerCcFor(env, to) {
  try {
    const r = await env.DB.prepare(`SELECT DISTINCT LOWER(e) AS email FROM (
        SELECT pu.email AS e FROM partner_cases pc JOIN partner_users pu ON pu.partner_id = pc.partner_id
          WHERE LOWER(pc.applicant_email) = LOWER(?) AND pc.status NOT IN ('Completed', 'Cancelled')
        UNION SELECT p.email AS e FROM partner_cases pc JOIN partners p ON p.id = pc.partner_id
          WHERE LOWER(pc.applicant_email) = LOWER(?) AND pc.status NOT IN ('Completed', 'Cancelled'))`).bind(String(to), String(to)).all();
    return r.results.map(x => x.email).filter(Boolean);
  } catch (e) { return []; }
}
// A plain, readable HTML copy of a text email. Mail providers trust a proper text + HTML email from a named firm
// more than a bare text one; links keep their own nextgenca.co.uk address as the visible text (no hidden targets).
const escHtml = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
export function htmlFromText(text, opts = {}) {
  const linkify = line => escHtml(line).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, u => {
    const raw = u.replace(/&amp;/g, "&");
    let label = raw;
    try { const x = new URL(raw); label = x.host + (x.pathname === "/" ? "" : x.pathname); } catch (e) {}
    return `<a href="${escHtml(raw)}" style="color:#14213d">${escHtml(label)}</a>`;
  });
  const blocks = String(text || "").replace(/\r/g, "").split(/\n{2,}/).map(b => {
    const lines = b.split("\n");
    if (lines.every(l => /^\s*[-•]\s+/.test(l))) return "<ul style=\"margin:0 0 14px;padding-left:20px\">" + lines.map(l => "<li>" + linkify(l.replace(/^\s*[-•]\s+/, "")) + "</li>").join("") + "</ul>";
    return "<p style=\"margin:0 0 14px\">" + lines.map(linkify).join("<br>") + "</p>";
  }).join("");
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f5f6f8"><div style="max-width:600px;margin:0 auto;padding:24px 20px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2933;background:#ffffff">${blocks}${opts.noSignature ? "" : '<hr style="border:0;border-top:1px solid #e4e7eb;margin:22px 0 14px">' + signatureHtml()}</div></body></html>`;
}
// The sender shown to clients is the firm's name, at the address set in MAIL_FROM (default portal@nextgenca.co.uk).
function senderOf(env) {
  const m = String(env.MAIL_FROM || "").match(/<([^>]+)>/) || String(env.MAIL_FROM || "").match(/([^\s<>]+@[^\s<>]+)/);
  return `NextGen Chartered Accountant <${m ? m[1] : "portal@nextgenca.co.uk"}>`;
}

// Client emails are copied to NOTIFY_EMAIL (Sheryar) so staff see what clients receive.
// Emails that carry a login or reset code are never copied (opts.noCc), so nobody else can use the code.
export async function sendEmail(env, to, subject, text, opts = {}) {
  const staff = String(env.NOTIFY_EMAIL || "").trim().toLowerCase();
  const toStaff = !!opts.toStaff || isAdminEmail(env, String(to).toLowerCase()) || String(to).toLowerCase() === staff;
  let cc = !opts.noCc && staff && !toStaff ? [staff] : undefined;
  // Clients sent to us by a partner firm: the firm's owner/logins are copied on every email while the case is open.
  if (!opts.noCc && !toStaff) {
    const firm = await partnerCcFor(env, to);
    if (firm.length) cc = [...new Set([...(cc || []), ...firm])].filter(e => e !== String(to).toLowerCase());
  }
  // Clients who turned on notifications also get the news on their phone (never for login or reset codes).
  if (!opts.noCc && !toStaff && !opts.noPush) await pushForEmail(env, to, subject, text);
  // ... and staff get every staff email on their phones too (never codes: those are sent with noCc)
  if (!opts.noCc && toStaff && !opts.noPush && String(to).toLowerCase() === staff) await pushForStaffEmail(env, subject, text);
  if (env.DEV_MODE === "1") { console.log(`[DEV EMAIL] to=${to}${cc ? " cc=" + cc.join(",") : ""} subject=${subject}\n${text}`); return true; }
  if (!env.RESEND_API_KEY) throw new Error("RESEND_API_KEY missing");
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { authorization: `Bearer ${String(env.RESEND_API_KEY).trim()}`, "content-type": "application/json" },
    // replies from clients go to a real mailbox that we read (and that the enquiries sync picks up)
    // client emails end with the firm's signature (text and HTML); emails to staff stay plain
    body: JSON.stringify(Object.assign({ from: senderOf(env), to: [to], cc, subject,
      text: toStaff || opts.html ? text : text.replace(/\s+$/, "") + "\n\n--\n" + signatureText(),
      html: opts.html || htmlFromText(text, { noSignature: toStaff }) },
      opts.replyTo ? { reply_to: [String(opts.replyTo).trim()] } : toStaff ? {} : { reply_to: [String(env.REPLY_TO || "info@nextgenca.co.uk").trim()] })),
  });
  if (!r.ok) console.log("email failed", r.status, await r.text());
  return r.ok;
}

// ---------- files ----------
export function checkUpload(file, opts = {}) {
  if (!file || typeof file === "string") return { error: "No file chosen." };
  if (file.size <= 0) return { error: "The file is empty." };
  if (file.size > MAX_UPLOAD_BYTES) return { error: "Files must be 20 MB or smaller." };
  const name = cleanText(file.name, 150).replace(/[\\/:*?"<>|]+/g, "_") || "document";
  const ext = (name.split(".").pop() || "").toLowerCase();
  // a ZIP only where the caller allows it (client uploads), and only with documents inside (see sniffOk)
  if (ext === "zip" && opts.allowZip) return { name, ext, type: "application/zip" };
  if (!ALLOWED_EXT[ext]) return { error: "Allowed files: photos (JPG, PNG, HEIC), PDF, Excel, Word, CSV, TXT" + (opts.allowZip ? ", or a ZIP of these." : ".") };
  return { name, ext, type: ALLOWED_EXT[ext] };
}
// Confirms the file really is what its extension claims (stops renamed executables / HTML)
// A ZIP is accepted only if every file in it is a kind we accept anyway (no programs, scripts or web pages, no ZIPs in ZIPs)
function zipHoldsOnlyDocs(buf) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) return false;
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true), files = 0;
  if (!count || count > 2000) return false;
  const dec = new TextDecoder();
  for (let k = 0; k < count; k++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) return false;
    const n = dv.getUint16(p + 28, true), x = dv.getUint16(p + 30, true), c = dv.getUint16(p + 32, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + n));
    p += 46 + n + x + c;
    if (name.endsWith("/") || /(^|\/)(__MACOSX\/|\.DS_Store$)/.test(name)) continue;
    const ext = (name.split(".").pop() || "").toLowerCase();
    if (!ALLOWED_EXT[ext]) return false;
    files++;
  }
  return files > 0;
}
export async function sniffOk(file, ext) {
  const b = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const starts = (...sig) => sig.every((v, i) => b[i] === v);
  switch (ext) {
    case "pdf": return starts(0x25, 0x50, 0x44, 0x46);
    case "png": return starts(0x89, 0x50, 0x4e, 0x47);
    case "jpg": case "jpeg": return starts(0xff, 0xd8, 0xff);
    case "xlsx": case "docx": return starts(0x50, 0x4b, 0x03, 0x04);
    case "zip": return starts(0x50, 0x4b, 0x03, 0x04) && zipHoldsOnlyDocs(new Uint8Array(await file.arrayBuffer()));
    case "xls": case "doc": return starts(0xd0, 0xcf, 0x11, 0xe0);
    case "webp": return starts(0x52, 0x49, 0x46, 0x46);
    case "heic": case "heif": { // ISO media: bytes 4-7 = "ftyp"
      const h = new Uint8Array(await file.slice(0, 12).arrayBuffer());
      return h[4] === 0x66 && h[5] === 0x74 && h[6] === 0x79 && h[7] === 0x70;
    }
    case "csv": case "txt": {
      const head = new TextDecoder().decode(await file.slice(0, 512).arrayBuffer()).toLowerCase();
      return !head.includes("\u0000") && !/<\s*(script|html|svg|iframe)/.test(head);
    }
  }
  return false;
}
// File storage: R2 bucket (DOCS) if bound, otherwise Workers KV (DOCS_KV, no card needed, 25 MB per file)
export function files(env) {
  if (env.DOCS) return {
    put: (k, f, ct) => env.DOCS.put(k, f.stream(), { httpMetadata: { contentType: ct } }),
    get: async k => { const o = await env.DOCS.get(k); return o ? o.body : null; },
    del: k => env.DOCS.delete(k),
  };
  if (env.DOCS_KV) return {
    put: async (k, f) => env.DOCS_KV.put(k, await f.arrayBuffer()),
    get: k => env.DOCS_KV.get(k, { type: "stream" }),
    del: k => env.DOCS_KV.delete(k),
  };
  throw new Error("No file storage binding (DOCS or DOCS_KV)");
}
export function downloadResponse(body, filename, contentType) {
  const safe = filename.replace(/[^\w.\- ()]+/g, "_");
  return new Response(body, {
    headers: {
      "content-type": contentType || "application/octet-stream",
      "content-disposition": `attachment; filename="${safe}"`,
      "cache-control": "no-store, private",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; sandbox",
      "referrer-policy": "no-referrer",
    },
  });
}
export const nowIso = () => new Date().toISOString();

// ---------- money / settings / letters ----------
export const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export function parsePence(v) {
  const n = Number(String(v ?? "").replace(/[£,\s]/g, ""));
  return Number.isFinite(n) && n > 0 && n < 1000000 ? Math.round(n * 100) : null;
}
// Clients pay online (card, Apple Pay, Google Pay). Bank transfer is shown to them only when it is ticked in Settings,
// or when no online payment is set up at all, so an unpaid invoice can always be paid somehow.
export function bankOn(env, st) {
  return !!st.account_number && (st.bank_transfer_on === "1" || !(env.STRIPE_SECRET_KEY || st.pay_link));
}
export async function getSettings(env) {
  const r = await env.DB.prepare("SELECT k, v FROM settings").all();
  const o = { bank_name: "", account_name: "", sort_code: "", account_number: "", pay_link: "", dd_link: "", letter_template: DEFAULT_LETTER };
  for (const row of r.results) o[row.k] = row.v;
  return o;
}
export function renderLetter(tpl, f) {
  const map = {
    date: f.date, name: f.name, company_line: f.company ? "\nCompany: " + f.company : "",
    service: f.service, period_line: f.period ? " (" + f.period + ")" : "",
    scope: f.scope || "", fee: f.fee,
  };
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in map ? map[k] : m));
}
export async function sha256(text) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(text)));
}
// Next number in a series such as NGCA-INV-2026-0001. A number is never given out twice, even after its record is deleted:
// the highest number ever issued is kept in settings (seq:<prefix>-<year>) as well as read from the table.
export async function nextNumber(env, table, prefix) {
  const year = new Date().getUTCFullYear(), base = `${prefix}-${year}-`, key = "seq:" + base;
  const r = await env.DB.prepare(`SELECT MAX(CAST(substr(number, ?) AS INTEGER)) AS n FROM ${table} WHERE number LIKE ?`).bind(base.length + 1, base + "%").first();
  const kept = await env.DB.prepare("SELECT v FROM settings WHERE k = ?").bind(key).first();
  const n = Math.max(r.n || 0, Number(kept && kept.v) || 0) + 1;
  await env.DB.prepare("INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(key, String(n)).run();
  return base + String(n).padStart(4, "0");
}
export async function nextInvoiceNumber(env) { return nextNumber(env, "invoices", "NGCA-INV"); }
export async function storeUpload(env, request, { clientId, file, chk, title, category, serviceId, by }) {
  const key = `clients/${clientId}/${randomToken(16)}.${chk.ext}`;
  await files(env).put(key, file, chk.type);
  const r = await env.DB.prepare("INSERT INTO documents (client_id, service_id, title, category, filename, r2_key, size, content_type, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(clientId, serviceId || null, title, category || "general", chk.name, key, file.size, chk.type, by, nowIso()).run();
  return r.meta.last_row_id;
}

// Documents NextGen sends to a client. 'final' can ask the client to approve; 'certificate' gets a reference number.
export const FIRM_DOC_TYPES = { draft: "Draft for the client to review", final: "Final documents", submitted: "Submission receipt", certificate: "Certificate or letter", general: "Other document" };
let docExtrasReady = false;
export async function ensureDocExtras(env) {
  // once per worker: these ALTERs were costing ~10 round trips on every client page open
  if (docExtrasReady) return;
  for (const col of ["ref TEXT", "needs_approval INTEGER NOT NULL DEFAULT 0", "approved_at TEXT", "approved_name TEXT", "valid_until TEXT", "note TEXT", "client_reply TEXT", "replied_at TEXT", "change_requested INTEGER NOT NULL DEFAULT 0", "approval_reminders INTEGER NOT NULL DEFAULT 0", "approval_reminded_at TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE documents ADD COLUMN " + col).run(); } catch (e) { /* already there */ }
  }
  docExtrasReady = true;
}
export async function nextCertRef(env) {
  const year = new Date().getUTCFullYear();
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM documents WHERE ref LIKE ?").bind(`NGCA-CERT-${year}-%`).first();
  return `NGCA-CERT-${year}-${String((r.n || 0) + 1).padStart(4, "0")}`;
}

// Client number: every client gets a permanent number in the order they first came to us (the first client is 1).
// It belongs to the client record, which is one per email, so a client who comes back with the same email keeps
// the same number. Numbers are never reused. New clients get theirs the next time a list is opened.
let clientNoReady = false;
export async function ensureClientNumbers(env) {
  try {
    if (!clientNoReady) {
      try { await env.DB.prepare("ALTER TABLE clients ADD COLUMN client_no INTEGER").run(); } catch (e) {}
      await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS i_clients_no ON clients(client_no)").run();
      clientNoReady = true;
    }
    // order: when we first heard from them (first quote or enquiry for that email, if earlier than the client record)
    let todo;
    try {
      todo = (await env.DB.prepare(`SELECT c.id, MIN(c.created_at,
          COALESCE((SELECT MIN(q.created_at) FROM quotes q WHERE lower(q.email) = lower(c.email)), c.created_at),
          COALESCE((SELECT MIN(COALESCE(e.form_at, e.created_at)) FROM enquiries e WHERE lower(e.email) = lower(c.email)), c.created_at)) AS first_seen
        FROM clients c WHERE c.client_no IS NULL ORDER BY first_seen, c.id`).all()).results;
    } catch (e) { todo = (await env.DB.prepare("SELECT id FROM clients WHERE client_no IS NULL ORDER BY created_at, id").all()).results; }
    for (const c of todo) {
      await env.DB.prepare("UPDATE clients SET client_no = (SELECT COALESCE(MAX(client_no), 0) + 1 FROM clients) WHERE id = ? AND client_no IS NULL").bind(c.id).run();
    }
  } catch (e) { console.log("client numbers", e && e.message); }
}

