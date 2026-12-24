// Client password + authenticator-app login.
//   POST /api/portal-auth/login          { email, password, code }   -> client session
//   GET  /api/portal-auth/status                                       (client session) -> { enabled }
//   POST /api/portal-auth/setup/start                                  (client session) -> { secret, uri }
//   POST /api/portal-auth/setup/finish   { password, code }           (client session)
//   POST /api/portal-auth/reset          { email }                    (admin session) -> client must set up again
//   POST /api/portal-auth/forgot/request { email }                    -> emails a one-time reset code
//   POST /api/portal-auth/forgot/verify  { email, code }              -> clears password + authenticator, logs in to set them again
// First login is always by email code (proves the email). The client then sets a password and
// links an authenticator app; after that, email codes are no longer sent for that client.
import {
  json, bad, ensureSchema, sameOrigin, getSession, createSession, sessionCookie, audit,
  rateLimit, clientIp, cleanEmail, randomToken, safeEqual, nowIso, SESSION_MAX_MS,
  randomCode, hmac, sendEmail, OTP_TTL_MS, OTP_MAX_ATTEMPTS,
} from "../../_shared/portal.js";
import { ensurePasskeySchema, newChallenge, registerOptions, verifyRegistration, verifyLogin, deviceName } from "../../_shared/passkeys.js";
import { base32Encode, checkTotp, sealSecret, openSecret, hashPassword, passwordProblem } from "../../_shared/totp.js";

