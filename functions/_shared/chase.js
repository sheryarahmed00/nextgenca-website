// Automatic chasers: polite emails to clients who still owe us something
//   - an agreement sent but not signed
//   - an invoice not paid (and no "I have paid" / proof sent)
//   - documents on their checklist not uploaded (once the agreement is signed and the invoice paid)
//   - a draft waiting for their approval
// Each item is chased 3, 7 and 14 days after it started (setting chase_days). All items for one client go in ONE email.
// After the last step staff get one email so they can call. Off until switched on in Settings (chase_on = "1").
// Runs once a day with the deadline reminders (started by the mailbox sync).
import { nowIso, sendEmail, audit, getSettings, gbp } from "./portal.js";

let ready = false;
export async function ensureChaseSchema(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS chase_log (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, item TEXT NOT NULL, step INTEGER NOT NULL, sent_at TEXT NOT NULL, UNIQUE(item, step))").run();
  try { await env.DB.prepare("ALTER TABLE clients ADD COLUMN no_chase INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* already there */ }
  ready = true;
}

export function chaseDays(st) {
  const d = String((st && st.chase_days) || "3,7,14").split(/[^0-9]+/).map(Number).filter(n => n > 0 && n <= 90);
  return [...new Set(d.length ? d : [3, 7, 14])].sort((a, b) => a - b);
}
const age = (iso, now) => Math.floor((now - Date.parse(iso)) / 86400000);

// Everything each active client still owes, with how old it is. Used by the run and by the admin preview.
export async function openItems(env, now = Date.now()) {
  await ensureChaseSchema(env);
  const q = async (sql, ...b) => { try { return (await env.DB.prepare(sql).bind(...b).all()).results; } catch (e) { return []; } };
  const clients = await q("SELECT id, name, email, no_chase FROM clients WHERE active = 1 AND stage = 'active'");
  const byId = new Map(clients.map(c => [c.id, Object.assign(c, { items: [] })]));
  const add = (cid, item, label, since) => { const c = byId.get(cid); if (c && since) c.items.push({ item, label, since, age: age(since, now) }); };
  for (const e of await q("SELECT id, client_id, service, period, created_at FROM engagements WHERE status = 'sent'"))
    add(e.client_id, "eng:" + e.id, `Sign your agreement for ${e.service}${e.period ? " (" + e.period + ")" : ""}`, e.created_at);
  const unpaid = await q("SELECT id, client_id, number, amount_pence, engagement_id, created_at FROM invoices WHERE status = 'unpaid' AND client_says_paid_at IS NULL");
  const sentEng = new Set((await q("SELECT id FROM engagements WHERE status = 'sent'")).map(x => x.id));
  for (const i of unpaid) if (!sentEng.has(i.engagement_id)) add(i.client_id, "inv:" + i.id, `Pay invoice ${i.number} (${gbp(i.amount_pence)})`, i.created_at);
  // documents: only once nothing is blocking them (agreement signed, invoice paid)
  const blocked = new Set(unpaid.map(i => i.client_id).concat((await q("SELECT client_id FROM engagements WHERE status = 'sent'")).map(x => x.client_id)));
  const todo = await q("SELECT ch.client_id, ch.label, ch.created_at, (SELECT paid_at FROM invoices i WHERE i.engagement_id = ch.engagement_id AND i.status = 'paid' ORDER BY i.id DESC LIMIT 1) AS paid_at FROM checklist ch WHERE ch.done_at IS NULL");
  const docs = new Map();
  for (const t of todo) {
    if (blocked.has(t.client_id)) continue;
    const since = [t.created_at, t.paid_at].filter(Boolean).sort().pop();
    const d = docs.get(t.client_id) || { labels: [], since };
    d.labels.push(t.label); if (since > d.since) d.since = since; docs.set(t.client_id, d);
  }
  for (const [cid, d] of docs) add(cid, "docs:" + cid + ":" + d.since.slice(0, 10), "Upload your documents: " + d.labels.join(", "), d.since);
  for (const d of await q("SELECT id, client_id, title, created_at FROM documents WHERE needs_approval = 1 AND approved_at IS NULL AND COALESCE(change_requested, 0) = 0"))
    add(d.client_id, "draft:" + d.id, `Check and approve: ${d.title}`, d.created_at);
  return [...byId.values()].filter(c => c.items.length);
}

// What a run would send today: per client, the items that reached a chase step not sent yet.
export async function planChase(env, now = Date.now()) {
  const st = await getSettings(env), days = chaseDays(st);
  const list = await openItems(env, now);
  const sent = new Map();
  for (const r of (await env.DB.prepare("SELECT item, step FROM chase_log").all()).results) { const a = sent.get(r.item) || []; a.push(r.step); sent.set(r.item, a); }
  const plan = [];
  for (const c of list) {
    const due = [];
    for (const it of c.items) {
      const reached = days.filter(d => it.age >= d);
      if (!reached.length) continue;
      const step = Math.max(...reached), done = sent.get(it.item) || [];
      if (done.some(x => x >= step)) continue;
      due.push(Object.assign({ step, last: step === days[days.length - 1] }, it));
    }
    plan.push({ id: c.id, name: c.name, email: c.email, paused: !!c.no_chase, items: c.items, due });
  }
  return { on: st.chase_on === "1", days, clients: plan };
}

export async function runChase(env, request, { actor = "chaser", force = false } = {}) {
  const p = await planChase(env);
  if (!p.on && !force) return { on: false, sent: 0 };
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  let sent = 0;
  for (const c of p.clients) {
    if (c.paused || !c.due.length) continue;
    const first = c.due.every(x => x.step === p.days[0]);
    const body = `Dear ${c.name},\n\n${first ? "A friendly reminder: we are waiting for the following from you so we can carry on with your work." : "We are still waiting for the following from you. Could you look at it today, please?"}\n\n`
      + c.due.map(x => "  - " + x.label).join("\n")
      + `\n\nYou can do everything in your client portal:\n${site}/portal\n\nIf you have already done this, or something has changed, just reply to this email.\n\nKind regards,\nNextGen Chartered Accountant`;
    const ok = await sendEmail(env, c.email, first ? "A quick reminder from NextGen" : "Reminder: we are still waiting for you", body);
    if (!ok) continue;
    sent++;
    const now = nowIso();
    await env.DB.batch(c.due.flatMap(x => p.days.filter(d => d <= x.step).map(d => env.DB.prepare("INSERT OR IGNORE INTO chase_log (client_id, item, step, sent_at) VALUES (?, ?, ?, ?)").bind(c.id, x.item, d, now))));
    await audit(env, request, actor, "chase_sent", `client#${c.id} ${c.due.map(x => x.item + "@" + x.step + "d").join(", ")}`);
    const last = c.due.filter(x => x.last);
    if (last.length && env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Still waiting after ${p.days[p.days.length - 1]} days: ${c.name}`,
      `${c.name} <${c.email}> has had ${p.days.length} reminders and still has not done:\n\n${last.map(x => "  - " + x.label + " (" + x.age + " days)").join("\n")}\n\nA phone call may help.\n${site}/portal-admin`);
  }
  return { on: p.on, sent };
}
