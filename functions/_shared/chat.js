// Messages between a client (in the client portal) and NextGen staff (in the admin portal).
// Both pages ask for new messages every few seconds while the chat is open, so it reads like a live chat.
import { nowIso, cleanText, sendEmail } from "./portal.js";

export async function ensureChat(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS client_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, side TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL, read_at TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_cmsg_client ON client_messages(client_id, id)`),
  ]);
}
// Messages after a given id. Reading marks the other side's messages as read.
export async function chatList(env, clientId, after, reader) {
  await ensureChat(env);
  const r = await env.DB.prepare("SELECT id, side, author, body, at, read_at FROM client_messages WHERE client_id = ? AND id > ? ORDER BY id LIMIT 500").bind(clientId, Number(after) || 0).all();
  const other = reader === "client" ? "firm" : "client";
  if (r.results.some(m => m.side === other && !m.read_at)) await env.DB.prepare("UPDATE client_messages SET read_at = ? WHERE client_id = ? AND side = ? AND read_at IS NULL").bind(nowIso(), clientId, other).run();
  // staff names are not shown to the client, only "NextGen"
  return r.results.map(m => ({ id: m.id, side: m.side, author: reader === "client" && m.side === "firm" ? "NextGen" : m.author, body: m.body, at: m.at, read: !!m.read_at }));
}
export async function chatPost(env, clientId, side, author, text) {
  await ensureChat(env);
  const body = cleanText(text, 3000);
  if (!body) return { error: "Write your message first." };
  const c = await env.DB.prepare("SELECT id, name, email, active FROM clients WHERE id = ?").bind(clientId).first();
  if (!c) return { error: "Client not found." };
  const now = nowIso();
  // an email only for the first message after a quiet 10 minutes, so a conversation does not flood the inbox
  const recent = await env.DB.prepare("SELECT at FROM client_messages WHERE client_id = ? AND side = ? ORDER BY id DESC LIMIT 1").bind(clientId, side).first();
  const quiet = !recent || Date.now() - new Date(recent.at).getTime() > 10 * 60 * 1000;
  const r = await env.DB.prepare("INSERT INTO client_messages (client_id, side, author, body, at) VALUES (?, ?, ?, ?, ?)").bind(clientId, side, author, body, now).run();
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  try {
    if (quiet && side === "client" && env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `New portal message from ${c.name}`, `${c.name} <${c.email}> wrote in the portal chat:\n\n${body}\n\nReply in the portal (Clients → ${c.name} → Chat): ${site}/portal-admin`);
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
