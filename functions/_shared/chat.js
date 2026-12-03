// Messages between a client (in the client portal) and NextGen staff (in the admin portal).
// Both pages ask for new messages every few seconds while the chat is open, so it reads like a live chat.
import { nowIso, cleanText, sendEmail } from "./portal.js";

export async function ensureChat(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS client_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, side TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL, read_at TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_cmsg_client ON client_messages(client_id, id)`),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS chat_presence (k TEXT PRIMARY KEY, at TEXT NOT NULL)"),
  ]);
  if (!topicReady) { try { await env.DB.prepare("ALTER TABLE client_messages ADD COLUMN topic TEXT").run(); } catch (e) { /* already there */ } topicReady = true; }
}
let topicReady = false;
// Who is online: each side's last poll. Client key "client:<id>", staff key "firm" (any staff member).
const ONLINE_MS = 45000;
export async function touchPresence(env, key) {
  try {
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS chat_presence (k TEXT PRIMARY KEY, at TEXT NOT NULL)").run();
    const now = nowIso();
    await env.DB.prepare("INSERT INTO chat_presence (k, at) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET at = excluded.at WHERE chat_presence.at < ?").bind(key, now, new Date(Date.now() - 10000).toISOString()).run();
  } catch (e) { /* presence is best effort */ }
}
// For the open chat: up to which of my messages the other side has read, and whether they are online now.
export async function chatMeta(env, clientId, reader, topic) {
  const [tq, tb] = topicSql(topic);
  await touchPresence(env, reader === "client" ? "client:" + clientId : "firm");
  const r = await env.DB.prepare("SELECT MAX(id) AS id FROM client_messages WHERE client_id = ? AND side = ? AND read_at IS NOT NULL" + tq).bind(clientId, reader, ...tb).first();
  let seen = null;
  try { seen = (await env.DB.prepare("SELECT at FROM chat_presence WHERE k = ?").bind(reader === "client" ? "firm" : "client:" + clientId).first() || {}).at || null; } catch (e) {}
  return { readUpTo: (r && r.id) || 0, online: !!seen && Date.now() - Date.parse(seen) < ONLINE_MS, lastSeen: seen };
}
// A chat can be about one order: topic "inv:<invoice id>". No topic = general chat. undefined = every message (older pages).
export function cleanTopic(t) { if (t === undefined || t === null || t === "" || t === "all") return undefined; if (t === "general") return null; return /^inv:\d+$/.test(t) ? t : undefined; }
const topicSql = topic => topic === undefined ? ["", []] : topic === null ? [" AND topic IS NULL", []] : [" AND topic = ?", [topic]];
// The orders a client can chat about: their invoices (not cancelled), newest first, with message counts.
export async function chatTopics(env, clientId, reader) {
  await ensureChat(env);
  const other = reader === "client" ? "firm" : "client";
  const inv = (await env.DB.prepare(`SELECT i.id, i.number, i.description, i.status, i.created_at, e.service, e.period FROM invoices i LEFT JOIN engagements e ON e.id = i.engagement_id
    WHERE i.client_id = ? AND i.status != 'cancelled' ORDER BY i.id DESC LIMIT 50`).bind(clientId).all()).results;
  const counts = (await env.DB.prepare("SELECT COALESCE(topic,'general') AS t, COUNT(*) AS n, SUM(CASE WHEN side = ? AND read_at IS NULL THEN 1 ELSE 0 END) AS unread, MAX(at) AS last FROM client_messages WHERE client_id = ? GROUP BY COALESCE(topic,'general')").bind(other, clientId).all()).results;
  const c = Object.fromEntries(counts.map(x => [x.t, x]));
  const one = (key, label, sub) => ({ key, label, sub, n: (c[key] || {}).n || 0, unread: (c[key] || {}).unread || 0, last: (c[key] || {}).last || null });
  return [one("general", "General", "Anything else")].concat(inv.map(i => one("inv:" + i.id, (i.service || i.description.split(" · ")[0].split(" — ")[0]) + (i.period ? " · " + i.period : ""), i.number + (i.status === "paid" ? " · paid" : " · unpaid"))));
}
export async function topicLabel(env, clientId, topic) {
  if (!topic) return "General";
  const i = await env.DB.prepare("SELECT i.number, i.description, e.service, e.period FROM invoices i LEFT JOIN engagements e ON e.id = i.engagement_id WHERE i.id = ? AND i.client_id = ?").bind(Number(topic.split(":")[1]), clientId).first();
  return i ? (i.service || i.description) + (i.period ? " " + i.period : "") + " (" + i.number + ")" : "General";
}
// Messages after a given id. Reading marks the other side's messages as read.
export async function chatList(env, clientId, after, reader, topic) {
  await ensureChat(env);
  const [tq, tb] = topicSql(topic);
  const r = await env.DB.prepare("SELECT id, side, author, body, at, read_at, topic FROM client_messages WHERE client_id = ? AND id > ?" + tq + " ORDER BY id LIMIT 500").bind(clientId, Number(after) || 0, ...tb).all();
  const other = reader === "client" ? "firm" : "client";
  if (r.results.some(m => m.side === other && !m.read_at)) await env.DB.prepare("UPDATE client_messages SET read_at = ? WHERE client_id = ? AND side = ? AND read_at IS NULL" + tq).bind(nowIso(), clientId, other, ...tb).run();
  // staff names are not shown to the client, only "NextGen"
  return r.results.map(m => ({ id: m.id, side: m.side, author: reader === "client" && m.side === "firm" ? "NextGen" : m.author, body: m.body, at: m.at, read: !!m.read_at, topic: m.topic || "general" }));
}
export async function chatPost(env, clientId, side, author, text, topic) {
  await ensureChat(env);
  const body = cleanText(text, 3000);
  if (!body) return { error: "Write your message first." };
  const c = await env.DB.prepare("SELECT id, name, email, active FROM clients WHERE id = ?").bind(clientId).first();
  if (!c) return { error: "Client not found." };
  const now = nowIso();
  // an email only for the first message after a quiet 10 minutes, so a conversation does not flood the inbox
  const recent = await env.DB.prepare("SELECT at FROM client_messages WHERE client_id = ? AND side = ? ORDER BY id DESC LIMIT 1").bind(clientId, side).first();
  const quiet = !recent || Date.now() - new Date(recent.at).getTime() > 10 * 60 * 1000;
  if (topic && !(await env.DB.prepare("SELECT id FROM invoices WHERE id = ? AND client_id = ?").bind(Number(topic.split(":")[1]), clientId).first())) topic = null;
  const r = await env.DB.prepare("INSERT INTO client_messages (client_id, side, author, body, at, topic) VALUES (?, ?, ?, ?, ?, ?)").bind(clientId, side, author, body, now, topic || null).run();
  const about = await topicLabel(env, clientId, topic || null);
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  try {
    if (quiet && side === "client" && env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `New portal message from ${c.name}`, `${c.name} <${c.email}> wrote in the portal chat about: ${about}\n\n${body}\n\nReply in the portal (Chat tab → ${c.name} → ${about}): ${site}/portal-admin`);
    if (quiet && side === "firm" && c.active) await sendEmail(env, c.email, "You have a new message from NextGen", `Dear ${c.name},\n\nWe have sent you a message in your client portal. Log in to read it and reply:\n${site}/portal\n\nKind regards,\nNextGen Chartered Accountant`, { noCc: true });
  } catch (e) { console.log("chat email failed", e && e.message); }
  return { ok: true, id: r.meta.last_row_id, at: now };
}
// For staff: which clients have messages nobody has read yet
export async function chatUnread(env) {
  await ensureChat(env);
  const r = await env.DB.prepare(`SELECT m.client_id, c.name, COUNT(*) AS n, MAX(m.at) AS last_at FROM client_messages m JOIN clients c ON c.id = m.client_id
    WHERE m.side = 'client' AND m.read_at IS NULL GROUP BY m.client_id ORDER BY last_at DESC LIMIT 100`).all();
  return r.results;
}
export async function chatUnreadForClient(env, clientId) {
  await ensureChat(env);
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM client_messages WHERE client_id = ? AND side = 'firm' AND read_at IS NULL").bind(clientId).first();
  return (r && r.n) || 0;
}

// For staff: every client with their last message and unread count (clients with messages first)
export async function chatThreads(env) {
  await ensureChat(env);
  const r = await env.DB.prepare(`SELECT c.id, c.name, c.company, c.email,
      (SELECT MAX(at) FROM client_messages m WHERE m.client_id = c.id) AS last_at,
      (SELECT body FROM client_messages m WHERE m.client_id = c.id ORDER BY id DESC LIMIT 1) AS last_body,
      (SELECT side FROM client_messages m WHERE m.client_id = c.id ORDER BY id DESC LIMIT 1) AS last_side,
      (SELECT COUNT(*) FROM client_messages m WHERE m.client_id = c.id AND m.side = 'client' AND m.read_at IS NULL) AS unread,
      (SELECT at FROM chat_presence p WHERE p.k = 'client:' || c.id) AS seen_at
    FROM clients c WHERE COALESCE(c.stage,'') != 'rejected' ORDER BY (last_at IS NULL), last_at DESC, c.name LIMIT 400`).all();
  return r.results.map(x => Object.assign(x, { last_body: x.last_body ? String(x.last_body).slice(0, 90) : null, online: !!x.seen_at && Date.now() - Date.parse(x.seen_at) < ONLINE_MS }));
}
