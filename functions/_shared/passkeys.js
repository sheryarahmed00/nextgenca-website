// Face ID / fingerprint / phone screen-lock login (passkeys, WebAuthn).
// The private key never leaves the client's phone or laptop; we keep only the public key.
// A passkey needs the device unlock (Face ID, fingerprint or PIN), so it counts as two factors
// on its own and replaces "password + authenticator code" for that device.

const enc = new TextEncoder();
export const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
export const unb64u = s => { s = String(s || "").replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
const sha256 = async data => new Uint8Array(await crypto.subtle.digest("SHA-256", typeof data === "string" ? enc.encode(data) : data));
const CHALLENGE_TTL = 5 * 60 * 1000;

let ready = false;
export async function ensurePasskeySchema(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS passkeys (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, cred_id TEXT NOT NULL UNIQUE,
      jwk TEXT NOT NULL, alg INTEGER NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, name TEXT, created_at TEXT NOT NULL, last_used TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS webauthn_challenges (challenge TEXT PRIMARY KEY, kind TEXT NOT NULL, client_id INTEGER, expires_at INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_passkeys_client ON passkeys(client_id)`),
    // staff (admin dashboard) passkeys, linked to the staff email
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS staff_passkeys (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, cred_id TEXT NOT NULL UNIQUE,
      jwk TEXT NOT NULL, alg INTEGER NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, name TEXT, created_at TEXT NOT NULL, last_used TEXT)`),
    // partner firms and associates (they share one login), linked to their email
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS member_passkeys (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL, cred_id TEXT NOT NULL UNIQUE,
      jwk TEXT NOT NULL, alg INTEGER NOT NULL, sign_count INTEGER NOT NULL DEFAULT 0, name TEXT, created_at TEXT NOT NULL, last_used TEXT)`),
  ]);
  try { await env.DB.prepare("ALTER TABLE webauthn_challenges ADD COLUMN who TEXT").run(); } catch (e) { /* already there */ }
  ready = true;
}

export async function newChallenge(env, kind, clientId, who) {
  const ch = b64u(crypto.getRandomValues(new Uint8Array(32)));
  await env.DB.batch([
    env.DB.prepare("DELETE FROM webauthn_challenges WHERE expires_at < ?").bind(Date.now()),
    env.DB.prepare("INSERT INTO webauthn_challenges (challenge, kind, client_id, expires_at, who) VALUES (?, ?, ?, ?, ?)").bind(ch, kind, clientId ?? null, Date.now() + CHALLENGE_TTL, who ?? null),
  ]);
  return ch;
}
async function takeChallenge(env, ch, kind) {
  const row = await env.DB.prepare("SELECT * FROM webauthn_challenges WHERE challenge = ? AND kind = ?").bind(String(ch), kind).first();
  if (!row || row.used || row.expires_at < Date.now()) return null;
  const r = await env.DB.prepare("UPDATE webauthn_challenges SET used = 1 WHERE challenge = ? AND used = 0").bind(row.challenge).run();
  return r.meta.changes ? row : null; // a challenge works once
}

// ---------- minimal CBOR reader (enough for WebAuthn attestation objects and COSE keys) ----------
function cbor(bytes) {
  let i = 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  function len(info) {
    if (info < 24) return info;
    if (info === 24) return bytes[i++];
    if (info === 25) { const v = dv.getUint16(i); i += 2; return v; }
    if (info === 26) { const v = dv.getUint32(i); i += 4; return v; }
    if (info === 27) { const v = Number(dv.getBigUint64(i)); i += 8; return v; }
    throw new Error("cbor length");
  }
  function item() {
    const b = bytes[i++], type = b >> 5, info = b & 31;
    if (type === 7) { if (info === 20) return false; if (info === 21) return true; if (info === 22) return null; throw new Error("cbor simple"); }
    const n = len(info);
    if (type === 0) return n;
    if (type === 1) return -1 - n;
    if (type === 2) { const v = bytes.slice(i, i + n); i += n; return v; }
    if (type === 3) { const v = new TextDecoder().decode(bytes.slice(i, i + n)); i += n; return v; }
    if (type === 4) { const a = []; for (let k = 0; k < n; k++) a.push(item()); return a; }
    if (type === 5) { const m = new Map(); for (let k = 0; k < n; k++) { const key = item(); m.set(key, item()); } return m; }
    if (type === 6) return item();
    throw new Error("cbor type");
  }
  const v = item();
  return { value: v, end: i };
}

// authenticator data: rpIdHash(32) flags(1) signCount(4) [aaguid(16) credIdLen(2) credId credPublicKey(CBOR)]
function parseAuthData(ad) {
  const flags = ad[32];
  const out = { rpIdHash: ad.slice(0, 32), up: !!(flags & 1), uv: !!(flags & 4), at: !!(flags & 64), signCount: new DataView(ad.buffer, ad.byteOffset + 33, 4).getUint32(0) };
  if (out.at) {
    const idLen = (ad[53] << 8) | ad[54];
    out.credId = ad.slice(55, 55 + idLen);
    const k = cbor(ad.slice(55 + idLen));
    out.coseKey = k.value;
  }
  return out;
}
function coseToJwk(m) {
  const kty = m.get(1), alg = m.get(3);
  if (kty === 2 && alg === -7) return { alg, jwk: { kty: "EC", crv: "P-256", x: b64u(m.get(-2)), y: b64u(m.get(-3)), ext: true } };
  if (kty === 3 && alg === -257) return { alg, jwk: { kty: "RSA", n: b64u(m.get(-1)), e: b64u(m.get(-2)), alg: "RS256", ext: true } };
  throw new Error("Unsupported key type");
}
// ECDSA signatures from authenticators are DER encoded; WebCrypto wants r||s (64 bytes)
function derToRaw(der) {
  let i = 2; if (der[1] & 0x80) i += der[1] & 0x7f;
  const part = () => { i++; const l = der[i++]; let v = der.slice(i, i + l); i += l; while (v.length > 32 && v[0] === 0) v = v.slice(1); const o = new Uint8Array(32); o.set(v, 32 - v.length); return o; };
  const r = part(), s = part(); const out = new Uint8Array(64); out.set(r); out.set(s, 32); return out;
}
function same(a, b) { if (a.length !== b.length) return false; let r = 0; for (let i = 0; i < a.length; i++) r |= a[i] ^ b[i]; return r === 0; }

function checkClientData(cdBytes, type, origin) {
  const cd = JSON.parse(new TextDecoder().decode(cdBytes));
  if (cd.type !== type) throw new Error("wrong type");
  if (cd.origin !== origin) throw new Error("wrong origin");
  return cd;
}

export function registerOptions(rpId, client, challenge, existing) {
  return {
    challenge, rp: { name: "NextGen Chartered Accountant", id: rpId },
    user: { id: b64u(enc.encode(client.userId || "ngc-" + client.id)), name: client.email, displayName: client.name },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    authenticatorSelection: { residentKey: "required", requireResidentKey: true, userVerification: "required" },
    excludeCredentials: existing.map(x => ({ type: "public-key", id: x.cred_id })),
    timeout: 120000, attestation: "none",
  };
}

// Checks a new passkey and returns what to store. Throws a short reason if anything is wrong.
export async function verifyRegistration(env, { origin, rpId, clientId, who, kind = "register", clientDataJSON, attestationObject }) {
  const cdBytes = unb64u(clientDataJSON);
  const cd = checkClientData(cdBytes, "webauthn.create", origin);
  const ch = await takeChallenge(env, cd.challenge, kind);
  if (!ch || (clientId != null && ch.client_id !== clientId) || (who != null && ch.who !== who)) throw new Error("challenge");
  const att = cbor(unb64u(attestationObject)).value;
  const ad = parseAuthData(att.get("authData"));
  if (!same(ad.rpIdHash, await sha256(rpId))) throw new Error("rp");
  if (!ad.up || !ad.uv) throw new Error("user not verified");
  if (!ad.credId) throw new Error("no credential");
  const { alg, jwk } = coseToJwk(ad.coseKey);
  return { credId: b64u(ad.credId), alg, jwk, signCount: ad.signCount };
}

// Checks a passkey login. Returns the passkey row. Throws if anything is wrong.
export async function verifyLogin(env, { origin, rpId, id, clientDataJSON, authenticatorData, signature, kind = "login", table = "passkeys" }) {
  if (!["passkeys", "staff_passkeys", "member_passkeys"].includes(table)) throw new Error("table");
  const cdBytes = unb64u(clientDataJSON);
  const cd = checkClientData(cdBytes, "webauthn.get", origin);
  const pk = await env.DB.prepare(`SELECT * FROM ${table} WHERE cred_id = ?`).bind(String(id)).first();
  if (!pk) throw new Error("unknown passkey");
  if (!(await takeChallenge(env, cd.challenge, kind))) throw new Error("challenge");
  const adBytes = unb64u(authenticatorData);
  const ad = parseAuthData(adBytes);
  if (!same(ad.rpIdHash, await sha256(rpId))) throw new Error("rp");
  if (!ad.up || !ad.uv) throw new Error("user not verified");
  const signed = new Uint8Array([...adBytes, ...(await sha256(cdBytes))]);
  const jwk = JSON.parse(pk.jwk);
  let ok;
  if (pk.alg === -7) {
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    ok = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, derToRaw(unb64u(signature)), signed);
  } else {
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
    ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, unb64u(signature), signed);
  }
  if (!ok) throw new Error("bad signature");
  // a counter that goes backwards means a copied key (synced passkeys always send 0, which is fine)
  if (ad.signCount && pk.sign_count && ad.signCount <= pk.sign_count) throw new Error("counter");
  await env.DB.prepare(`UPDATE ${table} SET sign_count = ?, last_used = ? WHERE id = ?`).bind(ad.signCount, new Date().toISOString(), pk.id).run();
  return pk;
}

// Short name for the device a passkey was made on, from its browser
export function deviceName(ua) {
  ua = String(ua || "");
  if (/iPhone/.test(ua)) return "iPhone"; if (/iPad/.test(ua)) return "iPad"; if (/Android/.test(ua)) return "Android phone";
  if (/Macintosh/.test(ua)) return "Mac"; if (/Windows/.test(ua)) return "Windows computer"; return "Device";
}
