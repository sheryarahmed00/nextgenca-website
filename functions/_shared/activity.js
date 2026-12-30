// What happened last, in plain words: the newest meaningful thing for every job and every client, the Home page of the
// admin portal, and the lists behind its figures.
// Only real events count: something a client did, or something a person at NextGen did. Email syncing, automatic checks,
// reminders and page views never move a job or a client up the list.
import { nowIso, gbp, ensureDocExtras } from "./portal.js";
import { ensureChat } from "./chat.js";
import { ensure } from "./jobs.js";
import { ensureQuoteTables, ensureKycTable } from "./autoflow.js";
import { ensureEnquirySchema } from "./enquiries.js";
import { todoList } from "./tracking.js";

const s0 = v => String(v || "");
const cut = (v, n) => { const t = s0(v).replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const after = (d, sep) => s0(d).includes(sep) ? s0(d).slice(s0(d).indexOf(sep) + sep.length) : s0(d);
const staffName = a => /^sheryar/i.test(a) ? "Sheryar" : /^fiza/i.test(a) ? "Fiza" : s0(a).includes("@") ? "NextGen" : "";

// action in the activity log -> [kind, who, wording]. Anything not listed here is not "meaningful".
const EVENTS = {
  // the client
  client_upload: ["document", "client", (d, x) => "Uploaded " + (x.doc ? x.doc.title || x.doc.filename : "a document")],
  documents_submitted: ["document", "client", () => "Sent all their documents"],
  checklist_answered: ["document", "client", d => "Answered: " + d],
  upload_link_file: ["document", "client", () => "Sent a file through an upload link"],
  payment_proof_uploaded: ["payment", "client", () => "Sent proof of payment"],
  client_says_paid: ["payment", "client", () => "Says the invoice is paid"],
  document_approved: ["draft", "client", (d, x) => "Approved the draft" + (x.doc ? ": " + x.doc.title : "")],
  document_changes_requested: ["draft", "client", (d, x) => "Asked for changes" + (x.doc ? ": " + x.doc.title : "")],
  agreement_signed: ["quote", "client", () => "Signed the engagement letter"],
  quote_accepted: ["quote", "client", (d, x) => "Accepted quote " + (x.quote ? x.quote.number + " (" + gbp(x.quote.fee_pence) + ")" : d)],
  order_placed: ["order", "client", d => "Asked for: " + s0(d).replace(/^#\d+\s*/, "")],
  kyc_submitted: ["id", "client", () => "Uploaded ID to check"],
  kyc_auto_passed: ["id", "client", () => "Passed the ID check"],
  kyc_needs_review: ["id", "client", () => "ID check needs a person"],
  ready_to_pay: ["quote", "client", () => "Confirmed they are ready to pay"],
  feedback: ["message", "client", d => "Left a rating: " + d],
  tax_bill_client_paid: ["payment", "client", () => "Marked a tax bill as paid"],
  card_refused: ["payment", "client", d => "Card refused: " + cut(s0(d).replace(/^\S+\s/, "").replace(/\s*(\([^)]*\))?\s*pi_\S+$/, ""), 90)],
  // money
  invoice_paid: ["payment", "", (d, x) => "Payment received" + (x.inv ? ": " + gbp(x.inv.amount_pence) : "")],
  payment_recorded: ["payment", "", (d, x) => "Payment recorded" + (x.inv ? ": " + gbp(x.inv.amount_pence) : "")],
  // people at NextGen
  firm_upload: ["draft", "staff", d => (/\(approva/i.test(d) ? "Sent for approval: " : "Sent a document: ") + cut(after(d, ": ").replace(/\s*\(approva.*$/i, ""), 90)],
  certificate_issued: ["draft", "staff", d => "Issued: " + cut(after(d, ": "), 90)],
  service_updated: ["job", "staff", d => / -> /.test(d) ? "Status changed to " + s0(d).split(" -> ").pop() : "Work updated"],
  service_added: ["job", "staff", () => "Work added"],
  job_completed: ["job", "staff", () => "Job completed"],
  job_reopened: ["job", "staff", () => "Job opened again"],
  job_to_monthly: ["job", "staff", () => "Moved to monthly clients"],
  job_to_active: ["job", "staff", () => "Moved back to active jobs"],
  job_assigned: ["job", "staff", d => "Given to " + s0(d).replace(/^\S+\s*/, "")],
  job_step: ["job", "staff", d => "Step " + cut(s0(d).replace(/^\S+\s*/, ""), 80)],
  job_task_added: ["job", "staff", d => "Task added: " + after(d, ": ")],
  job_task_done: ["job", "staff", d => "Task done: " + after(d, ": ")],
  job_task_reopened: ["job", "staff", d => "Task opened again: " + after(d, ": ")],
  job_task_removed: ["job", "staff", d => "Task removed: " + after(d, ": ")],
  job_checklist_added: ["job", "staff", d => "Asked for: " + cut(after(d, ": "), 90)],
  job_promise: ["job", "staff", () => "Promised date changed"],
  job_deadline: ["job", "staff", () => "Deadline changed"],
  docs_reminder: ["job", "staff", () => "Reminded the client about documents"],
  checklist_added: ["job", "staff", d => "Asked for: " + cut(s0(d).replace(/^client#\d+\s*/, ""), 90)],
  checklist_done: ["job", "staff", d => "Ticked: " + cut(s0(d).replace(/^client#\d+\s*/, ""), 90)],
  agreement_revised: ["quote", "staff", () => "Engagement letter revised"],
  id_checked: ["id", "staff", () => "ID approved"],
  id_rejected: ["id", "staff", d => "ID not accepted, new one asked: " + cut(s0(d).replace(/^client#\d+\s*/, ""), 90)],
  kyc_added_by_staff: ["id", "staff", () => "ID added"],
  quote_created: ["quote", "staff", (d, x) => "Quote sent" + (x.quote ? ": " + x.quote.number + " (" + gbp(x.quote.fee_pence) + ")" : "")],
  client_created: ["client", "staff", () => "Client added"],
};
export const AUTO_ACTORS = ["reminders", "chase", "auto", "system"]; // never people

let ready = false;
export async function ensureActivity(env) {
  if (ready) return;
  for (const f of [ensureDocExtras, ensure, ensureChat, ensureQuoteTables, ensureKycTable, ensureEnquirySchema]) try { await f(env); } catch (e) {} // brand new database
  // when staff last looked at a client's documents; the first row marks the start, so old files are not shown as new
  try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS docs_seen (client_id INTEGER PRIMARY KEY, at TEXT NOT NULL)").run(); await env.DB.prepare("INSERT OR IGNORE INTO docs_seen (client_id, at) VALUES (0, ?)").bind(nowIso()).run(); } catch (e) {}
  try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS i_audit_action ON audit(action, id)").run(); } catch (e) {}
  ready = true;
}
export async function docsSeen(env, clientId) {
  await ensureActivity(env);
  await env.DB.prepare("INSERT INTO docs_seen (client_id, at) VALUES (?, ?) ON CONFLICT(client_id) DO UPDATE SET at = excluded.at").bind(clientId, nowIso()).run();
}
const NEW_DOC = `d.uploaded_by = 'client' AND d.category NOT LIKE 'kyc%' AND d.created_at > MAX(COALESCE((SELECT at FROM docs_seen WHERE client_id = d.client_id), ''), COALESCE((SELECT at FROM docs_seen WHERE client_id = 0), ''))`;

// Every meaningful event, newest first: { at, kind, side, by, text, client_id, name, client_no, service, job (invoice id or null) }
export async function events(env, { max = 4000 } = {}) {
  await ensureActivity(env);
  const q = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).all()).results; } catch (e) { console.log("activity", e && e.message); return []; } };
  const names = Object.keys(EVENTS);
  const [log, chat, clients, invoices, services, docs, quotes, ticks] = await Promise.all([
    q(`SELECT id, at, actor, action, detail FROM audit WHERE action IN (${names.map(n => "'" + n + "'").join(",")}) ORDER BY id DESC LIMIT ${Number(max)}`),
    q("SELECT id, client_id, side, author, body, at, topic FROM client_messages ORDER BY id DESC LIMIT 1500"),
    q("SELECT id, email, name, company, client_no, created_at FROM clients"),
    q("SELECT i.id, i.number, i.client_id, i.description, i.amount_pence, i.status, i.engagement_id, i.created_at, i.paid_at, e.service FROM invoices i LEFT JOIN engagements e ON e.id = i.engagement_id"),
    q("SELECT id, client_id, service, invoice_id FROM services"),
    q("SELECT id, client_id, title, filename FROM documents"),
    q("SELECT number, email, name, service, client_id, fee_pence FROM quotes"),
    q("SELECT document_id, invoice_id, engagement_id FROM checklist WHERE document_id IS NOT NULL"),
  ]);
  const by = (l, k) => new Map(l.map(x => [x[k], x]));
  const cId = by(clients, "id"), cMail = new Map(clients.map(c => [s0(c.email).toLowerCase(), c])), iNo = by(invoices, "number"), iId = by(invoices, "id"), iEng = by(invoices.filter(i => i.engagement_id), "engagement_id"), sId = by(services, "id"), dId = by(docs, "id"), qNo = by(quotes, "number"), tDoc = by(ticks, "document_id");
  const label = i => i ? i.service || s0(i.description).split(" · ")[0].split(" — ")[0] : "";
  const out = [];
  for (const a of log) {
    if (AUTO_ACTORS.includes(s0(a.actor).toLowerCase())) continue;
    const [kind, side, say] = EVENTS[a.action], d = s0(a.detail);
    let m, inv = null, doc = null, quote = null, cl = null, service = "";
    if ((m = d.match(/invoice#(\d+)/))) inv = iId.get(Number(m[1]));
    else if ((m = d.match(/[A-Z]+-INV-\d+-\d+/))) inv = iNo.get(m[0]);
    if (["client_upload", "document_approved", "document_changes_requested", "firm_upload", "certificate_issued"].includes(a.action) && (m = d.match(/^#(\d+)/))) {
      doc = dId.get(Number(m[1])); const t = doc && tDoc.get(doc.id); if (t) inv = iId.get(t.invoice_id) || iEng.get(t.engagement_id) || null;
    }
    if (/^service_/.test(a.action) && (m = d.match(/^#(\d+)/))) { const sv = sId.get(Number(m[1])); if (sv) { inv = iId.get(sv.invoice_id) || null; service = sv.service; } }
    if (a.action === "agreement_signed" && (m = d.match(/^#(\d+)/))) inv = iEng.get(Number(m[1])) || null;
    if ((m = d.match(/[A-Z]+-Q-\d+-\d+/))) quote = qNo.get(m[0]);
    cl = (m = d.match(/client#(\d+)/)) ? cId.get(Number(m[1])) : null;
    if (!cl && inv) cl = cId.get(inv.client_id);
    if (!cl && doc) cl = cId.get(doc.client_id);
    if (!cl && quote) cl = cId.get(quote.client_id) || cMail.get(s0(quote.email).toLowerCase());
    if (!cl && side === "client") cl = cMail.get(s0(a.actor).toLowerCase());
    if (!cl && a.action === "client_created" && (m = d.match(/^#(\d+)/))) cl = cId.get(Number(m[1]));
    if (!cl && !quote) continue; // the client has been deleted
    out.push({ at: a.at, kind, side: side || (staffName(a.actor) ? "staff" : "client"), by: side === "client" ? "" : staffName(a.actor), text: cut(say(d, { inv, doc, quote }), 160),
      client_id: cl ? cl.id : null, name: cl ? cl.name : quote.name, client_no: cl ? cl.client_no : null, service: service || label(inv) || (quote ? quote.service : ""), job: inv ? inv.id : null, action: a.action });
  }
  for (const c of chat) {
    const cl = cId.get(c.client_id); if (!cl) continue;
    const m = /^inv:(\d+)$/.exec(c.topic || ""), inv = m ? iId.get(Number(m[1])) : null;
    out.push({ at: c.at, kind: "message", side: c.side === "client" ? "client" : "staff", by: c.side === "client" ? "" : staffName(c.author) || "NextGen", text: (c.side === "client" ? "Wrote: " : "Reply: ") + cut(c.body, 110),
      client_id: cl.id, name: cl.name, client_no: cl.client_no, service: label(inv), job: inv ? inv.id : null, action: "chat" });
  }
  return out.sort((a, b) => s0(b.at).localeCompare(s0(a.at)));
}

// Adds to every job: last_activity, new_docs, unread. An event that names no job (an upload, a general message)
// belongs to the client's open jobs; when none is open, to the newest one.
export async function decorateJobs(env, items, ev) {
  const q = async sql => { try { return (await env.DB.prepare(sql).all()).results; } catch (e) { console.log("activity", e && e.message); return []; } };
  ev = ev || await events(env);
  const byClient = new Map(); for (const j of items) (byClient.get(j.client_id) || byClient.set(j.client_id, []).get(j.client_id)).push(j);
  const byId = new Map(items.map(j => [j.id, j]));
  const homes = (clientId, at) => {
    const all = (byClient.get(clientId) || []).filter(j => !at || s0(j.created_at || j.paid_at) <= at || s0(j.paid_at) <= at);
    const open = all.filter(j => j.stage !== "Done");
    return open.length ? open : all.slice().sort((a, b) => s0(b.paid_at).localeCompare(s0(a.paid_at))).slice(0, 1);
  };
  for (const j of items) { j.last_activity = { at: j.paid_at, text: "Paid " + j.amount + ", job opened", by: "", side: "client" }; j.new_docs = 0; j.unread = 0; }
  const take = (j, e) => { if (j && s0(e.at) >= s0(j.last_activity.at)) j.last_activity = { at: e.at, text: e.text, by: e.by, side: e.side }; };
  const CLIENT_LEVEL = ["document", "draft", "message", "job"]; // money, quotes and ID belong to their own invoice only
  for (const e of ev) {
    if (e.job && byId.has(e.job)) take(byId.get(e.job), e);
    else if (!e.job && e.client_id && CLIENT_LEVEL.includes(e.kind)) homes(e.client_id, e.at).forEach(j => take(j, e));
  }
  const linked = await q("SELECT d.id, d.client_id, d.created_at, t.invoice_id, (SELECT i.id FROM invoices i WHERE i.engagement_id = t.engagement_id LIMIT 1) AS eng_inv FROM documents d LEFT JOIN checklist t ON t.document_id = d.id WHERE " + NEW_DOC);
  for (const d of linked) { const j = byId.get(d.invoice_id || d.eng_inv); (j ? [j] : homes(d.client_id)).forEach(x => x.new_docs++); }
  const msgs = await q("SELECT client_id, topic, COUNT(*) AS n FROM client_messages WHERE side = 'client' AND read_at IS NULL GROUP BY client_id, topic");
  for (const m of msgs) { const t = /^inv:(\d+)$/.exec(m.topic || ""), j = t && byId.get(Number(t[1])); (j ? [j] : homes(m.client_id)).forEach(x => x.unread += m.n); }
  return items.sort((a, b) => s0(b.last_activity.at).localeCompare(s0(a.last_activity.at)));
}
// The newest event per client (clients nobody has touched keep the day they were added)
export async function lastByClient(env) {
  const m = new Map();
  for (const e of await events(env)) if (e.client_id && !m.has(e.client_id)) m.set(e.client_id, { at: e.at, text: e.text, by: e.by, side: e.side });
  return m;
}

// ---------- Home ----------
// the start of a day in London, as the UTC time the portal stores
export function ukDay(offset = 0, now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map(x => [x.type, x.value]));
  const noon = new Date(Date.UTC(+p.year, +p.month - 1, +p.day + offset, 12));
  const h = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", hour: "2-digit", hour12: false }).format(noon));
  return new Date(noon.getTime() - h * 36e5).toISOString();
}
const KYC_WORD = { Approved: "Passed", Declined: "Failed", "In Review": "Flagged" };
export async function kycList(env) {
  const q = async sql => { try { return (await env.DB.prepare(sql).all()).results; } catch (e) { return []; } };
  const auto = await q("SELECT k.client_id, k.status, k.summary, k.created_at, k.updated_at, c.name, c.client_no, c.stage, c.id_checked_at FROM kyc_checks k JOIN clients c ON c.id = k.client_id ORDER BY k.updated_at DESC LIMIT 300");
  const hand = await q(`SELECT c.id AS client_id, c.name, c.client_no, c.stage, c.id_checked_at, MAX(d.created_at) AS at FROM documents d JOIN clients c ON c.id = d.client_id WHERE d.category = 'kyc_id' AND d.uploaded_by = 'client' GROUP BY c.id`);
  const rows = auto.map(k => ({ client_id: k.client_id, name: k.name, client_no: k.client_no, at: k.updated_at, state: KYC_WORD[k.status] || (/expired|abandoned/i.test(k.status) ? "Not finished" : "Pending"), how: "Automatic (Didit)", sub: k.summary || k.status,
    review: ["Declined", "In Review"].includes(k.status) && k.stage === "review" }))
    .concat(hand.map(h => ({ client_id: h.client_id, name: h.name, client_no: h.client_no, at: h.at, state: h.id_checked_at ? "Passed" : "Pending", how: "Photos checked by a person", sub: h.id_checked_at ? "Approved by a person" : "Waiting for a person to look at the ID", review: !h.id_checked_at })));
  for (const c of await q("SELECT c.id AS client_id, c.name, c.client_no, c.id_again, (SELECT MAX(d.created_at) FROM documents d WHERE d.client_id = c.id AND d.category = 'kyc_rejected') AS at FROM clients c WHERE c.id_again IS NOT NULL AND c.id_checked_at IS NULL")) rows.push({ client_id: c.client_id, name: c.name, client_no: c.client_no, at: c.at, state: "New ID asked", how: "Not accepted", sub: c.id_again, review: false });
  return rows.sort((a, b) => s0(b.at).localeCompare(s0(a.at)));
}
const LISTS = {
  payments: ["Payments received", `SELECT i.id, i.client_id, c.name, c.client_no, i.paid_at AS at, i.amount_pence, i.number, i.paid_method, COALESCE(e.service, i.description) AS service FROM invoices i JOIN clients c ON c.id = i.client_id LEFT JOIN engagements e ON e.id = i.engagement_id WHERE i.status = 'paid'`,
    x => ({ title: x.service, sub: x.number + (x.paid_method ? " · " + x.paid_method : ""), amount: x.amount_pence, pane: "billing" })],
  unpaid: ["Unpaid invoices", `SELECT i.id, i.client_id, c.name, c.client_no, i.created_at AS at, i.amount_pence, i.number, i.client_says_paid_at, COALESCE(e.service, i.description) AS service FROM invoices i JOIN clients c ON c.id = i.client_id LEFT JOIN engagements e ON e.id = i.engagement_id WHERE i.status = 'unpaid'`,
    x => ({ title: x.service, sub: x.number + (x.client_says_paid_at ? " · client says it is paid: check the bank" : ""), amount: x.amount_pence, pane: "billing" })],
  accepted: ["Quotes accepted", `SELECT q.id, q.client_id, q.name, (SELECT client_no FROM clients WHERE id = q.client_id) AS client_no, q.accepted_at AS at, q.fee_pence AS amount_pence, q.number, q.service FROM quotes q WHERE COALESCE(q.kind,'quote') != 'invite' AND q.accepted_at IS NOT NULL AND q.status IN ('accepted','invoiced')`,
    x => ({ title: x.service, sub: x.number, amount: x.amount_pence, pane: "billing" })],
  docs: ["Documents from clients", `SELECT d.id, d.client_id, c.name, c.client_no, d.created_at AS at, d.title, d.filename, CASE WHEN ${NEW_DOC} THEN 1 ELSE 0 END AS fresh FROM documents d JOIN clients c ON c.id = d.client_id WHERE d.uploaded_by = 'client' AND d.category NOT LIKE 'kyc%'`,
    x => ({ title: x.title || x.filename, sub: x.filename, fresh: !!x.fresh, pane: "docs", file: x.id })],
  approvals: ["Waiting for the client to approve", `SELECT d.id, d.client_id, c.name, c.client_no, d.created_at AS at, d.title, d.filename FROM documents d JOIN clients c ON c.id = d.client_id WHERE d.needs_approval = 1 AND d.approved_at IS NULL AND COALESCE(d.change_requested,0) = 0`,
    x => ({ title: x.title, sub: "Sent for approval", pane: "docs" })],
};
export async function homeList(env, what) {
  await ensureActivity(env);
  if (what === "kyc") return { title: "ID checks", items: (await kycList(env)).map(k => ({ client_id: k.client_id, name: k.name, client_no: k.client_no, at: k.at, title: k.state, state: k.state, review: !!k.review, sub: k.how + " · " + k.sub, pane: "overview" })) };
  if (what === "activity") return { title: "Recent activity", items: (await events(env)).slice(0, 400).map(e => ({ client_id: e.client_id, name: e.name, client_no: e.client_no, at: e.at, title: e.text, sub: [e.by, e.service].filter(Boolean).join(" · "), kind: e.kind })) };
  const l = LISTS[what]; if (!l) return null;
  const rows = (await env.DB.prepare(l[1] + " ORDER BY at DESC LIMIT 500").all()).results;
  return { title: l[0], items: rows.map(x => ({ client_id: x.client_id, name: x.name, client_no: x.client_no, at: x.at, ...l[2](x) })) };
}
// the clients with the latest activity, each with their own last few lines (the page puts them under one name)
export const whose = e => (e.client_id ? "c" + e.client_id : "n" + (e.name || ""));
function byClient(ev, clients, lines) {
  const n = new Map(); return ev.filter(e => { const k = whose(e); if (!n.has(k)) { if (n.size >= clients) return false; n.set(k, 0); } n.set(k, n.get(k) + 1); return n.get(k) <= lines; });
}
export async function home(env, jobs) {
  await ensureActivity(env);
  const one = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).first()) || {}; } catch (e) { console.log("home", e && e.message); return {}; } };
  const day = ukDay(), next = ukDay(1), week = new Date(Date.now() - 7 * 864e5).toISOString();
  const [enq, qs, qa, pay, due, pend, msg, docs, appr, orders, late, refused, todo, ev, kyc] = await Promise.all([
    one("SELECT COUNT(*) AS n FROM enquiries WHERE form_at >= ? AND form_at < ? AND COALESCE(status,'') != 'Not a lead'", day, next),
    one("SELECT COUNT(*) AS n, COALESCE(SUM(fee_pence),0) AS p FROM quotes WHERE COALESCE(kind,'quote') != 'invite' AND status NOT IN ('withdrawn','replaced') AND created_at >= ? AND created_at < ?", day, next),
    one("SELECT COUNT(*) AS n, COALESCE(SUM(fee_pence),0) AS p FROM quotes WHERE COALESCE(kind,'quote') != 'invite' AND status IN ('accepted','invoiced') AND accepted_at >= ? AND accepted_at < ?", day, next),
    one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_pence),0) AS p FROM invoices WHERE status = 'paid' AND paid_at >= ? AND paid_at < ?", day, next),
    one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_pence),0) AS p FROM invoices WHERE status = 'unpaid'"),
    one("SELECT COUNT(*) AS n, COALESCE(SUM(fee_pence),0) AS p FROM quotes WHERE COALESCE(kind,'quote') != 'invite' AND status IN ('sent','viewed')"),
    one("SELECT COUNT(*) AS n, COUNT(DISTINCT client_id) AS c FROM client_messages WHERE side = 'client' AND read_at IS NULL"),
    one("SELECT COUNT(*) AS n, COUNT(DISTINCT d.client_id) AS c FROM documents d WHERE " + NEW_DOC),
    one("SELECT COUNT(*) AS n FROM documents WHERE needs_approval = 1 AND approved_at IS NULL AND COALESCE(change_requested,0) = 0"),
    one("SELECT COUNT(*) AS n FROM orders WHERE status = 'New'"),
    one("SELECT COUNT(*) AS n, COALESCE(SUM(amount_pence),0) AS p FROM invoices WHERE status = 'unpaid' AND created_at < ?", week),
    env.DB.prepare("SELECT a.at, a.detail FROM audit a WHERE a.action = 'card_refused' AND a.at >= ? ORDER BY a.id DESC LIMIT 20").bind(week).all().then(r => r.results).catch(() => []),
    todoList(env), events(env), kycList(env),
  ]);
  // new enquiries from everywhere (website, both mailboxes, WhatsApp and the rest): the same records the CRM opens. A form that arrived a moment ago is counted before the CRM has it.
  let newEnq = { n: enq.n || 0, from: enq.n ? [["Website", enq.n]] : [] };
  try {
    const rows = (await env.DB.prepare("SELECT source, COUNT(*) AS n FROM crm_leads WHERE created_at >= ? AND created_at < ? AND merged_into IS NULL AND test = 0 AND stage != 'Spam / Irrelevant' GROUP BY source").bind(day, next).all()).results;
    const just = (await one("SELECT COUNT(*) AS n FROM enquiries e WHERE form_at >= ? AND form_at < ? AND COALESCE(status,'') != 'Not a lead' AND NOT EXISTS (SELECT 1 FROM crm_leads l WHERE l.email = e.email)", day, next)).n || 0;
    const by = {}; for (const r of rows) { const k = /Gmail$/.test(r.source) ? "Email" : r.source; by[k] = (by[k] || 0) + r.n; } if (just) by.Website = (by.Website || 0) + just;
    newEnq = { n: Object.values(by).reduce((t, v) => t + v, 0), from: Object.entries(by).sort((a, b) => b[1] - a[1]) };
  } catch (e) { /* the CRM has not been opened yet: website forms only */ }
  const idTodo = todo.items.filter(x => ["id", "id_review"].includes(x.type)).length;
  const open = jobs.filter(j => j.stage !== "Done"), done = jobs.filter(j => j.stage === "Done" && s0(j.done_at) >= week.slice(0, 10));
  // things that need a person, beyond the To do list itself
  const need = [];
  const openInv = new Set(((await env.DB.prepare("SELECT number FROM invoices WHERE status = 'unpaid'").all()).results || []).map(i => i.number)), said = new Set();
  for (const r of refused) { const n = (s0(r.detail).match(/[A-Z]+-INV-\d+-\d+/) || [])[0]; if (!n || said.has(n) || !openInv.has(n)) continue; said.add(n); need.push({ type: "card", title: "Card refused for " + n, sub: cut(s0(r.detail).replace(/^\S+\s/, "").replace(/\s*(\([^)]*\))?\s*pi_\S+$/, ""), 140), at: r.at, go: "unpaid" }); }
  if (orders.n) need.push({ type: "order", title: orders.n + " new order" + (orders.n > 1 ? "s" : "") + " from the client portal", sub: "Send a quote", go: "tOrders" });
  if (late.n) need.push({ type: "unpaid", title: late.n + " invoice" + (late.n > 1 ? "s" : "") + " unpaid for more than 7 days", sub: gbp(late.p) + " in total", go: "unpaid" });
  const extra = async (f, title, go) => { try { const r = await f(); if (r && r.ok === false) need.push({ type: "system", title, sub: r.detail, go }); } catch (e) {} };
  await extra(async () => (await import("./backup.js")).backupHealth(env), "Backup needs attention", "tSettings");
  await extra(async () => { const s = (await (await import("./sync.js")).syncStatus(env)).filter(x => x.late); return s.length ? { ok: false, detail: s.map(x => x.mailbox).join(" and ") + ": new emails are not reaching the portal" } : null; }, "Email sync has stopped", "tEnquiries");
  return {
    now: nowIso(),
    figures: {
      enquiries: newEnq, quotes: { n: qs.n || 0, p: qs.p || 0 }, accepted: { n: qa.n || 0, p: qa.p || 0 }, payments: { n: pay.n || 0, p: pay.p || 0 },
      unpaid: { n: due.n || 0, p: due.p || 0 }, pending: { n: pend.n || 0, p: pend.p || 0 }, messages: { n: msg.n || 0, c: msg.c || 0 }, docs: { n: docs.n || 0, c: docs.c || 0 },
      kyc: Math.max(idTodo, kyc.filter(k => k.review).length), approvals: appr.n || 0, active: open.filter(j => !j.monthly).length, monthly: jobs.filter(j => j.monthly).length, done: done.length,
    },
    todo: todo.items, need, recent: byClient(ev, 8, 15).map(({ at, kind, side, by, text, client_id, name, client_no, service }) => ({ at, kind, side, by, text, client_id, name, client_no, service })),
  };
}
