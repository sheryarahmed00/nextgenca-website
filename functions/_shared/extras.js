// Ratings after finished work, the morning summary for staff, search across everything, and the daily automation hooks.
import { nowIso, cleanText, getSettings, gbp, audit, smartChecklist, ensureSchema } from "./portal.js";
import { pushToStaff } from "./push.js";
import { ensureEnquirySchema, waitingSince } from "./enquiries.js";

// Jobs other modules want run once a day (after 8am UK), e.g. automatic quote follow-ups. fn(env, request)
export const daily = [];
export async function runDaily(env, request) {
  for (const fn of daily) { try { await fn(env, request); } catch (e) { console.log("daily job failed", e && e.message); } }
  try { await maybeSendDigest(env); } catch (e) { console.log("digest failed", e && e.message); }
}

// ---------- ratings ----------
export const DEFAULT_REVIEW_URL = "https://search.google.com/local/writereview?placeid=ChIJ_34N8yG9cmMRVXXYoipQY3Y"; // NextGen Chartered Accountant, Runham Close, Luton
let fbReady = false;
export async function ensureFeedback(env) {
  if (fbReady) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, service_id INTEGER NOT NULL UNIQUE, stars INTEGER NOT NULL, comment TEXT, created_at TEXT NOT NULL)").run();
  fbReady = true;
}
// For the client's portal: finished work (last 90 days) not rated yet, and what they already rated.
// one rating covers all work finished before it, and nobody is asked twice within two weeks
export async function feedbackFor(env, clientId) {
  await ensureFeedback(env);
  const since = new Date(Date.now() - 90 * 864e5).toISOString();
  const ask = (await env.DB.prepare("SELECT s.id, s.service, s.period FROM services s WHERE s.client_id = ? AND s.status = 'Completed' AND COALESCE(s.updated_at, s.created_at) >= ? AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.service_id = s.id) AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.client_id = s.client_id AND (f.created_at >= COALESCE(s.updated_at, s.created_at) OR f.created_at >= ?)) ORDER BY s.id DESC LIMIT 1").bind(clientId, since, new Date(Date.now() - 14 * 864e5).toISOString()).all()).results;
  const st = await getSettings(env);
  return { ask, review_url: st.google_review_url || DEFAULT_REVIEW_URL };
}
export async function saveFeedback(env, request, s, b) {
  await ensureFeedback(env);
  const stars = Math.round(Number(b.stars));
  if (!(stars >= 1 && stars <= 5)) return { error: "Please choose 1 to 5 stars." };
  const sv = await env.DB.prepare("SELECT s.id, s.service, c.name FROM services s JOIN clients c ON c.id = s.client_id WHERE s.id = ? AND s.client_id = ? AND s.status = 'Completed'").bind(Number(b.service_id), s.client_id).first();
  if (!sv) return { error: "This work cannot be rated." };
  const comment = cleanText(b.comment, 1000) || null;
  const r = await env.DB.prepare("INSERT INTO feedback (client_id, service_id, stars, comment, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(service_id) DO NOTHING").bind(s.client_id, sv.id, stars, comment, nowIso()).run();
  if (!(r.meta && r.meta.changes)) return { error: "You have already rated this. Thank you." };
  await audit(env, request, s.email, "feedback", `${sv.service} ${stars}/5`);
  await pushToStaff(env, { title: `${sv.name} rated ${sv.service}: ${"★".repeat(stars)}${"☆".repeat(5 - stars)}`, body: comment || "No comment.", url: "/portal-admin" });
  const st = await getSettings(env);
  return { ok: true, stars, review_url: st.google_review_url || DEFAULT_REVIEW_URL };
}

