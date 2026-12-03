// Free web push notifications (Web Push protocol, VAPID). No outside service and no monthly cost:
// the browser maker (Apple, Google, Mozilla) delivers the message to the client's phone.
// The VAPID key pair is made once and kept in the settings table (key "vapid").
// Messages are encrypted for each device (RFC 8291, aes128gcm), so only that device can read them.
// This file does not import portal.js, so portal.js can import it without a loop.

const enc = new TextEncoder();
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = s => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

let ready = false;
export async function ensurePushSchema(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS push_subs (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL, auth TEXT NOT NULL, ua TEXT, created_at TEXT NOT NULL, last_ok TEXT, fails INTEGER NOT NULL DEFAULT 0)`).run();
  // staff devices: client_id 0 and the staff member's email here
  try { await env.DB.prepare("ALTER TABLE push_subs ADD COLUMN staff TEXT").run(); } catch (e) { /* already there */ }
  ready = true;
}

let vapidCache = null;
export async function vapid(env) {
  if (vapidCache) return vapidCache;
  const row = await env.DB.prepare("SELECT v FROM settings WHERE k = 'vapid'").first();
  let v = row ? JSON.parse(row.v) : null;
  if (!v) {
    const kp = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
    v = { pub: b64u(await crypto.subtle.exportKey("raw", kp.publicKey)), jwk: await crypto.subtle.exportKey("jwk", kp.privateKey) };
    await env.DB.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('vapid', ?)").bind(JSON.stringify(v)).run();
    const again = await env.DB.prepare("SELECT v FROM settings WHERE k = 'vapid'").first(); // another request may have made one first
    v = JSON.parse(again.v);
  }
  v.key = await crypto.subtle.importKey("jwk", v.jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  vapidCache = v;
  return v;
}

async function vapidHeader(env, endpoint) {
  const v = await vapid(env);
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: "mailto:info@nextgenca.co.uk" })));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, v.key, enc.encode(head + "." + claims));
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${v.pub}`;
}

async function hkdf(salt, ikm, info, len) {
  const key = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "HKDF", hash: "SHA-256", salt, info }, key, len * 8));
}

// RFC 8291: encrypt one message for one device
export async function encryptPayload(p256dh, authSecret, text) {
  const uaPublic = unb64u(p256dh), auth = unb64u(authSecret);
  const local = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey("raw", local.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", uaPublic, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, local.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode("WebPush: info\0"), uaPublic, asPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, concat(enc.encode(text), new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 16, 0]); // record size 4096
  return concat(salt, rs, new Uint8Array([asPublic.length]), asPublic, cipher);
}

export async function sendToSub(env, sub, msg) {
  const body = await encryptPayload(sub.p256dh, sub.auth, JSON.stringify(msg));
  const r = await fetch(sub.endpoint, {
    method: "POST",
    headers: { authorization: await vapidHeader(env, sub.endpoint), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: "86400", urgency: "normal" },
    body,
  });
  if (r.status === 404 || r.status === 410) { await env.DB.prepare("DELETE FROM push_subs WHERE id = ?").bind(sub.id).run(); return false; }
  if (!r.ok) { await env.DB.prepare("UPDATE push_subs SET fails = fails + 1 WHERE id = ?").bind(sub.id).run(); console.log("push failed", r.status, (await r.text()).slice(0, 200)); return false; }
  await env.DB.prepare("UPDATE push_subs SET last_ok = ?, fails = 0 WHERE id = ?").bind(new Date().toISOString(), sub.id).run();
  return true;
}

// Sends a notification to every device a client turned notifications on for. Never throws.
export async function pushToClient(env, clientId, msg) {
  try {
    await ensurePushSchema(env);
    const subs = await env.DB.prepare("SELECT * FROM push_subs WHERE client_id = ? AND fails < 5").bind(clientId).all();
    let n = 0;
    for (const s of subs.results) { try { if (await sendToSub(env, s, msg)) n++; } catch (e) { console.log("push error", e && e.message); } }
    return n;
  } catch (e) { console.log("push error", e && e.message); return 0; }
}

// Sends a notification to every staff device (admin portal app) that turned notifications on. Never throws.
export async function pushToStaff(env, msg) {
  try {
    await ensurePushSchema(env);
    const subs = await env.DB.prepare("SELECT * FROM push_subs WHERE staff IS NOT NULL AND fails < 5").all();
    let n = 0;
    for (const s of subs.results) { try { if (await sendToSub(env, s, msg)) n++; } catch (e) { console.log("push error", e && e.message); } }
    return n;
  } catch (e) { console.log("push error", e && e.message); return 0; }
}

// Every email the portal sends to staff (new upload, payment, quote accepted, …) also goes to staff phones.
export async function pushForStaffEmail(env, subject, text) {
  try {
    const lines = String(text || "").split(/\n+/).map(x => x.trim()).filter(x => x && !/^(dear|hi|hello)\b/i.test(x));
    const link = (String(text || "").match(/https?:\/\/[^\s]*?(\/portal-admin[^\s]*)/) || [])[1] || "/portal-admin";
    const first = (lines[0] || "").replace(/https?:\/\/\S+/g, "").trim();
    const short = first.length > 150 ? first.slice(0, 147).replace(/\s+\S*$/, "") + "…" : first;
    return await pushToStaff(env, { title: String(subject).slice(0, 80), body: short || "Open the admin portal for details.", url: link });
  } catch (e) { return 0; }
}

// Called for every email the portal sends: the same news goes to the client's phone as a notification.
// Turns "Dear Ali,\n\nThank you, we have received ..." into a short line for the notification.
export async function pushForEmail(env, to, subject, text) {
  try {
    const c = await env.DB.prepare("SELECT id FROM clients WHERE email = ? AND active = 1").bind(String(to).toLowerCase()).first();
    if (!c) return 0;
    const lines = String(text || "").split(/\n+/).map(x => x.trim()).filter(x => x && !/^(dear|hi|hello)\b/i.test(x));
    const first = (lines[0] || "").replace(/https?:\/\/\S+/g, "").trim();
    const short = first.length > 150 ? first.slice(0, 147).replace(/\s+\S*$/, "") + "…" : first;
    return await pushToClient(env, c.id, { title: String(subject).slice(0, 80), body: short || "Open your portal for details.", url: "/portal" });
  } catch (e) { return 0; }
}
