// Partner portal (white-label / B2B partners such as other accounting networks).
// A partner registers its company, uploads its own verification documents, signs the partnership
// agreement online, and - once NextGen activates it - submits applicants (cases) against a PREPAID balance.
//   partners        one row per partner firm
//   partner_users   emails that may log in for that partner (email-code login, role "partner")
//   partner_cases   one row per applicant / registration, with a reference such as P-0001
//   partner_ledger  every top-up (+), charge (-) and refund (+); the balance is the sum
//   partner_events  status history of each case
//   partner_docs    the partner's own verification documents (company certificate, director ID)
import { nowIso, sendEmail, gbp, hmac, randomToken, cleanText } from "./portal.js";
import { ensureQuoteTables, nextQuoteNumber, quoteEvent } from "./autoflow.js";

// What a partner can order. fee = NextGen's fee per case, gov = government fee passed on at cost.
export const PARTNER_SERVICES = {
  sole_trader: { label: "Sole Trader (Self Assessment) registration", fee: 3500, gov: 0, portalService: "HMRC registrations" },
  ltd: { label: "Limited Company formation", fee: 5000, gov: 10000, portalService: "Company formation" },
  ct: { label: "Corporation Tax registration", fee: 3500, gov: 0, portalService: "HMRC registrations" },
  vat: { label: "VAT registration", fee: 9000, gov: 0, portalService: "VAT registration" },
  paye: { label: "PAYE employer registration", fee: 6500, gov: 0, portalService: "HMRC registrations" },
};
export const CASE_STATUSES = ["Waiting for payment", "Submitted", "ID check sent", "ID verified", "Registration submitted", "Completed", "On hold", "Cancelled"];
export const PARTNER_STATUSES = ["invited", "registering", "review", "active", "suspended"];
export const REFUND_DAYS = 14;

export const DEFAULT_PARTNER_AGREEMENT = `WHITE-LABEL PARTNERSHIP AGREEMENT

Between NextGen Chartered Accountant ("NextGen") and {{partner_name}}{{company_no}} of {{address}} ("the Partner").

1. Purpose
The Partner introduces applicants who need UK registration services. NextGen carries out those services as a regulated UK accountancy practice. The services and prices are listed in the Schedule below.

2. NextGen's responsibilities
(a) Carry out identity verification, anti-money-laundering (AML) and know-your-customer checks on every applicant before any registration is made.
(b) Obtain each applicant's authorisation before acting for them with HMRC or Companies House.
(c) Submit each registration within the turnaround times in the Schedule, counted from the moment the applicant has completed their ID check and authorisation.
(d) Keep the Partner informed of the status of every case through the partner portal.
NextGen may refuse or stop any case where its checks are not satisfied, and is not required to give the reason where the law prevents it.

3. The Partner's responsibilities
(a) Give NextGen accurate applicant details and only submit applicants who have agreed to their details being shared with NextGen.
(b) Not make any statement to applicants about NextGen's services, prices or regulatory status that NextGen has not approved.
(c) Tell applicants that the ID check and the HMRC / Companies House authorisation are carried out by NextGen, a UK regulated firm working in partnership with the Partner.
(d) Provide its own company and director details so NextGen can complete its checks on the Partner.

4. Prepaid balance and payment
The Partner pays in advance by topping up a balance of any amount. The fee for a case (and any government fee) is deducted when the case is submitted. A case starts only when the balance covers it. NextGen issues a monthly statement. If an applicant does not complete their ID check within ${REFUND_DAYS} days, the fee for that case is returned to the balance. Once NextGen has started the registration, the fee is not refundable. Any unused balance is returned to the Partner within 14 days of this agreement ending.

5. Confidentiality
Each party keeps the other's business information, prices and client lists confidential and uses them only for this agreement. This continues for 3 years after the agreement ends.

6. Non-solicitation
For as long as this agreement runs and for 12 months afterwards, NextGen will not approach applicants introduced by the Partner to sell them other services, unless the applicant contacts NextGen first or the Partner agrees in writing. Legal and regulatory communications that NextGen must send to an applicant are not solicitation.

7. Data protection
Each party is an independent controller of the personal data it holds and complies with UK GDPR. NextGen keeps identity and AML records for the period the law requires (currently 5 years) and may not delete them earlier.

8. Compliance
NextGen is supervised for anti-money-laundering purposes and must follow the Money Laundering Regulations and its professional body's rules. Nothing in this agreement requires NextGen to act against them.

9. Liability
NextGen is responsible for the registration work it carries out. It is not responsible for delays or decisions by HMRC or Companies House, or for information supplied incorrectly by the Partner or the applicant. Neither party is liable for indirect or consequential loss. Nothing limits liability that cannot be limited by law.

10. Term and ending
This agreement starts when both parties have accepted it and continues until either party ends it with 30 days' written notice. Either party may end it immediately if the other seriously breaches it. Cases already started are completed.

11. Pricing review
Prices are reviewed together after 50 completed registrations. Price changes apply only to cases submitted after the change is agreed in writing.

12. Law
This agreement is governed by the law of England and Wales.

SCHEDULE - services, prices and turnaround
{{schedule}}
Turnaround: Sole Trader registration submitted to HMRC within 2 working days; Limited Company formation submitted to Companies House within 1 to 2 working days; other registrations within 3 working days. Processing times at HMRC and Companies House are outside NextGen's control.
NextGen is not VAT registered, so no VAT is added.`;