// ---------- morning summary ----------
const ukDay = d => new Date(d).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
export async function buildDigest(env) {
  const q = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).all()).results; } catch (e) { return []; } };
  const today = ukDay(Date.now()), in14 = ukDay(Date.now() + 14 * 864e5);
  let calls = [], waiting = 0;
  try {
    await ensureEnquirySchema(env);
    const enq = await q("SELECT * FROM enquiries WHERE status NOT IN ('Lost', 'Not a lead', 'Completed')");
    calls = enq.filter(e => e.call_at && ukDay(e.call_at) === today && !(e.call_result_for === e.call_at && e.call_result === "cancelled"))
      .sort((a, b) => a.call_at.localeCompare(b.call_at))
      .map(e => ({ name: e.name || e.email, time: new Date(e.call_at).toLocaleTimeString("en-GB", { timeZone: "Europe/London", hour: "numeric", minute: "2-digit", hour12: true }), with: e.call_with || null }));
    waiting = enq.filter(e => { const w = waitingSince(e); return w && e.nag_off !== w.at; }).length;
  } catch (e) {}
  const deadlines = (await q("SELECT s.service, s.due_date, c.name FROM services s JOIN clients c ON c.id = s.client_id WHERE s.due_date IS NOT NULL AND s.due_date <= ? AND s.status NOT IN ('Completed', 'Submitted') ORDER BY s.due_date LIMIT 10", in14))
    .map(d => ({ name: d.name, service: d.service, due: d.due_date, overdue: d.due_date < today }));
  const unpaid = (await q("SELECT COUNT(*) AS n, COALESCE(SUM(amount_pence), 0) AS p FROM invoices WHERE status = 'unpaid'"))[0] || { n: 0, p: 0 };
  const one = async sql => ((await q(sql))[0] || { n: 0 }).n;
  const d = {
    date: today, calls, waiting, deadlines, unpaid: { n: unpaid.n, pence: unpaid.p },
    drafts: await one("SELECT COUNT(*) AS n FROM documents WHERE needs_approval = 1 AND approved_at IS NULL AND COALESCE(change_requested, 0) = 0"),
    chats: await one("SELECT COUNT(DISTINCT client_id) AS n FROM client_messages WHERE side = 'client' AND read_at IS NULL"),
    quotes: await one("SELECT COUNT(*) AS n FROM quotes WHERE status IN ('sent', 'viewed')"),
    docs: await one("SELECT COUNT(DISTINCT ch.client_id) AS n FROM checklist ch JOIN clients c ON c.id = ch.client_id WHERE ch.done_at IS NULL AND c.active = 1 AND c.stage = 'active'"),
    review: await one("SELECT COUNT(*) AS n FROM clients WHERE stage = 'review'"),
  };
  const s = (n, a, b) => n + " " + (n === 1 ? a : b);
  d.lines = [
    calls.length ? { tab: "tEnquiries", text: s(calls.length, "call", "calls") + " today: " + calls.map(c => c.time + " " + c.name).join(", ") } : null,
    waiting ? { tab: "tEnquiries", text: s(waiting, "enquiry is", "enquiries are") + " waiting for our reply" } : null,
    d.chats ? { tab: "tChats", text: s(d.chats, "client has", "clients have") + " unread chat messages" } : null,
    d.review ? { tab: "tSignups", text: s(d.review, "sign-up", "sign-ups") + " to check" } : null,
    deadlines.length ? { tab: "tJobs", text: s(deadlines.length, "deadline", "deadlines") + " in the next 14 days: " + deadlines.slice(0, 4).map(x => x.name + " – " + x.service + " (" + (x.overdue ? "OVERDUE " : "") + new Date(x.due + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short" }) + ")").join("; ") } : null,
    d.unpaid.n ? { tab: "tOrders", text: s(d.unpaid.n, "unpaid invoice", "unpaid invoices") + ", " + gbp(d.unpaid.pence) + " to collect" } : null,
    d.quotes ? { tab: "tQuotes", text: s(d.quotes, "quote", "quotes") + " not accepted yet" } : null,
    d.drafts ? { tab: "tJobs", text: s(d.drafts, "draft is", "drafts are") + " waiting for the client's approval" } : null,
    d.docs ? { tab: "tJobs", text: s(d.docs, "client still owes", "clients still owe") + " us documents" } : null,
  ].filter(Boolean);
  return d;
}
export async function sendDigest(env) {
  const d = await buildDigest(env);
  const head = [d.calls.length ? d.calls.length + " call" + (d.calls.length === 1 ? "" : "s") : null, d.waiting ? d.waiting + " to reply" : null, d.chats ? d.chats + " chat" + (d.chats === 1 ? "" : "s") : null, d.deadlines.length ? d.deadlines.length + " deadline" + (d.deadlines.length === 1 ? "" : "s") : null].filter(Boolean);
  const n = await pushToStaff(env, { title: "Today" + (head.length ? ": " + head.join(" · ") : ": nothing urgent"), body: d.lines.length ? d.lines.map(l => l.text).join("\n").slice(0, 400) : "No calls, no one waiting and no deadlines close.", url: "/portal-admin?today=1", tag: "digest" });
  return { sent: n, digest: d };
}
async function maybeSendDigest(env) {
  const st = await getSettings(env);
  if (st.digest_on === "0") return;
  const today = ukDay(Date.now());
  if (st.digest_last_run === today) return;
  await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('digest_last_run', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(today).run();
  await sendDigest(env);
}

// ---------- search across clients, invoices, quotes and enquiries ----------
export async function searchAll(env, raw) {
  const term = String(raw || "").trim().slice(0, 60);
  if (term.length < 2) return [];
  const like = "%" + term.replace(/[\\%_]/g, "\\$&") + "%";
  const q = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).all()).results; } catch (e) { return []; } };
  const out = [];
  for (const c of await q("SELECT id, name, email, company, phone FROM clients WHERE name LIKE ?1 ESCAPE '\\' OR email LIKE ?1 ESCAPE '\\' OR company LIKE ?1 ESCAPE '\\' OR REPLACE(COALESCE(phone, ''), ' ', '') LIKE ?1 ESCAPE '\\' ORDER BY id DESC LIMIT 6", like))
    out.push({ type: "client", id: c.id, title: c.name, sub: [c.company, c.email, c.phone].filter(Boolean).join(" · ") });
  for (const i of await q("SELECT i.id, i.number, i.description, i.amount_pence, i.status, i.client_id, c.name FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.number LIKE ?1 ESCAPE '\\' OR i.description LIKE ?1 ESCAPE '\\' ORDER BY i.id DESC LIMIT 6", like))
    out.push({ type: "invoice", id: i.id, client_id: i.client_id, title: i.number + " · " + i.name, sub: [i.description, gbp(i.amount_pence), i.status].filter(Boolean).join(" · ") });
  for (const x of await q("SELECT id, number, name, email, service, fee_pence, status FROM quotes WHERE number LIKE ?1 ESCAPE '\\' OR name LIKE ?1 ESCAPE '\\' OR email LIKE ?1 ESCAPE '\\' OR company LIKE ?1 ESCAPE '\\' ORDER BY id DESC LIMIT 6", like))
    out.push({ type: "quote", id: x.id, title: x.number + " · " + x.name, sub: [x.service, gbp(x.fee_pence), x.status].filter(Boolean).join(" · ") });
  const en = term.match(/^e-?0*(\d+)$/i);
  for (const e of await q("SELECT id, name, email, phone, service, status FROM enquiries WHERE " + (en ? "id = ?2" : "name LIKE ?1 ESCAPE '\\' OR email LIKE ?1 ESCAPE '\\' OR REPLACE(COALESCE(phone, ''), ' ', '') LIKE ?1 ESCAPE '\\'") + " ORDER BY id DESC LIMIT 6", like, en ? Number(en[1]) : 0))
    out.push({ type: "enquiry", id: e.id, ref: "E-" + String(e.id).padStart(4, "0"), title: "E-" + String(e.id).padStart(4, "0") + " · " + (e.name || e.email), sub: [e.service, e.status, e.email].filter(Boolean).join(" · ") });
  return out;
}

// ---------- automation: a paid job with no open document list gets the standard list for its service ----------
export async function autoChecklistOnPaid(env, inv) {
  if ((await getSettings(env)).auto_checklist !== "1") return 0;
  await ensureSchema(env);
  const has = await env.DB.prepare("SELECT COUNT(*) AS n FROM checklist WHERE client_id = ? AND done_at IS NULL").bind(inv.client_id).first();
  if (has.n) return 0;
  let svs = []; try { svs = (await env.DB.prepare("SELECT service FROM services WHERE invoice_id = ?").bind(inv.id).all()).results.map(x => x.service); } catch (e) {}
  const labels = [...new Set((svs.length ? svs : [inv.description]).flatMap(sv => smartChecklist(String(sv || "").split(/[·(]/)[0].trim(), inv)))].slice(0, 30);
  if (labels.length) await env.DB.batch(labels.map(l => env.DB.prepare("INSERT INTO checklist (client_id, engagement_id, invoice_id, label, created_at) VALUES (?, ?, ?, ?, ?)").bind(inv.client_id, inv.engagement_id || null, inv.id, l, nowIso())));
  return labels.length;
}
