// Messages between a client (in the client portal) and NextGen staff (in the admin portal).
// Both pages ask for new messages every few seconds while the chat is open, so it reads like a live chat.
import { nowIso, cleanText, sendEmail, files, randomToken, sniffOk } from "./portal.js";
import { pushToClient, pushToStaff } from "./push.js";

let chatReady = false;
export async function ensureChat(env) {
  if (chatReady) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS client_messages (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, side TEXT NOT NULL, author TEXT NOT NULL, body TEXT NOT NULL, at TEXT NOT NULL, read_at TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_cmsg_client ON client_messages(client_id, id)`),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS chat_presence (k TEXT PRIMARY KEY, at TEXT NOT NULL)"),
  ]);
  if (!topicReady) {
    try { await env.DB.prepare("ALTER TABLE client_messages ADD COLUMN topic TEXT").run(); } catch (e) { /* already there */ }
    // email_at: when the "you have a message" email went; reminded_at: the one reminder after 24 hours
    try {
      await env.DB.prepare("ALTER TABLE client_messages ADD COLUMN email_at TEXT").run();
      await env.DB.prepare("UPDATE client_messages SET email_at = at").run(); // older messages were emailed the old way
    } catch (e) { /* already there */ }
    try { await env.DB.prepare("ALTER TABLE client_messages ADD COLUMN reminded_at TEXT").run(); } catch (e) { /* already there */ }
    // a photo, file or voice note sent in the chat
    for (const col of ["att_key TEXT", "att_name TEXT", "att_type TEXT", "att_size INTEGER"]) { try { await env.DB.prepare("ALTER TABLE client_messages ADD COLUMN " + col).run(); } catch (e) { /* already there */ } }
    topicReady = true;
  }
  chatReady = true;
}
let topicReady = false;
// Who is online: each side's last poll. Client key "client:<id>", staff key "firm" (any staff member).
const ONLINE_MS = 45000;
let presenceReady = false;
export async function touchPresence(env, key) {
  try {
    if (!presenceReady) { await env.DB.prepare("CREATE TABLE IF NOT EXISTS chat_presence (k TEXT PRIMARY KEY, at TEXT NOT NULL)").run(); presenceReady = true; }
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
  const r = await env.DB.prepare("SELECT id, side, author, body, at, read_at, topic, att_name, att_type, att_size FROM client_messages WHERE client_id = ? AND id > ?" + tq + " ORDER BY id LIMIT 500").bind(clientId, Number(after) || 0, ...tb).all();
  const other = reader === "client" ? "firm" : "client";
  if (r.results.some(m => m.side === other && !m.read_at)) await env.DB.prepare("UPDATE client_messages SET read_at = ? WHERE client_id = ? AND side = ? AND read_at IS NULL" + tq).bind(nowIso(), clientId, other, ...tb).run();
  // staff names are not shown to the client, only "NextGen"
  return r.results.map(m => ({ id: m.id, side: m.side, author: reader === "client" && m.side === "firm" ? "NextGen" : m.author, body: m.body, at: m.at, read: !!m.read_at, topic: m.topic || "general", att: m.att_name ? { name: m.att_name, type: m.att_type, size: m.att_size } : null }));
}
// What may be sent in the chat: photos, PDFs and voice notes (checked by their first bytes, never by name alone)
const CHAT_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", pdf: "application/pdf", webm: "audio/webm", m4a: "audio/mp4", mp4: "audio/mp4", ogg: "audio/ogg", mp3: "audio/mpeg" };
export const CHAT_FILE_MAX = 10 * 1024 * 1024;
async function chatFileOk(file, ext) {
  const b = new Uint8Array(await file.slice(0, 16).arrayBuffer()), at = (i, ...v) => v.every((x, k) => b[i + k] === x);
  if (ext === "webm") return at(0, 0x1a, 0x45, 0xdf, 0xa3);
  if (ext === "m4a" || ext === "mp4") return at(4, 0x66, 0x74, 0x79, 0x70);
  if (ext === "ogg") return at(0, 0x4f, 0x67, 0x67, 0x53);
  if (ext === "mp3") return at(0, 0x49, 0x44, 0x33) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);
  if (ext === "webp") return at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50);
  return await sniffOk(file, ext);
}
// Stores the file and posts it as a chat message (with optional words).
export async function chatAttach(env, clientId, side, author, file, text, topic) {
  await ensureChat(env);
  if (!file || typeof file === "string" || !file.size) return { error: "Choose a file first." };
  if (file.size > CHAT_FILE_MAX) return { error: "Files in the chat must be 10 MB or smaller." };
  const name = String(file.name || "file").replace(/[^\w.\- ()]+/g, "_").slice(-100);
  const ext = (name.split(".").pop() || "").toLowerCase();
  const type = CHAT_TYPES[ext];
  if (!type) return { error: "In the chat you can send photos (JPG, PNG), PDFs and voice notes." };
  if (!(await chatFileOk(file, ext))) return { error: "This file does not look like a real " + ext.toUpperCase() + " file." };
  const key = `chat/${clientId}/${randomToken(16)}.${ext}`;
  await files(env).put(key, file, type);
  return await chatPost(env, clientId, side, author, text, topic, { key, name, type, size: file.size });
}
// The stored file of one message, for whoever may read that client's chat.
// Staff take back a message they sent (e.g. a voice note sent by mistake): the message and its file are removed for good.
export async function chatDelete(env, clientId, msgId) {
  await ensureChat(env);
  const m = await env.DB.prepare("SELECT id, side, att_key FROM client_messages WHERE id = ? AND client_id = ?").bind(msgId, clientId).first();
  if (!m) return { error: "Message not found." };
  if (m.side !== "firm") return { error: "Only our own messages can be deleted." };
  if (m.att_key) { try { await files(env).del(m.att_key); } catch (e) { console.log("chat file delete", e && e.message); } }
  await env.DB.prepare("DELETE FROM client_messages WHERE id = ?").bind(m.id).run();
  return { ok: true };
}
export async function chatFile(env, clientId, msgId, request) {
  await ensureChat(env);
  const m = await env.DB.prepare("SELECT att_key, att_name, att_type FROM client_messages WHERE id = ? AND client_id = ? AND att_key IS NOT NULL").bind(msgId, clientId).first();
  if (!m) return null;
  const stream = await files(env).get(m.att_key);
  if (!stream) return null;
  const inline = /^(image|audio)\//.test(m.att_type);
  // iPhones only play audio that answers byte-range requests, so the file is served with Content-Length and Range support
  const all = new Uint8Array(await new Response(stream).arrayBuffer());
  let body = all, status = 200; const extra = { "accept-ranges": "bytes", "content-length": String(all.length) };
  const rg = request && (request.headers.get("range") || "").match(/^bytes=(\d*)-(\d*)$/);
  if (rg && (rg[1] || rg[2])) {
    let a = rg[1] ? Number(rg[1]) : Math.max(0, all.length - Number(rg[2])), b = rg[1] && rg[2] ? Math.min(Number(rg[2]), all.length - 1) : all.length - 1;
    if (a > b || a >= all.length) return new Response(null, { status: 416, headers: { "content-range": "bytes */" + all.length } });
    body = all.subarray(a, b + 1); status = 206; extra["content-range"] = `bytes ${a}-${b}/${all.length}`; extra["content-length"] = String(body.length);
  }
  return new Response(body, { status, headers: { ...extra, "content-type": m.att_type, "content-disposition": `${inline ? "inline" : "attachment"}; filename="${m.att_name.replace(/["\\]/g, "_")}"`, "x-content-type-options": "nosniff", "cache-control": "private, max-age=3600", "content-security-policy": "default-src 'none'; sandbox" } });
}
export async function chatPost(env, clientId, side, author, text, topic, att) {
  await ensureChat(env);
  const body = cleanText(text, 3000) || (att ? (att.type.startsWith("audio/") ? "Voice note" : att.type.startsWith("image/") ? "Photo" : att.name) : "");
  if (!body) return { error: "Write your message first." };
  const c = await env.DB.prepare("SELECT id, name, email, active FROM clients WHERE id = ?").bind(clientId).first();
  if (!c) return { error: "Client not found." };
  const now = nowIso();
  if (topic && !(await env.DB.prepare("SELECT id FROM invoices WHERE id = ? AND client_id = ?").bind(Number(topic.split(":")[1]), clientId).first())) topic = null;
  const r = await env.DB.prepare("INSERT INTO client_messages (client_id, side, author, body, at, topic, att_key, att_name, att_type, att_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(clientId, side, author, body, now, topic || null, att ? att.key : null, att ? att.name : null, att ? att.type : null, att ? att.size : null).run();
  const about = await topicLabel(env, clientId, topic || null);
  const short = (att ? (att.type.startsWith("audio/") ? "🎤 " : "📎 ") : "") + (body.length > 140 ? body.slice(0, 137).replace(/\s+\S*$/, "") + "…" : body);
  // phone notification straight away (app); the email only goes later if the message is still unread (runChatEmails)
  if (side === "client") await pushToStaff(env, { title: c.name + (topic ? " · " + about : ""), body: short, url: "/portal-admin?chat=" + clientId + (topic ? "&topic=" + topic : ""), tag: "chat-" + clientId });
  else if (c.active) await pushToClient(env, clientId, { title: "New message from NextGen", body: short, url: "/portal?chat=" + (topic || "general"), tag: "chat" });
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

// Emails for chat messages, run every minute or so from page polls and the mailbox sync:
// - not emailed while the reader is online (they see it in the portal);
// - unread after 5 minutes and the reader is offline: one email for all of them;
// - still unread 24 hours after that email: one reminder.
const EMAIL_AFTER = 5 * 60 * 1000, REMIND_AFTER = 24 * 3600 * 1000;
export async function maybeRunChatEmails(env, request) {
  try {
    const row = await env.DB.prepare("SELECT v FROM settings WHERE k = 'chat_mail_run'").first();
    if (row && Date.now() - Date.parse(row.v) < 60000) return;
    await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('chat_mail_run', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(nowIso()).run();
    await runChatEmails(env, request);
  } catch (e) { console.log("chat emails failed", e && e.message); }
}
export async function runChatEmails(env, request) {
  await ensureChat(env);
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  const presence = new Map(((await env.DB.prepare("SELECT k, at FROM chat_presence").all()).results || []).map(x => [x.k, Date.parse(x.at)]));
  const online = k => presence.has(k) && Date.now() - presence.get(k) < ONLINE_MS;
  const due = new Date(Date.now() - EMAIL_AFTER).toISOString(), old = new Date(Date.now() - REMIND_AFTER).toISOString();
  const rows = (await env.DB.prepare(`SELECT m.id, m.client_id, m.side, m.body, m.at, m.topic, m.email_at, m.reminded_at, c.name, c.email, c.active FROM client_messages m JOIN clients c ON c.id = m.client_id
    WHERE m.read_at IS NULL AND ((m.email_at IS NULL AND m.at <= ?) OR (m.email_at IS NOT NULL AND m.reminded_at IS NULL AND m.email_at <= ?)) ORDER BY m.id LIMIT 300`).bind(due, old).all()).results;
  const groups = new Map();
  for (const m of rows) { const k = m.client_id + "|" + m.side + "|" + (m.email_at ? "r" : "e"); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  let sent = 0;
  for (const list of groups.values()) {
    const m0 = list[0], remind = !!m0.email_at, ids = list.map(x => x.id);
    const reader = m0.side === "client" ? "firm" : "client:" + m0.client_id;
    if (online(reader)) continue; // they are in the portal now
    const mark = () => env.DB.prepare(`UPDATE client_messages SET ${remind ? "reminded_at" : "email_at"} = ? WHERE id IN (${ids.map(() => "?").join(",")})`).bind(nowIso(), ...ids).run();
    if (m0.side === "firm" && !m0.active) { await mark(); continue; }
    try {
      if (m0.side === "client") {
        if (env.NOTIFY_EMAIL) {
          const lines = [];
          for (const x of list) lines.push("[" + (await topicLabel(env, x.client_id, x.topic || null)) + "] " + x.body);
          await sendEmail(env, env.NOTIFY_EMAIL, (remind ? "Still unread: " : "Unread portal message from ") + m0.name,
            `${m0.name} <${m0.email}> wrote in the portal chat${remind ? " more than a day ago and nobody has read it yet" : " and it has not been read yet"}:\n\n${lines.join("\n\n")}\n\nReply in the portal (Chat tab → ${m0.name}): ${site}/portal-admin?chat=${m0.client_id}`, { noPush: true });
        }
      } else {
        await sendEmail(env, m0.email, remind ? "Reminder: you have an unread message from NextGen" : "You have a new message from NextGen",
          `Dear ${m0.name},\n\n${remind ? "We sent you a message in your client portal yesterday and it is still unread." : "We have sent you " + (list.length > 1 ? list.length + " messages" : "a message") + " in your client portal."} Log in to read ${list.length > 1 ? "them" : "it"} and reply:\n${site}/portal?chat=${m0.topic || "general"}\n\nKind regards,\nNextGen Chartered Accountant`, { noCc: true });
      }
      await mark(); sent++;
    } catch (e) { console.log("chat email failed", e && e.message); }
  }
  return sent;
}
