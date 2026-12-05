// Staff username + password login for the portal admin dashboard.
//   POST /api/staff/login      { username, password }          -> admin session cookie
//   GET  /api/staff/me                                          -> { username } for the logged-in admin
//   POST /api/staff/password   { username, password }          -> set/change own username + password
//                              (needs an admin session, so the very first password is set
//                               after one email-code login; nobody can pre-claim an account)
// Passwords are stored as PBKDF2-SHA256 hashes (100,000 rounds, random salt). Accounts only
// work while the linked email is still in ADMIN_EMAILS.
import {
  json, bad, ensureSchema, sameOrigin, getSession, createSession, sessionCookie, audit,
  rateLimit, clientIp, isAdminEmail, safeEqual, randomToken, nowIso, SESSION_MAX_MS, sendEmail, readCookie, SESSION_COOKIE, keepSignedInEmails,
} from "../../_shared/portal.js";
import { ensurePasskeySchema, newChallenge, registerOptions, verifyRegistration, verifyLogin, deviceName } from "../../_shared/passkeys.js";

const ROUNDS = 100000;
let ready = false;
async function ensureStaff(env) {
  if (ready) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS staff_logins (
    username TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, pass_hash TEXT NOT NULL, salt TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`).run();
  // must_change = 1 -> next login is forced to pick a new password. Existing rows get 1 once, when the column is added.
  try { await env.DB.prepare("ALTER TABLE staff_logins ADD COLUMN must_change INTEGER NOT NULL DEFAULT 1").run(); } catch (e) {}
  ready = true;
}

async function hashPassword(password, saltHex) {
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, key, 256);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, "0")).join("");
}

const cleanUser = v => String(v || "").trim().toLowerCase();
const USER_RE = /^[a-z][a-z0-9._-]{2,23}$/;

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env);
    await ensureStaff(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const route = (params.sub || []).join("/");
    const m = request.method;
    let b = {};
    if (m === "POST") { try { b = await request.json(); } catch {} }

    if (route === "login" && m === "POST") {
      const username = cleanUser(b.username);
      const password = String(b.password || "");
      const ip = clientIp(request);
      if (!(await rateLimit(env, "staff-ip:" + ip, 10, 15 * 60 * 1000)) ||
          !(await rateLimit(env, "staff-user:" + username.slice(0, 30), 8, 15 * 60 * 1000))) {
        return bad("Too many attempts. Please wait 15 minutes.", 429);
      }
      const fail = async () => { await audit(env, request, username || "?", "staff_login_failed"); return bad("Wrong username or password.", 401); };
      if (!USER_RE.test(username) || password.length < 1 || password.length > 200) return fail();
      const row = await env.DB.prepare("SELECT * FROM staff_logins WHERE username = ?").bind(username).first();
      // always hash, so a wrong username takes as long as a wrong password
      const h = await hashPassword(password, row ? row.salt : "00".repeat(16));
      if (!row || !safeEqual(h, row.pass_hash) || !isAdminEmail(env, row.email)) return fail();
      const token = await createSession(env, request, row.email, "admin", null);
      await audit(env, request, row.email, "login_ok", "admin (username " + username + ")");
      return json({ ok: true, role: "admin" }, 200, { "set-cookie": sessionCookie(token, Math.floor(SESSION_MAX_MS / 1000)) });
    }

    // ----- Face ID / fingerprint login for staff -----
    if (route === "passkey/login/options" && m === "POST") {
      await ensurePasskeySchema(env);
      if (!(await rateLimit(env, "spk-opt:" + clientIp(request), 30, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes.", 429);
      return json({ challenge: await newChallenge(env, "staff-login", null), rpId: new URL(request.url).hostname, timeout: 120000 });
    }
    if (route === "passkey/login/finish" && m === "POST") {
      await ensurePasskeySchema(env);
      if (!(await rateLimit(env, "spk-ip:" + clientIp(request), 15, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes.", 429);
      const u = new URL(request.url);
      let pk;
      try { pk = await verifyLogin(env, { origin: u.origin, rpId: u.hostname, id: b.id, clientDataJSON: b.clientDataJSON, authenticatorData: b.authenticatorData, signature: b.signature, kind: "staff-login", table: "staff_passkeys" }); }
      catch (e) { await audit(env, request, "?", "staff_passkey_failed", String(e && e.message || e).slice(0, 80)); return bad("Face ID / fingerprint login did not work. Use your username and password.", 401); }
      if (!isAdminEmail(env, pk.email)) return bad("This staff account is no longer active.", 403);
      const token = await createSession(env, request, pk.email, "admin", null);
      await audit(env, request, pk.email, "login_ok", "admin (passkey: " + (pk.name || "device") + ")");
      return json({ ok: true, role: "admin" }, 200, { "set-cookie": sessionCookie(token, Math.floor(SESSION_MAX_MS / 1000)) });
    }

    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);
    if (s.role !== "admin") return bad("Not allowed.", 403);

    if (route.startsWith("passkey/")) {
      await ensurePasskeySchema(env);
      const u = new URL(request.url);
      const mine = (await env.DB.prepare("SELECT id, cred_id, name, created_at, last_used FROM staff_passkeys WHERE email = ? ORDER BY id").bind(s.email).all()).results;
      if (route === "passkey/list" && (m === "GET" || m === "POST")) return json({ items: mine.map(({ cred_id, ...x }) => x) });
      if (route === "passkey/register/options" && m === "POST") {
        if (mine.length >= 10) return bad("You already have 10 devices. Remove one first.");
        const hex = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s.email)))].slice(0, 12).map(x => x.toString(16).padStart(2, "0")).join("");
        const st = await env.DB.prepare("SELECT username FROM staff_logins WHERE email = ?").bind(s.email).first();
        return json(registerOptions(u.hostname, { userId: "ngs-" + hex, email: (st && st.username) || s.email, name: "NextGen staff · " + s.email }, await newChallenge(env, "staff-register", null, s.email), mine));
      }
      if (route === "passkey/register/finish" && m === "POST") {
        let r;
        try { r = await verifyRegistration(env, { origin: u.origin, rpId: u.hostname, who: s.email, kind: "staff-register", clientDataJSON: b.clientDataJSON, attestationObject: b.attestationObject }); }
        catch (e) { await audit(env, request, s.email, "staff_passkey_add_failed", String(e && e.message || e).slice(0, 80)); return bad("Could not turn on Face ID / fingerprint login. Please try again."); }
        const name = deviceName(request.headers.get("user-agent"));
        await env.DB.prepare("INSERT INTO staff_passkeys (email, cred_id, jwk, alg, sign_count, name, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(s.email, r.credId, JSON.stringify(r.jwk), r.alg, r.signCount, name, nowIso()).run();
        await audit(env, request, s.email, "staff_passkey_added", name);
        return json({ ok: true, name });
      }
      const del = route.match(/^passkey\/(\d+)\/delete$/);
      if (del && m === "POST") {
        await env.DB.prepare("DELETE FROM staff_passkeys WHERE id = ? AND email = ?").bind(Number(del[1]), s.email).run();
        await audit(env, request, s.email, "staff_passkey_removed", "#" + del[1]);
        return json({ ok: true });
      }
    }

    if (route === "me" && m === "GET") {
      const row = await env.DB.prepare("SELECT username, must_change FROM staff_logins WHERE email = ?").bind(s.email).first();
      // no password at all is fine (email code + Face ID); only a temporary password must be changed
      return json({ email: s.email, username: row ? row.username : null, mustChange: !!(row && row.must_change), canKeep: keepSignedInEmails(env).includes(s.email.toLowerCase()), keep: s.keep === 1 });
    }
    // Keep this computer signed in: only for the people allowed, only this one session (this browser on this device)
    if (route === "keep" && m === "POST") {
      if (!keepSignedInEmails(env).includes(s.email.toLowerCase())) return bad("This option is not available for your login.", 403);
      const on = !!b.on;
      await env.DB.prepare("UPDATE sessions SET keep = ?, created_at = CASE WHEN ? = 1 THEN created_at ELSE ? END WHERE token_hash = ?").bind(on ? 1 : 0, on ? 1 : 0, Date.now(), s.token_hash).run();
      await audit(env, request, s.email, on ? "keep_signed_in_on" : "keep_signed_in_off", (request.headers.get("user-agent") || "").slice(0, 120));
      const token = readCookie(request, SESSION_COOKIE);
      return json({ ok: true, keep: on }, 200, { "Set-Cookie": sessionCookie(token, on ? 400 * 24 * 3600 : Math.floor(SESSION_MAX_MS / 1000)) });
    }

    if (route === "password" && m === "POST") {
      const username = cleanUser(b.username);
      const password = String(b.password || "");
      if (!USER_RE.test(username)) return bad("Username: 3 to 24 letters or numbers, starting with a letter.");
      if (password.length < 10 || password.length > 200) return bad("Password must be at least 10 characters.");
      if (password.toLowerCase().includes(username)) return bad("Password must not contain the username.");
      const taken = await env.DB.prepare("SELECT email FROM staff_logins WHERE username = ?").bind(username).first();
      if (taken && taken.email !== s.email) return bad("That username is taken.");
      const old = await env.DB.prepare("SELECT pass_hash, salt FROM staff_logins WHERE email = ?").bind(s.email).first();
      if (old && safeEqual(await hashPassword(password, old.salt), old.pass_hash)) return bad("Please choose a new password, not the old one.");
      const salt = randomToken(16);
      const hash = await hashPassword(password, salt);
      const now = nowIso();
      await env.DB.batch([
        env.DB.prepare("DELETE FROM staff_logins WHERE email = ?").bind(s.email),
        env.DB.prepare("INSERT INTO staff_logins (username, email, pass_hash, salt, created_at, updated_at, must_change) VALUES (?, ?, ?, ?, ?, ?, 0)")
          .bind(username, s.email, hash, salt, now, now),
        // sign out every other session of this person
        env.DB.prepare("DELETE FROM sessions WHERE email = ? AND token_hash != ?").bind(s.email, s.token_hash),
      ]);
      await audit(env, request, s.email, "staff_password_set", "username " + username);
      return json({ ok: true, username });
    }

    // ----- the team: who can log in, and resetting someone else's login -----
    if (route === "team" && m === "GET") {
      await ensurePasskeySchema(env);
      const emails = String(env.ADMIN_EMAILS || "").toLowerCase().split(",").map(x => x.trim()).filter(Boolean);
      const items = [];
      for (const e of emails) {
        const row = await env.DB.prepare("SELECT username FROM staff_logins WHERE email = ?").bind(e).first();
        const pk = (await env.DB.prepare("SELECT COUNT(*) AS n FROM staff_passkeys WHERE email = ?").bind(e).first()).n;
        items.push({ email: e, username: row ? row.username : null, hasPassword: !!row, passkeys: pk, you: e === s.email });
      }
      return json({ items });
    }
    // Reset: removes their password and Face ID devices and signs them out everywhere. They log in again with a
    // code sent to their staff email and can turn Face ID on again. Not for your own account.
    if (route === "team/reset" && m === "POST") {
      await ensurePasskeySchema(env);
      const email = String(b.email || "").trim().toLowerCase();
      if (!isAdminEmail(env, email)) return bad("That is not a staff email.");
      if (email === s.email) return bad("You cannot reset your own login here.");
      await env.DB.batch([
        env.DB.prepare("DELETE FROM staff_logins WHERE email = ?").bind(email),
        env.DB.prepare("DELETE FROM staff_passkeys WHERE email = ?").bind(email),
        env.DB.prepare("DELETE FROM sessions WHERE email = ?").bind(email),
      ]);
      await audit(env, request, s.email, "staff_login_reset", email);
      const site = env.SITE_URL || "https://nextgenca.co.uk";
      await sendEmail(env, email, "Your NextGen staff login has been reset",
        `Hello,\n\nYour login to the NextGen staff portal has been reset by ${s.email}. You no longer need a password.\n\nTo log in:\n1. Open ${site}/staff-login\n2. Press "Log in with a code sent to your staff email" and enter ${email}\n3. Type the 6-digit code from the email you receive\n4. When asked, turn on Face ID (or fingerprint) – next time you can log in with your face alone.\n\nIf you did not expect this, tell ${s.email} straight away.\n\nNextGen Chartered Accountant`, { noCc: true });
      return json({ ok: true });
    }

    return bad("Not found.", 404);
  } catch (e) {
    console.log("staff error", e && e.message);
    return bad("Server error.", 500);
  }
}
