// Jobs: every paid client invoice is one job, with everything needed to track it in one place:
// what was ordered and paid, what we must deliver, which documents are in or still missing,
// the draft sent for approval, the work line (status, deadline) and the next thing to do.
// Work lines are tied to their job by services.invoice_id (filled in here for older lines).
import { gbp } from "./portal.js";
import { yearlyKind, saDeadline } from "./tracking.js";

export async function ensureJobMeta(env) {
  try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS job_meta (invoice_id INTEGER PRIMARY KEY, promise_date TEXT, updated_by TEXT, updated_at TEXT)").run(); } catch (e) {}
  for (const col of ["docs_reminded_at TEXT", "docs_reminded_n INTEGER NOT NULL DEFAULT 0"]) { try { await env.DB.prepare("ALTER TABLE job_meta ADD COLUMN " + col).run(); } catch (e) { /* already there */ } }
}
// from a quote's scope keep what was bought; leave out process notes ("After acceptance we will…", totals, VAT notes)
export function cleanScope(scope) {
  return String(scope || "").split(/\n+/).map(x => x.trim()).filter(x => x && !/^(after|once|then|scope is|total|registration work|work (begins|starts)|we will|please|payment|note)/i.test(x) && !/no vat (is )?charged/i.test(x)).join("\n");
}
// Each order's line items ("What we deliver") are tracked as separate tasks that are ticked off one by one.
// The job only counts as Done when every task (and every work line) is finished.
export async function ensureJobTasks(env) {
  try { await env.DB.prepare("CREATE TABLE IF NOT EXISTS job_tasks (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id INTEGER NOT NULL, label TEXT NOT NULL, done_at TEXT, done_by TEXT, sort INTEGER NOT NULL DEFAULT 0, created_at TEXT)").run(); } catch (e) {}
  try { await env.DB.prepare("CREATE INDEX IF NOT EXISTS job_tasks_inv ON job_tasks (invoice_id)").run(); } catch (e) {}
  try { await env.DB.prepare("ALTER TABLE job_meta ADD COLUMN tasks_seeded INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* already there */ }
}
// one task per line of the order's scope; prices and bullets are dropped ("VAT registration: £100" -> "VAT registration")
// Lines of a quote's scope that are notes, headings, prices or payment terms rather than work to do
const NOT_A_TASK = [
  /:$/,                                             // headings such as "Included:" or "...covering:"
  /^(total|subtotal)\b/i, /^replaces? /i, /^this quotation/i, /quotation covers/i,
  /^not included\b/i, /^excluded\b/i, /^client:/i, /^fees? (are|is)\b/i, /\bnot vat registered\b/i, /\bno vat is added\b/i,
  /\bdirect debit\b/i, /^£/, /\bdue on \d/i, /\b(government|filing) fee\b/i, /\bat cost\b/i, /professional fee$/i,
  /^one-off engagement\b/i, /no ongoing (accountancy )?(service|work)/i, /have already been prepared/i,
  /^(from|until|to)\b.*\d{4}/i, /^(\d{1,2} )?[a-z]+ \d{4} (to|onwards)\b/i, /^[A-Z0-9 &'.,()-]+\(company number \d+\)\.?$/,
  /handled only through the secure/i, /are covered for one financial year/i,
];
export function scopeTasks(scope) {
  const seen = new Set();
  return cleanScope(scope).split("\n")
    .map(x => x.replace(/^[-•*\d.)\s]+/, "").replace(/\s*[:–—-]?\s*£\s?[\d,]+(\.\d{2})?\s*(\+\s*VAT|inc(l\.?|luding)? VAT)?\.?$/i, "").trim())
    .filter(x => x && x.length <= 150 && !NOT_A_TASK.some(r => r.test(x)))
    .filter(x => { const k = x.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(); if (seen.has(k)) return false; seen.add(k); return true; });
}
// Work was marked Completed, but items of the order are not ticked: the job would stay open. Returns them so that staff are asked, or null.
export async function unticked(env, serviceId) {
  try {
    const sv = await env.DB.prepare("SELECT invoice_id FROM services WHERE id = ?").bind(serviceId).first(); if (!sv || !sv.invoice_id) return null;
    if (await env.DB.prepare("SELECT 1 FROM services WHERE invoice_id = ? AND status != 'Completed'").bind(sv.invoice_id).first()) return null;
    const t = (await env.DB.prepare("SELECT label FROM job_tasks WHERE invoice_id = ? AND done_at IS NULL ORDER BY sort, id").bind(sv.invoice_id).all()).results;
    return t.length ? { job: sv.invoice_id, items: t.map(x => x.label) } : null;
  } catch (e) { return null; }
}
export const JOB_STAGES = ["Waiting for documents", "Working on it", "Draft with client", "Approved – to file", "Submitted", "Done"];

let ready = false;
export async function ensure(env) {
  if (ready) return;
  for (const col of ["invoice_id INTEGER", "due_date TEXT", "due_label TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE services ADD COLUMN " + col).run(); } catch (e) { /* already there */ }
  }
  ready = true;
}
const days = (a, b = Date.now()) => Math.floor((b - Date.parse(a)) / 86400000);
const norm = s => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// opts.clientId: only that client's jobs (used for the tracker in their portal)
export async function listJobs(env, opts = {}) {
  await ensure(env);
  try { const { ensureClientNumbers, ensureDocExtras } = await import("./portal.js"); await ensureClientNumbers(env); await ensureDocExtras(env); } catch (e) {}
  try { const { ensureEnquirySchema } = await import("./enquiries.js"); await ensureEnquirySchema(env); } catch (e) {}
  const q = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).all()).results; } catch (e) { console.log("jobs", e && e.message); return []; } };
  // "(@)" becomes the list of values, at most 90 at a time (D1 allows 100 values per query)
  const qin = async (sql, vals) => { const out = []; for (let i = 0; i < vals.length; i += 90) { const part = vals.slice(i, i + 90); out.push(...await q(sql.replace("(@)", "(" + part.map(() => "?").join(",") + ")"), ...part)); } return out; };
  const only = Number(opts.clientId) || 0;
  const invs = await q(`SELECT i.*, c.name, c.client_no, c.company, c.email, c.phone, e.service AS e_service, e.period AS e_period, e.scope, e.status AS letter, e.signed_at
    FROM invoices i JOIN clients c ON c.id = i.client_id LEFT JOIN engagements e ON e.id = i.engagement_id
    WHERE i.status = 'paid' ${only ? "AND i.client_id = " + only : ""} ORDER BY i.paid_at DESC LIMIT 400`);
  if (!invs.length) return { items: [], stages: JOB_STAGES, counts: {}, pipeline: only ? null : await pipeline(env, []) };
  const ids = [...new Set(invs.map(i => i.client_id))];
  const services = await qin(`SELECT * FROM services WHERE client_id IN (@) ORDER BY id`, ids);
  const checklist = await qin(`SELECT * FROM checklist WHERE client_id IN (@) ORDER BY id`, ids);
  const drafts = await qin(`SELECT id, client_id, title, created_at, approved_at, approved_name, COALESCE(change_requested,0) AS change_requested, client_reply FROM documents WHERE needs_approval = 1 AND client_id IN (@) ORDER BY id`, ids);
  const uploads = await qin(`SELECT client_id, COUNT(*) AS n, MAX(created_at) AS last FROM documents WHERE uploaded_by = 'client' AND client_id IN (@) GROUP BY client_id`, ids);
  const upBy = new Map(uploads.map(u => [u.client_id, u]));
  const nums = invs.map(i => i.number);
  const quotes = await qin(`SELECT number, invoice_number, created_at, viewed_at, accepted_at, deliver_days, due_date FROM quotes WHERE invoice_number IN (@)`, nums);
  const qBy = new Map(quotes.map(x => [x.invoice_number, x]));
  const emails = [...new Set(invs.map(i => String(i.email).toLowerCase()))];
  const enqs = await qin(`SELECT email, form_at, created_at, call_at FROM enquiries WHERE lower(email) IN (@)`, emails);
  const eBy = new Map(enqs.map(x => [String(x.email).toLowerCase(), x]));
  await ensureJobMeta(env);
  const meta = new Map((await q("SELECT * FROM job_meta")).map(m => [m.invoice_id, m]));
  // ongoing monthly clients: the same mark as "Order is: Monthly" on the Orders tab (kept by agreement, or by invoice when there is none)
  const monthly = new Set((await q("SELECT src, src_id FROM order_track WHERE state = 'Monthly' AND src IN ('eng','inv')")).map(t => t.src + ":" + t.src_id));
  await ensureJobTasks(env);
  let tasks = await qin(`SELECT * FROM job_tasks WHERE invoice_id IN (@) ORDER BY sort, id`, invs.map(i => i.id));

  // tie older work lines to their invoice: same client, same service name, closest in time, not taken yet
  const taken = new Set(services.filter(s => s.invoice_id).map(s => s.id));
  const links = [];
  for (const i of [...invs].reverse()) {
    if (services.some(s => s.invoice_id === i.id)) continue;
    const want = norm(i.e_service || i.description.split(" · ")[0].split(" — ")[0]);
    const cand = services.filter(s => s.client_id === i.client_id && !taken.has(s.id) && (norm(s.service) === want || norm(s.service).startsWith(want) || want.startsWith(norm(s.service))))
      .filter(s => !i.e_period || !s.period || norm(s.period) === norm(i.e_period) || norm(s.period).includes(norm(i.e_period)) || norm(i.e_period).includes(norm(s.period)))
      .sort((a, b) => Math.abs(Date.parse(a.created_at) - Date.parse(i.paid_at || i.created_at)) - Math.abs(Date.parse(b.created_at) - Date.parse(i.paid_at || i.created_at)));
    // an agreement covering two years has two lines: take all lines made for it
    const pick = i.engagement_id ? cand.filter(s => Math.abs(Date.parse(s.created_at) - Date.parse((cand[0] || s).created_at)) < 120000) : cand.slice(0, 1);
    for (const s of pick) { s.invoice_id = i.id; taken.add(s.id); links.push(env.DB.prepare("UPDATE services SET invoice_id = ? WHERE id = ? AND invoice_id IS NULL").bind(i.id, s.id)); }
  }
  if (links.length) { try { await env.DB.batch(links); } catch (e) { console.log("jobs link", e && e.message); } }

  // first time we see an order with two or more line items, make one task per item.
  // Orders that were already finished get their tasks ticked straight away, so nothing reopens.
  const seed = [], seededIds = [], now = new Date().toISOString();
  for (const i of invs) {
    const m = meta.get(i.id);
    if ((m && m.tasks_seeded) || tasks.some(t => t.invoice_id === i.id)) continue;
    const labels = scopeTasks(i.scope);
    seededIds.push(i.id);
    if (labels.length < 2) continue;
    const work = services.filter(s => s.invoice_id === i.id);
    const finished = work.length > 0 && work.every(s => ["Completed", "Submitted"].includes(s.status));
    const at = finished ? (work.map(s => s.completed_date || s.updated_at).filter(Boolean).sort().pop() || now) : null;
    labels.forEach((l, n) => seed.push(env.DB.prepare("INSERT INTO job_tasks (invoice_id, label, done_at, done_by, sort, created_at) VALUES (?, ?, ?, ?, ?, ?)").bind(i.id, l, at, at ? "auto (job was already done)" : null, n, now)));
  }
  if (seededIds.length) {
    for (const id of seededIds) seed.push(env.DB.prepare("INSERT INTO job_meta (invoice_id, tasks_seeded, updated_at) VALUES (?, 1, ?) ON CONFLICT(invoice_id) DO UPDATE SET tasks_seeded = 1").bind(id, now));
    try { await env.DB.batch(seed); } catch (e) { console.log("jobs tasks seed", e && e.message); }
    tasks = await qin(`SELECT * FROM job_tasks WHERE invoice_id IN (@) ORDER BY sort, id`, invs.map(i => i.id));
  }

  const items = invs.map(i => {
    const work = services.filter(s => s.invoice_id === i.id);
    const docs = checklist.filter(c => c.invoice_id === i.id || (i.engagement_id && !c.invoice_id ? c.engagement_id === i.engagement_id : false));
    const missing = docs.filter(c => !c.done_at).map(c => c.label), got = docs.filter(c => c.done_at).map(c => c.label);
    const since = i.paid_at || i.created_at;
    const myDrafts = drafts.filter(d => d.client_id === i.client_id && d.created_at >= since.slice(0, 10));
    const draft = myDrafts[myDrafts.length - 1] || null;
    const myTasks = tasks.filter(t => t.invoice_id === i.id);
    const openTasks = myTasks.filter(t => !t.done_at);
    const workDone = work.length > 0 && work.every(s => ["Completed", "Submitted"].includes(s.status));
    const allDone = myTasks.length ? !openTasks.length && (!work.length || workDone) : workDone;
    let stage;
    const filed = work.filter(s => ["Completed", "Submitted"].includes(s.status));
    if (allDone) stage = "Done";
    // filed with HMRC / Companies House (work marked Submitted) but tasks of the job are still open
    else if (filed.length) stage = "Submitted";
    else if (draft && draft.approved_at) stage = "Approved – to file";
    else if (draft) stage = "Draft with client";
    else if (missing.length) stage = "Waiting for documents";
    else stage = "Working on it";
    // Self Assessment with no date set: the usual 31 January is only a suggestion (due_auto) until a person confirms it. See deadlines.js.
    const service = i.e_service || i.description.split(" · ")[0].split(" — ")[0], setDue = work.map(s => s.due_date).filter(Boolean).sort()[0] || null;
    const autoDue = !setDue && yearlyKind(service) === "sa" ? saDeadline(i.e_period, ...work.map(s => s.period), i.description) : null;
    const due = setDue || autoDue;
    const doneAt = allDone ? work.map(s => s.completed_date || s.updated_at).concat(myTasks.map(t => t.done_at)).filter(Boolean).sort().pop() : null;
    const next = stage === "Done" ? "Nothing – finished" + (doneAt ? " on " + String(doneAt).slice(0, 10) : "")
      : stage === "Submitted" ? "Filed" + (filed.length < work.length ? " (" + filed.length + " of " + work.length + " work lines)" : "") + (openTasks.length ? " – still to do (" + openTasks.length + " of " + myTasks.length + "): " + openTasks.map(t => t.label).join(", ") : " – mark the remaining work Completed")
      : stage === "Approved – to file" ? `Client approved the draft${draft.approved_name ? " (" + draft.approved_name + ")" : ""}: file it and mark the work Submitted`
      : stage === "Draft with client" ? (draft.change_requested ? "Client asked for changes: " + String(draft.client_reply || "see their message").slice(0, 140) : `Waiting for the client to approve "${draft.title}" (sent ${days(draft.created_at)} days ago)`)
      : stage === "Waiting for documents" ? "Waiting for the client to upload: " + missing.join(", ")
      : openTasks.length && (workDone || myTasks.length > openTasks.length) ? "Still to do (" + openTasks.length + " of " + myTasks.length + "): " + openTasks.map(t => t.label).join(", ")
      : work.length || myTasks.length ? "Prepare the work and send the draft for approval" : "Add a work line for this job (Work tab) so it can be tracked";
    // dates: from the first enquiry to done
    const qt = qBy.get(i.number) || null, en = eBy.get(String(i.email).toLowerCase()) || null;
    const docsIn = docs.length && !missing.length ? docs.map(c => c.done_at).sort().pop() : null;
    const tl = [
      en && en.form_at && ["Enquiry form received", en.form_at],
      en && en.call_at && ["Call", en.call_at],
      qt && ["Quote sent (" + qt.number + ")", qt.created_at],
      qt && qt.viewed_at && ["Quote opened", qt.viewed_at],
      qt && qt.accepted_at && ["Quote accepted", qt.accepted_at],
      i.signed_at && ["Engagement letter signed", i.signed_at],
      ["Paid " + gbp(i.amount_pence), since],
      docs.length && (docsIn ? ["All documents received", docsIn] : ["Documents: " + got.length + " of " + docs.length + " received", null]),
      draft && ["Draft sent: " + draft.title, draft.created_at],
      draft && draft.approved_at && ["Draft approved by client", draft.approved_at],
      doneAt && ["Done", doneAt],
    ].filter(Boolean).map(([what, at]) => ({ what, at })).sort((a, b) => (a.at ? 0 : 1) - (b.at ? 0 : 1) || String(a.at).localeCompare(String(b.at)));
    // what we promised: a date set by hand, else N working days from when we had everything (quote)
    const m = meta.get(i.id);
    let promise = m && m.promise_date ? m.promise_date : null, promiseHow = promise ? "set by hand" : null;
    if (!promise && qt && qt.deliver_days) {
      const start = docs.length ? docsIn : since;
      if (start) { promise = addWorkdays(start, qt.deliver_days); promiseHow = qt.deliver_days + " working days from " + (docs.length ? "all documents in" : "payment"); }
      else promiseHow = qt.deliver_days + " working days once all documents are in";
    }
    const promiseLeft = promise ? -days(promise + "T23:59:59Z") : null;
    return {
      timeline: tl, deliver_days: qt ? qt.deliver_days : null, promise_date: promise, promise_how: promiseHow, promise_left: promiseLeft,
      took_days: doneAt ? days(since, Date.parse(doneAt)) : null,
      id: i.id, invoice: i.number, client_id: i.client_id, client_no: i.client_no, client: i.name, company: i.company, email: i.email, phone: i.phone,
      service: i.e_service || i.description.split(" · ")[0].split(" — ")[0], period: i.e_period || (work[0] && work[0].period) || null,
      description: i.description, scope: cleanScope(i.scope) || null,
      docs_reminded_at: m && m.docs_reminded_at || null, docs_reminded_n: m && m.docs_reminded_n || 0, amount_pence: i.amount_pence, amount: gbp(i.amount_pence), paid_at: since, paid_method: i.paid_method,
      letter: i.letter || null, signed_at: i.signed_at || null, days_since_paid: days(since),
      docs_needed: docs.length, docs_missing: missing, docs_received: got, docs_items: docs.map(c => ({ id: c.id, label: c.label, done_at: c.done_at, answer: c.answer || null, document_id: c.document_id || null })), client_uploads: (upBy.get(i.client_id) || {}).n || 0,
      draft: draft ? { title: draft.title, sent: draft.created_at, approved_at: draft.approved_at, changes: !!draft.change_requested } : null,
      tasks: myTasks.map(t => ({ id: t.id, label: t.label, done_at: t.done_at, done_by: t.done_by })), tasks_open: openTasks.length,
      work: work.map(s => ({ id: s.id, service: s.service, period: s.period, status: s.status, due_date: s.due_date, due_label: s.due_label, completed_date: s.completed_date })),
      due_date: due, due_auto: !!autoDue, days_left: setDue ? -days(due + "T23:59:59Z") : null, done_at: doneAt,
      stage, step: JOB_STAGES.indexOf(stage), next, monthly: monthly.has(i.engagement_id ? "eng:" + i.engagement_id : "inv:" + i.id),
    };
  });
  const counts = Object.fromEntries(JOB_STAGES.map(s => [s, items.filter(x => x.stage === s && (!x.monthly || s === "Done")).length]));
  return { items, stages: JOB_STAGES, counts, pipeline: only ? null : await pipeline(env, items) };
}

