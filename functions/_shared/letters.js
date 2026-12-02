// Signed letters register (QR-verified letters). Lives in the admin portal: staff login is enough.
// Each letter has an id and its own random key; the QR code links to /verify#<id>.<key>.
// The public check (/api/letters/<id>) returns the letter details encrypted with that key,
// so only someone holding the QR link (or the letter) can read them. Same format the verify page always used.
import { nowIso, cleanText, cleanDate } from "./portal.js";

let ready = false;
export async function ensureLetters(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS letters (id TEXT PRIMARY KEY, key TEXT NOT NULL, ref TEXT NOT NULL UNIQUE, data TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active', withdrawn_on TEXT, created_by TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`).run();
  ready = true;
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const b64 = u => btoa(String.fromCharCode(...new Uint8Array(u)));
const b64u = u => b64(u).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64 = s => { s = String(s).replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };

export function newLetterId() { return [...crypto.getRandomValues(new Uint8Array(12))].map(b => B32[b & 31]).join(""); }
export function newLetterKey() { return b64u(crypto.getRandomValues(new Uint8Array(16))); }

// what staff type for a letter; docName stays private (not shown on the verify page)
export function cleanLetter(b) {
  const d = {
    issuedTo: cleanText(b.issuedTo, 150), addressedTo: cleanText(b.addressedTo, 150), type: cleanText(b.type, 150),
    purpose: cleanText(b.purpose, 200), issueDate: cleanDate(b.issueDate), validUntil: cleanDate(b.validUntil) || "",
    signedBy: cleanText(b.signedBy, 150), note: cleanText(b.note, 300),
  };
  if (b.docHash !== undefined) d.docHash = /^[a-f0-9]{64}$/.test(String(b.docHash)) ? String(b.docHash) : "";
  if (b.docName !== undefined) d.docName = cleanText(b.docName, 150);
  return d;
}

export async function nextLetterRef(env, year) {
  const base = `NGCA-${year}-`;
  const r = await env.DB.prepare("SELECT MAX(CAST(substr(ref, ?) AS INTEGER)) AS n FROM letters WHERE ref LIKE ?").bind(base.length + 1, base + "%").first();
  const kept = await env.DB.prepare("SELECT v FROM settings WHERE k = ?").bind("seq:" + base).first();
  const n = Math.max(r.n || 0, Number(kept && kept.v) || 0) + 1;
  await env.DB.prepare("INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind("seq:" + base, String(n)).run();
  return base + String(n).padStart(4, "0");
}

// The record the verify page reads: { v, status, withdrawn_on, iv, ct } with the details encrypted by the letter's own key.
export async function publicRecord(row) {
  const data = JSON.parse(row.data);
  delete data.docName;
  data.ref = row.ref;
  const key = await crypto.subtle.importKey("raw", unb64(row.key), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(data)));
  const out = { v: 1, status: row.status, iv: b64(iv), ct: b64(ct) };
  if (row.withdrawn_on) out.withdrawn_on = row.withdrawn_on;
  return out;
}

export function letterRow(row) {
  const d = JSON.parse(row.data);
  return { id: row.id, key: row.key, ref: row.ref, status: row.status, withdrawn_on: row.withdrawn_on, created_at: row.created_at, updated_at: row.updated_at, created_by: row.created_by, ...d };
}
export { nowIso };
