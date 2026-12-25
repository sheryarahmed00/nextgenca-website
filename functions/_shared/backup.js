// Nightly encrypted backup. A Google Apps Script in Sheryar's account (functions/_apps-script/backup.gs) collects it and keeps it in his Drive.
// Everything is encrypted here before it leaves: the portal holds only the PUBLIC key, so neither the portal, the script nor
// Drive can open a backup. The private key is locked with a password that only Sheryar knows (made in his browser, never sent).
import { nowIso, cleanText } from "./portal.js";

export const BACKUP_OWNER = "sheryar@nextgenca.co.uk";
const SKIP_TABLES = new Set(["otps", "sessions", "rate", "webauthn_challenges", "chat_presence", "backup_state", "sync_senders"]);
const SKIP_KEYS = k => k === "didit_off" || k.startsWith("health/");
const enc = new TextEncoder();

export async function ensureBackup(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS backup_state (k TEXT PRIMARY KEY, v TEXT NOT NULL)").run();
}
export async function getState(env) {
  await ensureBackup(env);
  return Object.fromEntries((await env.DB.prepare("SELECT k, v FROM backup_state").all()).results.map(r => [r.k, r.v]));
}
export const setState = (env, k, v) => env.DB.prepare("INSERT INTO backup_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(v)).run();

// One record: "NGB1" | u32 length of the rest | u16 length of the wrapped key | wrapped key | 12-byte iv | AES-GCM( u32 meta length | meta JSON | data )
// Records can be joined end to end, so one night's database is a single file.
export async function seal(pubJwk, meta, data) {
  const rsa = await crypto.subtle.importKey("jwk", { kty: "RSA", n: pubJwk.n, e: pubJwk.e, alg: "RSA-OAEP-256", ext: true }, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"]);
  const raw = crypto.getRandomValues(new Uint8Array(32)), iv = crypto.getRandomValues(new Uint8Array(12));
  const wrapped = new Uint8Array(await crypto.subtle.encrypt({ name: "RSA-OAEP" }, rsa, raw));
  const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const m = enc.encode(JSON.stringify(meta)), plain = new Uint8Array(4 + m.length + data.length);
  new DataView(plain.buffer).setUint32(0, m.length); plain.set(m, 4); plain.set(data, 4 + m.length);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, plain));
  const rest = 2 + wrapped.length + 12 + ct.length, out = new Uint8Array(8 + rest), dv = new DataView(out.buffer);
  out.set(enc.encode("NGB1"), 0); dv.setUint32(4, rest); dv.setUint16(8, wrapped.length);
  out.set(wrapped, 10); out.set(iv, 10 + wrapped.length); out.set(ct, 22 + wrapped.length);
  return out;
}
const gzip = async bytes => new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer());

async function tables(env) {
  return (await env.DB.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).results
    .filter(t => /^[a-z][a-z0-9_]*$/.test(t.name) && !/^(sqlite|d1)_/.test(t.name) && !SKIP_TABLES.has(t.name));
}
// The database in parts. cursor "table:lastRowid" says where to go on; next is "" when everything has been handed over.
export async function dbPart(env, pub, cursor) {
  const all = await tables(env), out = {};
  const [startT, startR] = String(cursor || "").split(":");
  let i = startT ? all.findIndex(t => t.name >= startT) : 0, after = startT && all[i] && all[i].name === startT ? Number(startR) || 0 : 0;
  let size = 0, queries = 0, next = "";
  if (i < 0) i = all.length;
  while (i < all.length) {
    if (queries >= 30 || size > 3e6) { next = all[i].name + ":" + after; break; }
    const t = all[i].name; queries++;
    const rows = (await env.DB.prepare(`SELECT rowid AS _rowid, * FROM "${t}" WHERE rowid > ? ORDER BY rowid LIMIT 400`).bind(after).all()).results;
    (out[t] = out[t] || []).push(...rows); size += JSON.stringify(rows).length;
    if (rows.length === 400) after = rows[399]._rowid; else { i++; after = 0; }
  }
  const data = await gzip(enc.encode(JSON.stringify(out)));
  const meta = { type: "db", at: nowIso(), cursor: cursor || "", gz: true };
  if (!cursor) meta.schema = all.map(t => t.sql);
  return { body: await seal(pub, meta, data), next };
}

