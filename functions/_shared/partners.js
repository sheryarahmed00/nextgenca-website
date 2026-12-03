// Partner portal (white-label / B2B partners such as other accounting networks).
// A partner registers its company, uploads its own verification documents, signs the partnership
// agreement online, and - once NextGen activates it - submits applicants (cases) against a PREPAID balance.
//   partners        one row per partner firm
//   partner_users   emails that may log in for that partner (email-code login, role "partner")
//   partner_cases   one row per applicant / registration, with a reference such as P-0001
//   partner_ledger  every top-up (+), charge (-) and refund (+); the balance is the sum
//   partner_events  status history of each case
//   partner_docs    the partner's own verification documents (company certificate, director ID)
import { nowIso, sendEmail, gbp, hmac, randomToken, cleanText, cleanEmail, audit, DEFAULT_CHECKLIST, smartChecklist } from "./portal.js";
import { ensureQuoteTables, nextQuoteNumber, quoteEvent } from "./autoflow.js";

// What a partner can order. fee = NextGen's fee per case, gov = government fee passed on at cost.
// Two separate plans:
//   whitelabel   the partner sends us applicants; NextGen checks each applicant's ID and registers them (NextGen is visible to the applicant)
//   outsourcing  the partner firm deals with its own clients; NextGen checks the FIRM once, then does the tasks the firm sends (NextGen stays in the background)
export const PLANS = { whitelabel: "White-label registrations (we check each applicant's ID)", outsourcing: "Outsourcing (the firm deals with its clients; we do the work behind the scenes)" };
// How the partner pays:
//   prepaid  tops up a balance first; each job is taken from it when submitted
//   weekly / monthly  we invoice the work at the end of each week / month (up to a credit limit)
//   fixed    one fixed fee per month covers the agreed work
export const BILLING = { prepaid: "Prepaid balance (pay first)", weekly: "Weekly invoice (pay after)", monthly: "Monthly invoice (pay after)", fixed: "Fixed monthly fee" };
export const planOf = p => (PLANS[p.plan] ? p.plan : "whitelabel");
export const billingOf = p => (BILLING[p.billing] ? p.billing : "prepaid");
// when the fee of a job is put on the account
export const chargeAt = p => billingOf(p) === "fixed" ? "never" : (planOf(p) === "outsourcing" && billingOf(p) !== "prepaid") ? "completion" : "submit";

// What a partner can order. fee = NextGen's fee per job, gov = government fee passed on at cost.
export const PARTNER_SERVICES = {
  sole_trader: { plan: "whitelabel", label: "Sole Trader (Self Assessment) registration", fee: 3500, gov: 0, portalService: "HMRC registrations" },
  ltd: { plan: "whitelabel", label: "Limited Company formation", fee: 5000, gov: 10000, portalService: "Company formation" },
  ct: { plan: "whitelabel", label: "Corporation Tax registration", fee: 3500, gov: 0, portalService: "HMRC registrations" },
  vat: { plan: "whitelabel", label: "VAT registration", fee: 9000, gov: 0, portalService: "VAT registration" },
  paye: { plan: "whitelabel", label: "PAYE employer registration", fee: 6500, gov: 0, portalService: "HMRC registrations" },
  o_bookkeeping: { plan: "outsourcing", label: "Bookkeeping (one month)", fee: 6000, gov: 0 },
  o_vat_return: { plan: "outsourcing", label: "VAT return", fee: 5000, gov: 0 },
  o_accounts: { plan: "outsourcing", label: "Year-end accounts (limited company)", fee: 18000, gov: 0 },
  o_ct600: { plan: "outsourcing", label: "Corporation Tax return (CT600)", fee: 7000, gov: 0 },
  o_sa: { plan: "outsourcing", label: "Self Assessment tax return", fee: 6000, gov: 0 },
  o_sole_accounts: { plan: "outsourcing", label: "Sole trader accounts", fee: 9000, gov: 0 },
  o_payroll: { plan: "outsourcing", label: "Payroll run (per pay run)", fee: 1500, gov: 0 },
  o_mgmt: { plan: "outsourcing", label: "Management accounts", fee: 9000, gov: 0 },
  o_other: { plan: "outsourcing", label: "Other work (we confirm the fee)", fee: 0, gov: 0 },
};
export const CASE_STATUSES = ["Waiting for payment", "Submitted", "ID check sent", "ID verified", "In progress", "Query", "Ready for review", "Registration submitted", "Completed", "On hold", "Cancelled"];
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