let ready = false;
export async function ensurePartnerSchema(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partners (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'invited',
      legal_name TEXT, company_no TEXT, country TEXT, address TEXT, website TEXT, director_name TEXT, phone TEXT, details_at TEXT,
      prices TEXT, agreement_text TEXT, signed_at TEXT, signed_name TEXT, signed_title TEXT, signed_ip TEXT,
      activated_at TEXT, activated_by TEXT, notes TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partner_users (email TEXT PRIMARY KEY, partner_id INTEGER NOT NULL, name TEXT, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partner_cases (id INTEGER PRIMARY KEY AUTOINCREMENT, partner_id INTEGER NOT NULL, service TEXT NOT NULL,
      applicant_name TEXT NOT NULL, applicant_email TEXT NOT NULL, applicant_phone TEXT, note TEXT, status TEXT NOT NULL,
      fee_pence INTEGER NOT NULL, gov_pence INTEGER NOT NULL DEFAULT 0, charged INTEGER NOT NULL DEFAULT 0, refunded INTEGER NOT NULL DEFAULT 0,
      quote_id INTEGER, status_note TEXT, result TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, started_at TEXT, completed_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partner_ledger (id INTEGER PRIMARY KEY AUTOINCREMENT, partner_id INTEGER NOT NULL, at TEXT NOT NULL, kind TEXT NOT NULL,
      amount_pence INTEGER NOT NULL, case_id INTEGER, note TEXT, by TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partner_events (id INTEGER PRIMARY KEY AUTOINCREMENT, case_id INTEGER NOT NULL, at TEXT NOT NULL, status TEXT NOT NULL, note TEXT, by TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partner_docs (id INTEGER PRIMARY KEY AUTOINCREMENT, partner_id INTEGER NOT NULL, kind TEXT NOT NULL, filename TEXT NOT NULL,
      content_type TEXT, size INTEGER, storage_key TEXT NOT NULL, uploaded_by TEXT NOT NULL, uploaded_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_pcases_partner ON partner_cases(partner_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_pledger_partner ON partner_ledger(partner_id)`),
  ]);
  ready = true;
}

export const caseRef = id => "P-" + String(id).padStart(4, "0");
export function pricesOf(p) {
  let o = {};
  try { o = JSON.parse(p.prices || "{}"); } catch (e) {}
  const out = {};
  for (const [k, s] of Object.entries(PARTNER_SERVICES)) {
    const x = o[k] || {};
    out[k] = { label: s.label, fee: Number.isInteger(x.fee) ? x.fee : s.fee, gov: Number.isInteger(x.gov) ? x.gov : s.gov, on: x.on !== false };
  }
  return out;
}
export function scheduleText(p) {
  return Object.values(pricesOf(p)).filter(s => s.on).map(s => `- ${s.label}: ${gbp(s.fee)}${s.gov ? ` plus the government fee (currently ${gbp(s.gov)}) at cost` : ""}`).join("\n");
}
export function agreementFor(p) {
  return DEFAULT_PARTNER_AGREEMENT
    .replace("{{partner_name}}", p.legal_name || p.name)
    .replace("{{company_no}}", p.company_no ? ` (registration number ${p.company_no}${p.country ? ", " + p.country : ""})` : "")
    .replace("{{address}}", p.address || "the address given in the partner portal")
    .replace("{{schedule}}", scheduleText(p));
}
export async function balanceOf(env, partnerId) {
  const r = await env.DB.prepare("SELECT COALESCE(SUM(amount_pence), 0) AS b FROM partner_ledger WHERE partner_id = ?").bind(partnerId).first();
  return r.b || 0;
}
export async function partnerOfEmail(env, email) {
  await ensurePartnerSchema(env);
  const u = await env.DB.prepare("SELECT partner_id FROM partner_users WHERE email = ?").bind(email).first();
  if (!u) return null;
  return env.DB.prepare("SELECT * FROM partners WHERE id = ?").bind(u.partner_id).first();
}
export async function partnerEmails(env, partnerId) {
  const r = await env.DB.prepare("SELECT email FROM partner_users WHERE partner_id = ?").bind(partnerId).all();
  return r.results.map(x => x.email);
}
export async function tellPartner(env, partnerId, subject, text) {
  for (const to of await partnerEmails(env, partnerId)) await sendEmail(env, to, subject, text);
}
export async function caseEvent(env, caseId, status, note, by) {
  await env.DB.prepare("INSERT INTO partner_events (case_id, at, status, note, by) VALUES (?, ?, ?, ?, ?)").bind(caseId, nowIso(), status, cleanText(note, 500) || null, by).run();
}

// Sends the applicant their secure onboarding link (ID check + authorisation). This is the normal portal
// invite, worded so the applicant knows NextGen is the regulated firm working with the partner.
async function inviteApplicant(env, p, c, actor) {
  await ensureQuoteTables(env);
  const svc = PARTNER_SERVICES[c.service];
  const now = nowIso();
  const old = await env.DB.prepare("SELECT id FROM quotes WHERE email = ? AND status IN ('sent','viewed','accepted')").bind(c.applicant_email).all();
  const token = randomToken(32);
  const number = await nextQuoteNumber(env, "NGCA-INVITE");
  const client = await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(c.applicant_email).first();
  const scope = `${svc.label}, arranged through ${p.name}. NextGen Chartered Accountant is the UK regulated firm that checks your ID and submits the registration.`;
  const r = await env.DB.prepare(`INSERT INTO quotes (number, token_hash, email, name, company, phone, service, period, scope, checklist, fee_pence, status, valid_until, created_by, created_at, client_id, prepaid, kind, due_date, due_label) VALUES (?,?,?,?,?,?,?,?,?,?,0,'sent',?,?,?,?,0,'invite',NULL,NULL)`)
    .bind(number, await hmac(env, "q:" + token), c.applicant_email, c.applicant_name, null, c.applicant_phone || null, svc.portalService, caseRef(c.id), scope, "[]",
      new Date(Date.now() + 30 * 864e5).toISOString(), actor, now, client ? client.id : null).run();
  const qid = r.meta.last_row_id;
  for (const o of old.results) { await env.DB.prepare("UPDATE quotes SET status = 'replaced', closed_at = ? WHERE id = ?").bind(now, o.id).run(); await quoteEvent(env, o.id, "replaced", `by ${number}`); }
  await quoteEvent(env, qid, "created", `partner case ${caseRef(c.id)} (${p.name})`);
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  await sendEmail(env, c.applicant_email, `Your ${svc.label.toLowerCase()} - please confirm your identity`,
    `Dear ${c.applicant_name},\n\n${p.name} has asked us to carry out your ${svc.label}.\n\nNextGen Chartered Accountant is the UK regulated accountancy firm that does this work in partnership with ${p.name}. UK law requires us to check who you are before we register anything in your name.\n\nTo get started, open this secure link:\n${site}/portal?quote=${token}\n\nIt takes a few minutes on your phone: a quick photo of your ID and a selfie. Your secure portal then opens, where we ask for the details we need for the registration and keep you updated.\n\nThis link works for 30 days. Your reference is ${caseRef(c.id)}.\n\nKind regards,\nNextGen Chartered Accountant\nworking in partnership with ${p.name}`);
  await quoteEvent(env, qid, "emailed", c.applicant_email);
  return qid;
}

// Charge a case against the prepaid balance and start it. Returns true if it started.
export async function startCase(env, p, c, actor) {
  if (c.charged) return true;
  const total = c.fee_pence + c.gov_pence;
  if ((await balanceOf(env, p.id)) < total) return false;
  const now = nowIso();
  // the charge is tied to the case; a case can only ever be charged once
  const u = await env.DB.prepare("UPDATE partner_cases SET charged = 1, status = 'Submitted', started_at = ?, updated_at = ? WHERE id = ? AND charged = 0").bind(now, now, c.id).run();
  if (!u.meta.changes) return true;
  await env.DB.prepare("INSERT INTO partner_ledger (partner_id, at, kind, amount_pence, case_id, note, by) VALUES (?, ?, 'charge', ?, ?, ?, ?)")
    .bind(p.id, now, -total, c.id, `${caseRef(c.id)} ${PARTNER_SERVICES[c.service].label}${c.gov_pence ? " incl. government fee " + gbp(c.gov_pence) : ""}`, actor).run();
  await caseEvent(env, c.id, "Submitted", "Fee taken from the prepaid balance", actor);
  try {
    const qid = await inviteApplicant(env, p, c, actor);
    await env.DB.prepare("UPDATE partner_cases SET quote_id = ?, status = 'ID check sent', updated_at = ? WHERE id = ?").bind(qid, nowIso(), c.id).run();
    await caseEvent(env, c.id, "ID check sent", "Onboarding link emailed to the applicant", "system");
  } catch (e) { console.log("applicant invite failed", e && e.message); }
  return true;
}

// After a top-up: start the cases that were waiting for payment, oldest first, while the balance lasts.
export async function startWaiting(env, p, actor) {
  const r = await env.DB.prepare("SELECT * FROM partner_cases WHERE partner_id = ? AND status = 'Waiting for payment' AND charged = 0 ORDER BY id").bind(p.id).all();
  let n = 0;
  for (const c of r.results) { if (!(await startCase(env, p, c, actor))) break; n++; }
  return n;
}

// Applicants who finished the ID check: move their case on by itself ("ID check sent" -> "ID verified").
export async function syncCases(env, partnerId) {
  try {
    const r = await env.DB.prepare(`SELECT pc.id, pc.partner_id FROM partner_cases pc JOIN quotes q ON q.id = pc.quote_id
      WHERE pc.status = 'ID check sent' AND q.status = 'invoiced'${partnerId ? " AND pc.partner_id = ?" : ""}`).bind(...(partnerId ? [partnerId] : [])).all();
    for (const c of r.results) {
      await env.DB.prepare("UPDATE partner_cases SET status = 'ID verified', updated_at = ? WHERE id = ? AND status = 'ID check sent'").bind(nowIso(), c.id).run();
      await caseEvent(env, c.id, "ID verified", "The applicant passed the ID check", "system");
      await tellPartner(env, c.partner_id, `${caseRef(c.id)}: ID verified`, `The applicant for case ${caseRef(c.id)} has passed the ID check. We will now submit the registration.\n\nSee all your cases: ${(env.SITE_URL || "https://nextgenca.co.uk")}/partner\n\nNextGen Chartered Accountant`);
    }
  } catch (e) { console.log("syncCases", e && e.message); }
}

export function publicCase(c) {
  return { id: c.id, ref: caseRef(c.id), service: c.service, service_label: (PARTNER_SERVICES[c.service] || {}).label || c.service, applicant_name: c.applicant_name, applicant_email: c.applicant_email,
    applicant_phone: c.applicant_phone, note: c.note, status: c.status, status_note: c.status_note, result: c.result, fee_pence: c.fee_pence, gov_pence: c.gov_pence,
    charged: !!c.charged, refunded: !!c.refunded, created_at: c.created_at, updated_at: c.updated_at, completed_at: c.completed_at };
}