const idOf = async k => [...new Uint8Array(await crypto.subtle.digest("SHA-256", enc.encode(k)))].slice(0, 20).map(x => x.toString(16).padStart(2, "0")).join("");
export async function fileList(env, cursor) {
  let keys, next = "";
  if (env.DOCS) { const r = await env.DOCS.list({ cursor: cursor || undefined, limit: 1000 }); keys = r.objects.map(o => o.key); next = r.truncated ? r.cursor : ""; }
  else { const r = await env.DOCS_KV.list({ cursor: cursor || undefined, limit: 1000 }); keys = r.keys.map(k => k.name); next = r.list_complete ? "" : r.cursor; }
  return { files: await Promise.all(keys.filter(k => !SKIP_KEYS(k)).map(async k => ({ k, id: await idOf(k) }))), next };
}
// what the file is called and whose it is, so the restore page can give it a proper name
const NAMES = [
  "SELECT d.filename AS f, d.title AS t, c.name AS w FROM documents d LEFT JOIN clients c ON c.id = d.client_id WHERE d.r2_key = ?",
  "SELECT m.att_name AS f, 'Chat' AS t, c.name AS w FROM client_messages m LEFT JOIN clients c ON c.id = m.client_id WHERE m.att_key = ?",
  "SELECT filename AS f, title AS t, 'Upload links' AS w FROM link_uploads WHERE r2_key = ?",
  "SELECT d.filename AS f, d.title AS t, 'Partner ' || d.partner_id AS w FROM partner_case_docs d WHERE d.storage_key = ?",
  "SELECT d.filename AS f, d.kind AS t, 'Partner ' || d.partner_id AS w FROM partner_docs d WHERE d.storage_key = ?",
  "SELECT d.filename AS f, d.kind AS t, 'Associate ' || d.associate_id AS w FROM associate_docs d WHERE d.storage_key = ?",
  "SELECT receipt_name AS f, supplier AS t, 'Expenses' AS w FROM expenses WHERE receipt_key = ?",
  "SELECT d.filename AS f, d.title AS t, 'Associate job ' || d.job_id AS w FROM associate_job_files d WHERE d.storage_key = ?",
];
export async function filePart(env, pub, k) {
  if (!k || SKIP_KEYS(k)) return null;
  let data;
  if (env.DOCS) { const o = await env.DOCS.get(k); data = o && await o.arrayBuffer(); } else data = await env.DOCS_KV.get(k, { type: "arrayBuffer" });
  if (!data) return null;
  let row = null;
  for (const sql of NAMES) { try { row = await env.DB.prepare(sql).bind(k).first(); } catch (e) { /* table not made yet */ } if (row) break; }
  return seal(pub, { type: "file", key: k, name: (row && row.f) || k.split("/").pop(), title: (row && row.t) || "", who: (row && row.w) || "Other", at: nowIso() }, new Uint8Array(data));
}

// For the Settings page and the daily health check
export async function backupStatus(env) {
  const st = await getState(env);
  let last = null; try { last = JSON.parse(st.last || "null"); } catch (e) {}
  return { set: !!st.pub, keyId: st.key_id || "", setAt: st.set_at || "", connected: !!st.aud, last, lastOk: st.last_ok || "" };
}
export async function backupHealth(env) {
  const s = await backupStatus(env);
  if (!s.set) return { ok: true, detail: "not set up yet" };
  const base = Date.parse(s.lastOk || s.setAt), h = Math.floor((Date.now() - base) / 36e5);
  if (h > 36) return { ok: false, detail: s.lastOk ? `last complete backup was ${h} hours ago${s.last && s.last.note ? ": " + s.last.note : ""}` : "no complete backup yet" + (s.last && s.last.note ? ": " + s.last.note : "") };
  if (s.last && s.last.warn) return { ok: false, detail: s.last.warn };
  return { ok: true, detail: s.lastOk ? `last ${h}h ago, ${s.last ? s.last.files : 0} files` : "first backup is running" };
}
export async function saveKey(env, b) {
  const p = b && b.pub, w = b && b.wrapped;
  const b64 = (v, a, z) => typeof v === "string" && v.length >= a && v.length <= z && /^[A-Za-z0-9+/=_-]+$/.test(v);
  if (!p || p.kty !== "RSA" || !b64(p.n, 500, 800) || !b64(p.e, 2, 8)) return "The key is not valid.";
  if (!w || !b64(w.salt, 20, 60) || !b64(w.iv, 14, 30) || !b64(w.ct, 1500, 8000) || !(w.rounds >= 600000 && w.rounds <= 5000000)) return "The key is not valid.";
  await ensureBackup(env);
  const keyId = (await idOf(p.n)).slice(0, 8);
  const v = { pub: JSON.stringify({ kty: "RSA", n: p.n, e: p.e }), wrapped: JSON.stringify({ salt: w.salt, iv: w.iv, ct: w.ct, rounds: w.rounds }), key_id: keyId, set_at: nowIso(), pin_until: String(Date.now() + 24 * 36e5), last: "null", last_ok: "" };
  await env.DB.batch(Object.entries(v).map(([k, x]) => env.DB.prepare("INSERT INTO backup_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, x)));
  return "";
}
export async function saveReport(env, b) {
  const n = x => Math.max(0, Math.min(1e7, Number(x) || 0));
  const r = { at: nowIso(), ok: !!b.ok, files: n(b.files), added: n(b.added), left: n(b.left), dbBytes: n(b.db_bytes), note: cleanText(String(b.note || ""), 200), warn: cleanText(String(b.warn || ""), 200), site: cleanText(String(b.site || ""), 60) };
  await setState(env, "last", JSON.stringify(r));
  if (r.ok) await setState(env, "last_ok", r.at);
  return r;
}