4. Payment
{{payment}}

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
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partner_kyc (session_id TEXT PRIMARY KEY, partner_id INTEGER NOT NULL, status TEXT NOT NULL, summary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partner_keys (id INTEGER PRIMARY KEY AUTOINCREMENT, partner_id INTEGER NOT NULL, key_hash TEXT NOT NULL UNIQUE, hint TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, last_used TEXT, revoked_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS partner_case_docs (id INTEGER PRIMARY KEY AUTOINCREMENT, case_id INTEGER NOT NULL, partner_id INTEGER NOT NULL, title TEXT NOT NULL, filename TEXT NOT NULL,
      content_type TEXT, size INTEGER, storage_key TEXT NOT NULL, uploaded_by TEXT NOT NULL, uploaded_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_pcases_partner ON partner_cases(partner_id)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_pledger_partner ON partner_ledger(partner_id)`),
  ]);
  // one ledger line per outside payment reference (a Stripe session can only ever be credited once)
  try { await env.DB.prepare("ALTER TABLE partner_ledger ADD COLUMN ext_ref TEXT").run(); } catch (e) {}
  // card fee passed on to the partner on card top-ups, in hundredths of a percent (250 = 2.5%), plus 20p per payment
  try { await env.DB.prepare("ALTER TABLE partners ADD COLUMN card_fee_bp INTEGER NOT NULL DEFAULT 250").run(); } catch (e) {}
  for (const c of ["plan TEXT NOT NULL DEFAULT 'whitelabel'", "billing TEXT NOT NULL DEFAULT 'prepaid'", "fixed_fee_pence INTEGER NOT NULL DEFAULT 0", "credit_limit_pence INTEGER NOT NULL DEFAULT 0", "aml_supervisor TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE partners ADD COLUMN " + c).run(); } catch (e) {}
  }
  for (const c of ["period TEXT", "due_date TEXT"]) { try { await env.DB.prepare("ALTER TABLE partner_cases ADD COLUMN " + c).run(); } catch (e) {} }
  try { await env.DB.prepare("CREATE UNIQUE INDEX IF NOT EXISTS u_pledger_ext ON partner_ledger(ext_ref) WHERE ext_ref IS NOT NULL").run(); } catch (e) {}
  ready = true;
}

export const caseRef = id => "P-" + String(id).padStart(4, "0");
export function pricesOf(p) {
  let o = {};
  try { o = JSON.parse(p.prices || "{}"); } catch (e) {}
  const out = {};
  for (const [k, s] of Object.entries(PARTNER_SERVICES)) {
    if (s.plan !== planOf(p)) continue;
    const x = o[k] || {};
    out[k] = { label: s.label, fee: Number.isInteger(x.fee) ? x.fee : s.fee, gov: Number.isInteger(x.gov) ? x.gov : s.gov, on: x.on !== undefined ? x.on !== false : k !== "o_other" || billingOf(p) !== "prepaid" };
  }
  return out;
}
export function scheduleText(p) {
  if (billingOf(p) === "fixed") return `- Fixed fee: ${gbp(p.fixed_fee_pence || 0)} per month, covering: ${Object.values(pricesOf(p)).filter(s => s.on).map(s => s.label).join("; ")}`;
  return Object.values(pricesOf(p)).filter(s => s.on).map(s => `- ${s.label}: ${s.fee ? gbp(s.fee) : "fee confirmed per job before we start"}${s.gov ? ` plus the government fee (currently ${gbp(s.gov)}) at cost` : ""}`).join("\n");
}
const PAY_CLAUSE = {
  prepaid: `The Firm pays in advance by topping up a balance of any amount. The fee for a job is deducted when the job is submitted, and a job starts only when the balance covers it. NextGen issues a monthly statement. Any unused balance is returned within 14 days of this agreement ending.`,
  weekly: `NextGen invoices the work completed each week on the following Monday. Invoices are payable within 7 days. NextGen may pause new work while an invoice is overdue or the unpaid amount is above the agreed credit limit.`,
  monthly: `NextGen invoices the work completed each month on the first day of the following month. Invoices are payable within 14 days. NextGen may pause new work while an invoice is overdue or the unpaid amount is above the agreed credit limit.`,
  fixed: `The Firm pays the fixed monthly fee in the Schedule, invoiced on the first day of each month and payable within 7 days. Work outside the Schedule is agreed and priced separately before it starts.`,
};
export const OUTSOURCING_AGREEMENT = `OUTSOURCING SERVICES AGREEMENT

Between NextGen Chartered Accountant ("NextGen") and {{partner_name}}{{company_no}} of {{address}} ("the Firm").

1. Purpose
The Firm provides accountancy services to its own clients. The Firm asks NextGen to carry out some of that work as its subcontractor. The services and prices are listed in the Schedule below.

2. Who deals with the clients
The Firm's clients remain the Firm's clients. The Firm is the only point of contact for them. NextGen does not contact the Firm's clients and works in the background, unless the Firm asks in writing for direct contact on a particular job.

3. The Firm's responsibilities
(a) Carry out its own client identification and anti-money-laundering checks on every client whose work it sends to NextGen, and keep the records the law requires.
(b) Have each client's agreement to their information being shared with a subcontractor.
(c) Send complete and accurate records and instructions for each job, and answer NextGen's queries promptly.
(d) Review NextGen's work before it is issued or filed. Unless agreed otherwise in writing for a job, the Firm files returns and accounts under its own authorisation and remains responsible to its clients for the work.
(e) Tell NextGen immediately if it knows or suspects that a job involves money laundering or tax evasion.

4. NextGen's responsibilities
(a) Carry out each job with reasonable skill and care, by the deadline agreed for the job, counted from the day complete records are received.
(b) Raise queries through the partner portal and keep the status of every job up to date there.
(c) Carry out its own checks on the Firm before work starts, and refuse or stop any job where the law or its professional rules require it.

5. Payment
{{payment}}

6. Confidentiality
Each party keeps the other's business information, prices, client lists and client data confidential and uses them only for this agreement. This continues for 3 years after the agreement ends.

7. Non-solicitation
For as long as this agreement runs and for 24 months afterwards, NextGen will not approach the Firm's clients to offer them services, and will not accept work directly from a client it knows only through the Firm, unless the Firm agrees in writing.

8. Data protection
For client data sent under this agreement the Firm is the controller and NextGen is its processor. NextGen processes the data only on the Firm's instructions, keeps it secure, uses only staff bound by confidentiality, tells the Firm without delay about any personal data breach, and deletes or returns the data when the Firm asks or this agreement ends, except where the law requires NextGen to keep it.

9. Liability
NextGen is responsible to the Firm for the work it carries out. It is not responsible for errors caused by incomplete or incorrect information from the Firm or its clients, or for work the Firm changed after NextGen delivered it. Neither party is liable for indirect or consequential loss. Nothing limits liability that cannot be limited by law.

10. Term and ending
This agreement starts when both parties have accepted it and continues until either party ends it with 30 days' written notice. Either party may end it immediately if the other seriously breaches it. Jobs already started are completed and paid for.

11. Law
This agreement is governed by the law of England and Wales.

SCHEDULE - services and prices
{{schedule}}
NextGen is not VAT registered, so no VAT is added.`;

export function agreementFor(p) {
  if (planOf(p) === "outsourcing") return OUTSOURCING_AGREEMENT
    .replace("{{partner_name}}", p.legal_name || p.name)
    .replace("{{company_no}}", p.company_no ? ` (registration number ${p.company_no}${p.country ? ", " + p.country : ""})` : "")
    .replace("{{address}}", p.address || "the address given in the partner portal")
    .replace("{{payment}}", PAY_CLAUSE[billingOf(p)] + (["weekly", "monthly"].includes(billingOf(p)) && p.credit_limit_pence ? ` The credit limit is ${gbp(p.credit_limit_pence)}.` : ""))
    .replace("{{schedule}}", scheduleText(p));
  return DEFAULT_PARTNER_AGREEMENT
    .replace("{{partner_name}}", p.legal_name || p.name)
    .replace("{{company_no}}", p.company_no ? ` (registration number ${p.company_no}${p.country ? ", " + p.country : ""})` : "")
    .replace("{{address}}", p.address || "the address given in the partner portal")
    .replace("{{payment}}", billingOf(p) === "prepaid"
      ? `The Partner pays in advance by topping up a balance of any amount. The fee for a case (and any government fee) is deducted when the case is submitted. A case starts only when the balance covers it. NextGen issues a monthly statement. If an applicant does not complete their ID check within ${REFUND_DAYS} days, the fee for that case is returned to the balance. Once NextGen has started the registration, the fee is not refundable. Any unused balance is returned to the Partner within 14 days of this agreement ending.`
      : PAY_CLAUSE[billingOf(p)].replace(/the Firm/g, "the Partner").replace(/The Firm/g, "The Partner") + ` If an applicant does not complete their ID check within ${REFUND_DAYS} days, the fee for that case is credited back.`)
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
// What the applicant must give us for each registration (added to their portal checklist when the ID check is done).
const PARTNER_CHECKLIST = {
  ct: ["Company registration number", "Date the company started trading", "Company UTR letter (if received)"],
  paye: ["Date the first employee starts", "Number of employees", "Director's National Insurance number"],
};
export function partnerChecklist(service, client = {}) {
  if (PARTNER_CHECKLIST[service]) return PARTNER_CHECKLIST[service].slice();
  if (service === "sole_trader") return DEFAULT_CHECKLIST["HMRC registrations"].slice();
  if (service === "ltd") return DEFAULT_CHECKLIST["Company formation"].slice();
  if (service === "vat") return smartChecklist("VAT registration", client);
  return [];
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
    .bind(number, await hmac(env, "q:" + token), c.applicant_email, c.applicant_name, null, c.applicant_phone || null, svc.portalService, caseRef(c.id), scope, JSON.stringify(partnerChecklist(c.service, { email: c.applicant_email })),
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

// What the partner owes that is not on the account yet: open jobs that are billed on completion.
async function unbilledOf(env, partnerId) {
  const r = await env.DB.prepare("SELECT COALESCE(SUM(fee_pence + gov_pence), 0) AS t FROM partner_cases WHERE partner_id = ? AND charged = 0 AND started_at IS NOT NULL AND status NOT IN ('Completed', 'Cancelled')").bind(partnerId).first();
  return r.t || 0;
}
export async function postCharge(env, p, c, actor) {
  const total = c.fee_pence + c.gov_pence;
  const u = await env.DB.prepare("UPDATE partner_cases SET charged = 1, updated_at = ? WHERE id = ? AND charged = 0").bind(nowIso(), c.id).run();
  if (!u.meta.changes) return false; // a job is only ever charged once
  if (total > 0) await env.DB.prepare("INSERT INTO partner_ledger (partner_id, at, kind, amount_pence, case_id, note, by) VALUES (?, ?, 'charge', ?, ?, ?, ?)")
    .bind(p.id, nowIso(), -total, c.id, `${caseRef(c.id)} ${PARTNER_SERVICES[c.service].label}${c.applicant_email ? "" : " – " + c.applicant_name}${c.gov_pence ? " incl. government fee " + gbp(c.gov_pence) : ""}`, actor).run();
  return true;
}

// Start a job if the payment terms allow it. Returns true if it started.
//   prepaid: the balance must cover it.   weekly / monthly: the unpaid amount must stay inside the credit limit.   fixed: always.
export async function startCase(env, p, c, actor) {
  if (c.started_at) return true;
  const total = c.fee_pence + c.gov_pence, mode = billingOf(p);
  const bal = await balanceOf(env, p.id);
  if (mode === "prepaid") { if (bal < total) return false; }
  else if (mode !== "fixed" && p.credit_limit_pence > 0) {
    if (Math.max(0, -bal) + (await unbilledOf(env, p.id)) + total > p.credit_limit_pence) return false;
  }
  const now = nowIso();
  const u = await env.DB.prepare("UPDATE partner_cases SET status = 'Submitted', started_at = ?, updated_at = ? WHERE id = ? AND started_at IS NULL").bind(now, now, c.id).run();
  if (!u.meta.changes) return true;
  if (chargeAt(p) === "submit") await postCharge(env, p, c, actor);
  await caseEvent(env, c.id, "Submitted", chargeAt(p) === "submit" ? (mode === "prepaid" ? "Fee taken from the prepaid balance" : "Fee added to your account") : chargeAt(p) === "completion" ? "The fee is invoiced when the job is completed" : "Covered by your fixed monthly fee", actor);
  if (c.applicant_email) { // white-label: the applicant gets the ID check link
    try {
      const qid = await inviteApplicant(env, p, c, actor);
      await env.DB.prepare("UPDATE partner_cases SET quote_id = ?, status = 'ID check sent', updated_at = ? WHERE id = ?").bind(qid, nowIso(), c.id).run();
      await caseEvent(env, c.id, "ID check sent", "Onboarding link emailed to the applicant", "system");
    } catch (e) { console.log("applicant invite failed", e && e.message); }
  }
  return true;
}

// After a top-up: start the cases that were waiting for payment, oldest first, while the balance lasts.
export async function startWaiting(env, p, actor) {
  const r = await env.DB.prepare("SELECT * FROM partner_cases WHERE partner_id = ? AND status = 'Waiting for payment' AND started_at IS NULL ORDER BY id").bind(p.id).all();
  let n = 0;
  for (const c of r.results) { if (!(await startCase(env, p, c, actor))) break; n++; }
  return n;
}

// Applicants who finished the ID check: move their case on by itself ("ID check sent" -> "ID verified").
export async function syncCases(env, partnerId) {
  await autoRefund(env);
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
    charged: !!c.charged, refunded: !!c.refunded, created_at: c.created_at, updated_at: c.updated_at, completed_at: c.completed_at,
    is_task: !c.applicant_email, period: c.period || null, due_date: c.due_date || null, started: !!c.started_at };
}

// ---------------------------------------------------------------- one place that creates a case (portal form, bulk upload, API)
export async function createCase(env, request, p, input, actor) {
  if (p.status !== "active") return { error: "Your account is not active yet." };
  const price = pricesOf(p)[input.service];
  if (!price || !price.on) return { error: "Choose a service you are set up for: " + Object.entries(pricesOf(p)).filter(([, s]) => s.on).map(([k]) => k).join(", ") + "." };
  const task = planOf(p) === "outsourcing";
  // outsourcing: the firm's own client is named only by the name or reference the firm chooses; we never contact them
  const name = cleanText(task ? (input.client_label || input.applicant_name) : input.applicant_name, 120), email = task ? "" : cleanEmail(input.applicant_email);
  if (task) {
    if (!name) return { error: "Enter your client's name or your reference for them." };
    if (input.due_date && !/^20\d\d-\d\d-\d\d$/.test(String(input.due_date))) return { error: "Check the deadline date." };
  } else {
    if (!name || name.split(/\s+/).length < 2) return { error: "Enter the applicant's full name." };
    if (!email) return { error: "Enter the applicant's email address." };
    if (input.consent !== true) return { error: "Confirm the applicant has agreed to their details being shared with NextGen." };
    const dup = await env.DB.prepare("SELECT id FROM partner_cases WHERE partner_id = ? AND applicant_email = ? AND service = ? AND status NOT IN ('Completed', 'Cancelled')").bind(p.id, email, input.service).first();
    if (dup) return { error: `This applicant already has an open case for this service (${caseRef(dup.id)}).` };
  }
  const fixed = billingOf(p) === "fixed";
  const now = nowIso();
  const r = await env.DB.prepare(`INSERT INTO partner_cases (partner_id, service, applicant_name, applicant_email, applicant_phone, note, status, fee_pence, gov_pence, created_by, created_at, updated_at, period, due_date) VALUES (?, ?, ?, ?, ?, ?, 'Waiting for payment', ?, ?, ?, ?, ?, ?, ?)`)
    .bind(p.id, input.service, name, email, task ? null : cleanText(input.applicant_phone, 40) || null, cleanText(input.note, 2000) || null, fixed ? 0 : price.fee, fixed ? 0 : price.gov, actor, now, now,
      task ? cleanText(input.period, 80) || null : null, task && input.due_date ? String(input.due_date) : null).run();
  const id = r.meta.last_row_id;
  await caseEvent(env, id, "Created", null, actor);
  const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ?").bind(id).first();
  const started = await startCase(env, p, c, actor);
  await audit(env, request, actor, "partner_case_created", `${caseRef(id)} ${input.service} ${email || name}${started ? "" : " (waiting for payment)"}`);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Partner ${task ? "job" : "case"} ${caseRef(id)}: ${PARTNER_SERVICES[input.service].label}`,
    task ? `${p.name} sent job ${caseRef(id)}: ${PARTNER_SERVICES[input.service].label} for their client "${name}"${c.period ? ", " + c.period : ""}${c.due_date ? ", needed by " + c.due_date : ""}.${c.note ? "\n\nInstructions: " + c.note : ""}\n\n${started ? "It is ready to start. They may still be uploading the records." : "It cannot start yet: " + (billingOf(p) === "prepaid" ? "their balance does not cover it." : "they are over their credit limit.")}\n\nOpen it in the Partners tab.`
      : `${p.name} submitted ${caseRef(id)}: ${PARTNER_SERVICES[input.service].label} for ${name} <${email}>.\n${started ? "The applicant has been emailed the ID check link." : "It cannot start yet (" + gbp(price.fee + price.gov) + " needed), so it is waiting for payment."}`);
  return { ok: true, id, ref: caseRef(id), started, needed: c.fee_pence + c.gov_pence, task };
}

// ---------------------------------------------------------------- fee back when the applicant never does the ID check
export async function autoRefund(env) {
  try {
    await ensurePartnerSchema(env);
    const cut = new Date(Date.now() - REFUND_DAYS * 864e5).toISOString();
    const r = await env.DB.prepare("SELECT * FROM partner_cases WHERE status = 'ID check sent' AND charged = 1 AND refunded = 0 AND started_at < ? LIMIT 50").bind(cut).all();
    for (const c of r.results) {
      const u = await env.DB.prepare("UPDATE partner_cases SET refunded = 1, status = 'Cancelled', status_note = ?, updated_at = ? WHERE id = ? AND refunded = 0 AND status = 'ID check sent'")
        .bind(`The applicant did not complete the ID check within ${REFUND_DAYS} days`, nowIso(), c.id).run();
      if (!u.meta.changes) continue;
      const total = c.fee_pence + c.gov_pence;
      await env.DB.prepare("INSERT INTO partner_ledger (partner_id, at, kind, amount_pence, case_id, note, by) VALUES (?, ?, 'refund', ?, ?, ?, 'system')")
        .bind(c.partner_id, nowIso(), total, c.id, `${caseRef(c.id)} returned: ID check not completed in ${REFUND_DAYS} days`).run();
      if (c.quote_id) await env.DB.prepare("UPDATE quotes SET status = 'withdrawn', closed_at = ? WHERE id = ? AND status IN ('sent','viewed')").bind(nowIso(), c.quote_id).run();
      await caseEvent(env, c.id, "Cancelled", `ID check not completed in ${REFUND_DAYS} days; fee returned to the balance`, "system");
      await tellPartner(env, c.partner_id, `${caseRef(c.id)}: cancelled, ${gbp(total)} returned to your balance`,
        `${c.applicant_name} did not complete the ID check within ${REFUND_DAYS} days, so case ${caseRef(c.id)} was cancelled and ${gbp(total)} has been returned to your prepaid balance. You can submit the applicant again when they are ready.\n\n${(env.SITE_URL || "https://nextgenca.co.uk")}/partner\n\nNextGen Chartered Accountant`);
    }
    return r.results.length;
  } catch (e) { console.log("autoRefund", e && e.message); return 0; }
}

// ---------------------------------------------------------------- statements
export async function statementFor(env, partnerId, month) { // month = "YYYY-MM"
  const from = month + "-01T00:00:00.000Z";
  const d = new Date(from); d.setUTCMonth(d.getUTCMonth() + 1);
  const to = d.toISOString();
  const open = await env.DB.prepare("SELECT COALESCE(SUM(amount_pence), 0) AS b FROM partner_ledger WHERE partner_id = ? AND at < ?").bind(partnerId, from).first();
  const lines = (await env.DB.prepare("SELECT at, kind, amount_pence, case_id, note FROM partner_ledger WHERE partner_id = ? AND at >= ? AND at < ? ORDER BY id").bind(partnerId, from, to).all()).results;
  const sum = k => lines.filter(l => l.kind === k).reduce((n, l) => n + l.amount_pence, 0);
  return { month, opening: open.b || 0, topups: sum("topup"), charges: -sum("charge"), refunds: sum("refund"), closing: (open.b || 0) + lines.reduce((n, l) => n + l.amount_pence, 0), lines };
}
export function statementCsv(st) {
  const q = v => '"' + String(v ?? "").replace(/"/g, '""') + '"';
  const money = p => (p / 100).toFixed(2);
  const rows = [["Date", "Type", "Case", "Description", "Amount GBP"], ["", "Opening balance", "", "", money(st.opening)],
    ...st.lines.map(l => [l.at.slice(0, 10), { topup: "Top-up", charge: "Case fee", refund: "Returned", adjust: "Balance adjustment" }[l.kind] || l.kind, l.case_id ? caseRef(l.case_id) : "", l.note || "", money(l.amount_pence)]),
    ["", "Closing balance", "", "", money(st.closing)]];
  return rows.map(r => r.map(q).join(",")).join("\r\n") + "\r\n";
}
// A fixed-fee partner: put this month's fee on the account (once per month).
export async function postFixedFee(env, p, month) {
  if (billingOf(p) !== "fixed" || !(p.fixed_fee_pence > 0)) return false;
  const label = new Date(month + "-01T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  try {
    await env.DB.prepare("INSERT INTO partner_ledger (partner_id, at, kind, amount_pence, note, by, ext_ref) VALUES (?, ?, 'charge', ?, ?, 'system', ?)").bind(p.id, nowIso(), -p.fixed_fee_pence, `Fixed monthly fee, ${label}`, `fixed:${p.id}:${month}`).run();
    return true;
  } catch (e) { return false; } // already posted for this month
}
function statementText(env, p, st, label) {
  const due = st.closing < 0 ? `\nAMOUNT DUE: ${gbp(-st.closing)}. Please pay by bank transfer or card in the partner portal${billingOf(p) === "monthly" ? " within 14 days" : billingOf(p) === "prepaid" ? "" : " within 7 days"}.\n` : "";
  return `Statement for ${p.legal_name || p.name}, ${label}\n\nOpening balance: ${gbp(st.opening)}\nPayments received: +${gbp(st.topups)}\nFees: -${gbp(st.charges)}\nReturned: +${gbp(st.refunds)}\nClosing balance: ${gbp(st.closing)}\n${due}\n` +
    st.lines.map(l => `${l.at.slice(0, 10)}  ${(l.amount_pence >= 0 ? "+" : "-") + gbp(Math.abs(l.amount_pence))}  ${l.note || l.kind}`).join("\n") +
    `\n\nSee it, download it and pay in the partner portal: ${(env.SITE_URL || "https://nextgenca.co.uk")}/partner\n\nNextGen Chartered Accountant is not VAT registered, so no VAT is included.\n\nNextGen Chartered Accountant`;
}
// Statements and invoices by email. Monthly on the 1st (and the fixed fee for the new month); weekly-invoice partners also every Monday.
export async function maybeSendStatements(env) {
  try {
    await ensurePartnerSchema(env);
    const now = new Date();
    let n = 0;
    const thisMonth = now.toISOString().slice(0, 7);
    const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
    const last = await env.DB.prepare("SELECT v FROM settings WHERE k = 'partner_stmt_month'").first();
    if (!last || last.v < prev) {
      await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('partner_stmt_month', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(prev).run();
      const ps = await env.DB.prepare("SELECT * FROM partners WHERE status = 'active'").all();
      for (const p of ps.results) {
        await postFixedFee(env, p, thisMonth);
        if (billingOf(p) === "weekly") continue; // weekly partners get theirs every Monday
        const st = await statementFor(env, p.id, prev);
        if (!st.lines.length && !st.opening) continue;
        const label = new Date(prev + "-01T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric" });
        await tellPartner(env, p.id, `NextGen statement for ${label}`, statementText(env, p, st, label));
        n++;
      }
    }
    // weekly invoices: the 7 days up to last Sunday, sent on Monday (or the first run after it)
    const dow = (now.getUTCDay() + 6) % 7; // 0 = Monday
    const monday = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - dow));
    const wkKey = monday.toISOString().slice(0, 10);
    const lw = await env.DB.prepare("SELECT v FROM settings WHERE k = 'partner_stmt_week'").first();
    if (!lw || lw.v < wkKey) {
      await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('partner_stmt_week', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(wkKey).run();
      const from = new Date(monday.getTime() - 7 * 864e5).toISOString(), to = monday.toISOString();
      const ps = await env.DB.prepare("SELECT * FROM partners WHERE status = 'active' AND billing = 'weekly'").all();
      for (const p of ps.results) {
        const open = await env.DB.prepare("SELECT COALESCE(SUM(amount_pence), 0) AS b FROM partner_ledger WHERE partner_id = ? AND at < ?").bind(p.id, from).first();
        const lines = (await env.DB.prepare("SELECT at, kind, amount_pence, case_id, note FROM partner_ledger WHERE partner_id = ? AND at >= ? AND at < ? ORDER BY id").bind(p.id, from, to).all()).results;
        const sum = k => lines.filter(l => l.kind === k).reduce((t, l) => t + l.amount_pence, 0);
        const st = { opening: open.b || 0, topups: sum("topup"), charges: -sum("charge"), refunds: sum("refund"), closing: (open.b || 0) + lines.reduce((t, l) => t + l.amount_pence, 0), lines };
        if (!lines.length && st.closing >= 0) continue;
        const label = "week to " + new Date(monday.getTime() - 864e5).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
        await tellPartner(env, p.id, `NextGen weekly invoice, ${label}`, statementText(env, p, st, label));
        n++;
      }
    }
    return n;
  } catch (e) { console.log("statements", e && e.message); return 0; }
}

// ---------------------------------------------------------------- top-up paid by card (Stripe Checkout)
export async function creditTopup(env, request, partnerId, pence, note, by, extRef) {
  const p = await env.DB.prepare("SELECT * FROM partners WHERE id = ?").bind(partnerId).first();
  if (!p) return { ok: false };
  try {
    await env.DB.prepare("INSERT INTO partner_ledger (partner_id, at, kind, amount_pence, note, by, ext_ref) VALUES (?, ?, 'topup', ?, ?, ?, ?)").bind(p.id, nowIso(), pence, note, by, extRef || null).run();
  } catch (e) { return { ok: true, already: true }; } // the same payment reference was credited before
  const started = p.status === "active" ? await startWaiting(env, p, by) : 0;
  const bal = await balanceOf(env, p.id);
  await tellPartner(env, p.id, `Top-up received: ${gbp(pence)}`, `We have received ${gbp(pence)} and added it to your prepaid balance.${started ? `\n\n${started} waiting case${started === 1 ? " has" : "s have"} now started.` : ""}\n\nBalance now: ${gbp(bal)}\n\n${(env.SITE_URL || "https://nextgenca.co.uk")}/partner\n\nNextGen Chartered Accountant`);
  await audit(env, request, by, "partner_topup", `partner#${p.id} ${gbp(pence)} (${note})`);
  return { ok: true, balance: bal, started };
}

// ---------------------------------------------------------------- API keys (for the partner's own system)
export async function partnerOfKey(env, key) {
  if (!/^ngp_[a-f0-9]{48}$/.test(key || "")) return null;
  await ensurePartnerSchema(env);
  const k = await env.DB.prepare("SELECT * FROM partner_keys WHERE key_hash = ? AND revoked_at IS NULL").bind(await hmac(env, "pk:" + key)).first();
  if (!k) return null;
  if (!k.last_used || Date.now() - Date.parse(k.last_used) > 60000) await env.DB.prepare("UPDATE partner_keys SET last_used = ? WHERE id = ?").bind(nowIso(), k.id).run();
  return env.DB.prepare("SELECT * FROM partners WHERE id = ?").bind(k.partner_id).first();
}
export async function newPartnerKey(env, partnerId, by) {
  const key = "ngp_" + randomToken(24);
  await env.DB.prepare("UPDATE partner_keys SET revoked_at = ? WHERE partner_id = ? AND revoked_at IS NULL").bind(nowIso(), partnerId).run();
  await env.DB.prepare("INSERT INTO partner_keys (partner_id, key_hash, hint, created_by, created_at) VALUES (?, ?, ?, ?, ?)").bind(partnerId, await hmac(env, "pk:" + key), key.slice(0, 8) + "…" + key.slice(-4), by, nowIso()).run();
  return key;
}

// ---------------------------------------------------------------- director ID check result (from the Didit webhook)
export async function partnerKycApply(env, request, sessionId, status, decision) {
  try {
    await ensurePartnerSchema(env);
    const k = await env.DB.prepare("SELECT * FROM partner_kyc WHERE session_id = ?").bind(sessionId).first();
    if (!k) return { ok: false };
    let summary = "";
    try {
      const idv = decision && (decision.id_verification || (decision.id_verifications || [])[0]);
      if (idv) summary = [idv.full_name || [idv.first_name, idv.last_name].filter(Boolean).join(" "), idv.document_type, idv.issuing_state_name || idv.issuing_state, idv.date_of_birth ? "born " + idv.date_of_birth : ""].filter(Boolean).join(", ").slice(0, 300);
    } catch (e) {}
    await env.DB.prepare("UPDATE partner_kyc SET status = ?, summary = COALESCE(NULLIF(?, ''), summary), updated_at = ? WHERE session_id = ?").bind(String(status).slice(0, 40), summary, nowIso(), sessionId).run();
    await audit(env, request, "didit", "partner_kyc_" + String(status).toLowerCase().replace(/\s+/g, "_"), `partner#${k.partner_id} ${sessionId}`);
    return { ok: true };
  } catch (e) { console.log("partnerKycApply", e && e.message); return { ok: false }; }
}

// Card top-up: the partner pays the card processing cost on top, so the full top-up reaches the balance.
// total = (amount + 20p) / (1 - rate), rounded up to the penny; fee = total - amount.
export const CARD_FIXED_PENCE = 20;
export function cardFee(p, pence) {
  const bp = Number.isInteger(p.card_fee_bp) ? p.card_fee_bp : 250;
  if (bp <= 0) return 0;
  return Math.ceil((pence + CARD_FIXED_PENCE) / (1 - bp / 10000)) - pence;
}