// The whole funnel in numbers, for this month and for all time:
// enquiries -> calls -> quotes sent -> accepted -> paid -> done, plus money in.
async function pipeline(env, jobs) {
  const month = new Date().toISOString().slice(0, 7);
  const one = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).first()) || {}; } catch (e) { return {}; } };
  const enq = await one(`SELECT COUNT(*) AS all_n, SUM(CASE WHEN substr(COALESCE(form_at, created_at),1,7) = ? THEN 1 ELSE 0 END) AS m_n,
      SUM(CASE WHEN status IN ('New') THEN 1 ELSE 0 END) AS open_n, SUM(CASE WHEN call_at IS NOT NULL THEN 1 ELSE 0 END) AS calls,
      SUM(CASE WHEN call_at IS NOT NULL AND substr(COALESCE(call_booked_at, call_at),1,7) = ? THEN 1 ELSE 0 END) AS m_calls
    FROM enquiries WHERE COALESCE(status,'') NOT IN ('Not a lead')`, month, month);
  const qt = await one(`SELECT COUNT(*) AS sent, SUM(CASE WHEN substr(created_at,1,7) = ? THEN 1 ELSE 0 END) AS m_sent,
      SUM(CASE WHEN status IN ('sent','viewed') THEN 1 ELSE 0 END) AS waiting, SUM(CASE WHEN status = 'viewed' THEN 1 ELSE 0 END) AS viewed,
      SUM(CASE WHEN status IN ('accepted','invoiced') THEN 1 ELSE 0 END) AS accepted, SUM(CASE WHEN status IN ('accepted','invoiced') AND substr(COALESCE(accepted_at, created_at),1,7) = ? THEN 1 ELSE 0 END) AS m_accepted,
      SUM(CASE WHEN status IN ('expired','declined') THEN 1 ELSE 0 END) AS lost
    FROM quotes WHERE COALESCE(kind,'quote') != 'invite' AND status NOT IN ('withdrawn','replaced')`, month, month);
  const paidM = jobs.filter(j => String(j.paid_at).slice(0, 7) === month);
  const undone = jobs.filter(j => j.stage !== "Done"), open = undone.filter(j => !j.monthly); // overdue and due soon still count monthly clients
  return {
    month,
    enquiries: { all: enq.all_n || 0, month: enq.m_n || 0, new: enq.open_n || 0, calls: enq.calls || 0, month_calls: enq.m_calls || 0 },
    quotes: { all: qt.sent || 0, month: qt.m_sent || 0, waiting: qt.waiting || 0, viewed: qt.viewed || 0, accepted: qt.accepted || 0, month_accepted: qt.m_accepted || 0, lost: qt.lost || 0 },
    paid: { all: jobs.length, month: paidM.length, money_all: jobs.reduce((t, j) => t + j.amount_pence, 0), money_month: paidM.reduce((t, j) => t + j.amount_pence, 0) },
    open: { all: open.length, monthly: jobs.filter(j => j.monthly).length, late: undone.filter(j => j.days_left != null && j.days_left < 0).length, soon: undone.filter(j => j.days_left != null && j.days_left >= 0 && j.days_left <= 14).length },
    done: { all: jobs.length - undone.length, month: jobs.filter(j => j.stage === "Done" && String(j.done_at || "").slice(0, 7) === month).length },
  };
}

function addWorkdays(iso, n) {
  const d = new Date(String(iso).slice(0, 10) + "T12:00:00Z");
  while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) n--; }
  return d.toISOString().slice(0, 10);
}