let ready = false;
export async function ensureClientAuth(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS client_auth (
    client_id INTEGER PRIMARY KEY, pass_hash TEXT, salt TEXT, totp_sealed TEXT, pending_sealed TEXT,
    enabled INTEGER NOT NULL DEFAULT 0, last_step INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`).run();
  ready = true;
}

const FAIL = "Email, password or code is not right.";

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env);
    await ensureClientAuth(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const route = (params.sub || []).join("/");
    const m = request.method;
    let b = {};
    if (m === "POST") { try { b = await request.json(); } catch {} }

    if (route === "login" && m === "POST") {
      const email = cleanEmail(b.email);
      const ip = clientIp(request);
      if (!(await rateLimit(env, "pa-ip:" + ip, 15, 15 * 60 * 1000)) ||
          !(await rateLimit(env, "pa-em:" + (email || "?"), 6, 15 * 60 * 1000))) {
        return bad("Too many attempts. Please wait 15 minutes.", 429);
      }
      const row = email ? await env.DB.prepare(
        "SELECT a.*, c.id AS cid, c.active FROM clients c JOIN client_auth a ON a.client_id = c.id WHERE c.email = ?").bind(email).first() : null;
      // always do the slow hash so a wrong email takes as long as a wrong password
      const h = await hashPassword(String(b.password || "").slice(0, 200), row && row.salt ? row.salt : "00".repeat(16));
      if (!row || !row.enabled || !row.active || !safeEqual(h, row.pass_hash)) {
        await audit(env, request, email || "?", "password_login_failed");
        return bad(FAIL, 401);
      }
      // Older logins set up with an authenticator app keep needing its code; new logins are password only.
      if (row.totp_sealed) {
        if (!String(b.code || "").trim()) return json({ error: "Enter the 6-digit code from your authenticator app.", needCode: true }, 401);
        const step = await checkTotp(await openSecret(env, row.totp_sealed), b.code, row.last_step);
        if (!step) { await audit(env, request, email, "password_login_bad_code"); return bad(FAIL, 401); }
        await env.DB.prepare("UPDATE client_auth SET last_step = ?, updated_at = ? WHERE client_id = ?").bind(step, nowIso(), row.cid).run();
      }
      const token = await createSession(env, request, email, "client", row.cid);
      await audit(env, request, email, "login_ok", row.totp_sealed ? "client (password + authenticator)" : "client (password)");
      return json({ ok: true, role: "client" }, 200, { "set-cookie": sessionCookie(token, Math.floor(SESSION_MAX_MS / 1000)) });
    }

    // ----- Face ID / fingerprint login (passkey) -----
    if (route === "passkey/login/options" && m === "POST") {
      await ensurePasskeySchema(env);
      if (!(await rateLimit(env, "pk-opt:" + clientIp(request), 40, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes.", 429);
      const u = new URL(request.url);
      return json({ challenge: await newChallenge(env, "login", null), rpId: u.hostname, timeout: 120000, userVerification: "required", allowCredentials: [] });
    }
    if (route === "passkey/login/finish" && m === "POST") {
      await ensurePasskeySchema(env);
      if (!(await rateLimit(env, "pk-ip:" + clientIp(request), 20, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes.", 429);
      const u = new URL(request.url);
      let pk;
      try { pk = await verifyLogin(env, { origin: u.origin, rpId: u.hostname, id: b.id, clientDataJSON: b.clientDataJSON, authenticatorData: b.authenticatorData, signature: b.signature }); }
      catch (e) {
        await audit(env, request, "?", "passkey_login_failed", String(e && e.message || e).slice(0, 80));
        return bad(/unknown passkey/.test(String(e && e.message)) ? "This Face ID / fingerprint login is no longer linked to a portal account. Log in with your password, then turn it on again." : "Face ID / fingerprint login did not work. Please try again, or use your password.", 401);
      }
      const c = await env.DB.prepare("SELECT id, email, active FROM clients WHERE id = ?").bind(pk.client_id).first();
      if (!c || !c.active) return bad("This account is not active.", 403);
      const token = await createSession(env, request, c.email, "client", c.id);
      await audit(env, request, c.email, "login_ok", "client (passkey: " + (pk.name || "device") + ")");
      return json({ ok: true, role: "client", email: c.email }, 200, { "set-cookie": sessionCookie(token, Math.floor(SESSION_MAX_MS / 1000)) });
    }

    // ----- forgot password / lost phone: prove the email again, then set up a new password + authenticator -----
    if (route === "forgot/request" && m === "POST") {
      const email = cleanEmail(b.email);
      if (!email) return bad("Please enter a valid email address.");
      if (!(await rateLimit(env, "fp-ip:" + clientIp(request), 6, 60 * 60 * 1000)) || !(await rateLimit(env, "fp-em:" + email, 3, 60 * 60 * 1000))) {
        return bad("Too many attempts. Please try again in an hour.", 429);
      }
      const generic = { ok: true, message: "If this email has a NextGen portal login, a 6-digit reset code is on its way. It expires in 10 minutes." };
      // also for clients who never got as far as choosing a password: the code lets them in to choose one
      const c = await env.DB.prepare("SELECT id, name FROM clients WHERE email = ? AND active = 1").bind(email).first();
      if (!c) { await audit(env, request, email, "reset_code_unknown"); return json(generic); }
      const code = randomCode();
      const key = "reset:" + email;
      const now = Date.now();
      await env.DB.batch([
        env.DB.prepare("UPDATE otps SET used = 1 WHERE email = ? AND used = 0").bind(key),
        env.DB.prepare("INSERT INTO otps (email, code_hash, expires_at, created_at) VALUES (?, ?, ?, ?)").bind(key, await hmac(env, `r:${email}:${code}`), now + OTP_TTL_MS, now),
      ]);
      await sendEmail(env, email, `Reset your NextGen portal login: ${code}`,
        `Dear ${c.name},\n\nSomeone asked to reset the login for your NextGen client portal. Your reset code is:\n\n${code}\n\nIt expires in 10 minutes. After entering it you will choose a new password.\n\nIf you did not ask for this, ignore this email and your login stays as it is. If it keeps happening, please tell us.\n\nNextGen Chartered Accountant`, { noCc: true });
      await audit(env, request, email, "reset_code_sent");
      return json(generic);
    }
    if (route === "forgot/verify" && m === "POST") {
      const email = cleanEmail(b.email);
      const code = String(b.code || "").replace(/\D/g, "");
      if (!email || code.length !== 6) return bad("Enter the 6-digit code from your email.");
      if (!(await rateLimit(env, "fpv-ip:" + clientIp(request), 15, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes.", 429);
      const key = "reset:" + email;
      const otp = await env.DB.prepare("SELECT * FROM otps WHERE email = ? AND used = 0 ORDER BY id DESC LIMIT 1").bind(key).first();
      if (!otp || otp.expires_at < Date.now()) return bad("This code has expired. Please ask for a new one.", 401);
      if (otp.attempts >= OTP_MAX_ATTEMPTS) { await env.DB.prepare("UPDATE otps SET used = 1 WHERE id = ?").bind(otp.id).run(); return bad("Too many wrong codes. Please ask for a new one.", 401); }
      await env.DB.prepare("UPDATE otps SET attempts = attempts + 1 WHERE id = ?").bind(otp.id).run();
      if (!safeEqual(await hmac(env, `r:${email}:${code}`), otp.code_hash)) { await audit(env, request, email, "reset_code_wrong"); return bad("That code is not right.", 401); }
      await env.DB.prepare("UPDATE otps SET used = 1 WHERE id = ?").bind(otp.id).run();
      const c = await env.DB.prepare("SELECT id, name FROM clients WHERE email = ? AND active = 1").bind(email).first();
      if (!c) return bad("This account is not active.", 403);
      const had = await env.DB.prepare("SELECT 1 FROM client_auth WHERE client_id = ? AND enabled = 1").bind(c.id).first();
      await env.DB.batch([
        env.DB.prepare("DELETE FROM client_auth WHERE client_id = ?").bind(c.id),
        env.DB.prepare("DELETE FROM sessions WHERE client_id = ?").bind(c.id),
      ]);
      try { await env.DB.prepare("DELETE FROM passkeys WHERE client_id = ?").bind(c.id).run(); } catch (e) {}
      const token = await createSession(env, request, email, "client", c.id);
      await audit(env, request, email, "client_login_reset_by_client");
      if (had) await sendEmail(env, email, "Your NextGen portal login was reset", `Dear ${c.name},\n\nYour client portal password and authenticator app were just reset, and you have been asked to set new ones. If this was not you, contact us straight away.\n\nNextGen Chartered Accountant`);
      if (had && env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Client reset their portal login: ${email}`, `${c.name} <${email}> reset their password and authenticator using an email code (IP ${clientIp(request)}).`);
      return json({ ok: true }, 200, { "set-cookie": sessionCookie(token, Math.floor(SESSION_MAX_MS / 1000)) });
    }

    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);

    if (route === "reset" && m === "POST") {
      if (s.role !== "admin") return bad("Not allowed.", 403);
      const email = cleanEmail(b.email);
      const c = email && await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(email).first();
      if (!c) return bad("No client with that email.", 404);
      await env.DB.batch([
        env.DB.prepare("DELETE FROM client_auth WHERE client_id = ?").bind(c.id),
        env.DB.prepare("DELETE FROM sessions WHERE client_id = ?").bind(c.id),
      ]);
      try { await env.DB.prepare("DELETE FROM passkeys WHERE client_id = ?").bind(c.id).run(); } catch (e) {}
      await audit(env, request, s.email, "client_login_reset", email);
      return json({ ok: true });
    }

    if (s.role !== "client") return bad("Not allowed.", 403);
    const row = await env.DB.prepare("SELECT * FROM client_auth WHERE client_id = ?").bind(s.client_id).first();

    if (route === "status" && m === "GET") {
      // Clients may postpone the authenticator only until their first payment (so they can sign, do the ID check and pay).
      let paid = null;
      try { paid = await env.DB.prepare("SELECT 1 FROM invoices WHERE client_id = ? AND status = 'paid' LIMIT 1").bind(s.client_id).first(); } catch (e) {}
      return json({ enabled: !!(row && row.enabled), canSkip: !paid });
    }

    // ----- passkeys: add, list, remove (logged-in client) -----
    if (route.startsWith("passkey/")) {
      await ensurePasskeySchema(env);
      const u = new URL(request.url);
      const mine = (await env.DB.prepare("SELECT id, cred_id, name, created_at, last_used FROM passkeys WHERE client_id = ? ORDER BY id").bind(s.client_id).all()).results;
      if (route === "passkey/list" && m === "GET") return json({ items: mine.map(({ cred_id, ...x }) => x) });
      if (route === "passkey/register/options" && m === "POST") {
        if (mine.length >= 10) return bad("You already have 10 devices. Remove one first.");
        if (!(await rateLimit(env, "pk-reg:" + s.client_id, 20, 60 * 60 * 1000))) return bad("Too many attempts. Please try later.", 429);
        const c = await env.DB.prepare("SELECT id, email, name FROM clients WHERE id = ?").bind(s.client_id).first();
        return json(registerOptions(u.hostname, c, await newChallenge(env, "register", s.client_id), mine));
      }
      if (route === "passkey/register/finish" && m === "POST") {
        let r;
        try { r = await verifyRegistration(env, { origin: u.origin, rpId: u.hostname, clientId: s.client_id, clientDataJSON: b.clientDataJSON, attestationObject: b.attestationObject }); }
        catch (e) { await audit(env, request, s.email, "passkey_add_failed", String(e && e.message || e).slice(0, 80)); return bad("Could not turn on Face ID / fingerprint login. Please try again."); }
        const name = deviceName(request.headers.get("user-agent"));
        await env.DB.prepare("INSERT INTO passkeys (client_id, cred_id, jwk, alg, sign_count, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
          .bind(s.client_id, r.credId, JSON.stringify(r.jwk), r.alg, r.signCount, name, nowIso()).run();
        await audit(env, request, s.email, "passkey_added", name);
        return json({ ok: true, name });
      }
      const del = route.match(/^passkey\/(\d+)\/delete$/);
      if (del && m === "POST") {
        await env.DB.prepare("DELETE FROM passkeys WHERE id = ? AND client_id = ?").bind(Number(del[1]), s.client_id).run();
        await audit(env, request, s.email, "passkey_removed", "#" + del[1]);
        return json({ ok: true });
      }
    }

    if (route === "setup/start" && m === "POST") {
      if (row && row.enabled) return bad("Your login is already set up.");
      const label0 = encodeURIComponent("NextGen Chartered Accountant:" + s.email);
      // Keep the same key for 24 hours, so logging in again or reloading does not invalidate a key already added to the app.
      if (row && row.pending_sealed && row.updated_at && Date.now() - Date.parse(row.updated_at) < 24 * 3600 * 1000) {
        try {
          const b32k = base32Encode(await openSecret(env, row.pending_sealed));
          return json({ secret: b32k.replace(/(.{4})/g, "$1 ").trim(),
            uri: `otpauth://totp/${label0}?secret=${b32k}&issuer=${encodeURIComponent("NextGen Chartered Accountant")}&algorithm=SHA1&digits=6&period=30` });
        } catch (e) { /* fall through and make a new key */ }
      }
      const secret = crypto.getRandomValues(new Uint8Array(20));
      const sealed = await sealSecret(env, secret);
      const now = nowIso();
      await env.DB.prepare(`INSERT INTO client_auth (client_id, pending_sealed, enabled, created_at, updated_at) VALUES (?, ?, 0, ?, ?)
        ON CONFLICT(client_id) DO UPDATE SET pending_sealed = excluded.pending_sealed, updated_at = excluded.updated_at`)
        .bind(s.client_id, sealed, now, now).run();
      const b32 = base32Encode(secret);
      const label = encodeURIComponent("NextGen Chartered Accountant:" + s.email);
      return json({ secret: b32.replace(/(.{4})/g, "$1 ").trim(),
        uri: `otpauth://totp/${label}?secret=${b32}&issuer=${encodeURIComponent("NextGen Chartered Accountant")}&algorithm=SHA1&digits=6&period=30` });
    }

    // Password only (no authenticator app) for every new login set-up.
    if (route === "setup/finish" && m === "POST") {
      if (row && row.enabled) return bad("Your login is already set up.");
      if (!(await rateLimit(env, "pa-setup:" + s.client_id, 10, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes.", 429);
      const problem = passwordProblem(b.password, s.email);
      if (problem) return bad(problem);
      const salt = randomToken(16), now = nowIso();
      await env.DB.prepare(`INSERT INTO client_auth (client_id, pass_hash, salt, totp_sealed, pending_sealed, enabled, last_step, created_at, updated_at)
        VALUES (?, ?, ?, NULL, NULL, 1, 0, ?, ?)
        ON CONFLICT(client_id) DO UPDATE SET pass_hash = excluded.pass_hash, salt = excluded.salt, totp_sealed = NULL, pending_sealed = NULL, enabled = 1, last_step = 0, updated_at = excluded.updated_at`)
        .bind(s.client_id, await hashPassword(b.password, salt), salt, now, now).run();
      await audit(env, request, s.email, "client_login_setup", "password only");
      return json({ ok: true });
    }

    return bad("Not found.", 404);
  } catch (e) {
    console.log("portal-auth error", e && e.message);
    return bad("Server error.", 500);
  }
}
