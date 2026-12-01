// Password login for partner firms (so a login does not need an email code every time).
//   POST /api/partner-auth/login      { email, password }   -> partner session cookie
//   POST /api/partner-auth/password   { password }          -> set or change own password (needs a partner session;
//                                                              the first one is set after an email-code login, and a
//                                                              forgotten one is replaced the same way)
// Passwords are stored as PBKDF2-SHA256 hashes (100,000 rounds, random salt per user).
import { json, bad, ensureSchema, sameOrigin, getSession, createSession, sessionCookie, audit, rateLimit, clientIp, safeEqual, randomToken, nowIso, cleanEmail, SESSION_MAX_MS } from "../../_shared/portal.js";
import { ensurePartnerSchema, partnerOfEmail } from "../../_shared/partners.js";
import { associateOfEmail } from "../../_shared/associates.js";

const ROUNDS = 100000;
async function hashPassword(password, saltHex) {
  const salt = new Uint8Array(saltHex.match(/../g).map(h => parseInt(h, 16)));
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, key, 256);
  return [...new Uint8Array(bits)].map(b => b.toString(16).padStart(2, "0")).join("");
}

export async function onRequestPost({ request, env, params }) {
  try {
    await ensureSchema(env); await ensurePartnerSchema(env);
    await env.DB.prepare("CREATE TABLE IF NOT EXISTS partner_logins (email TEXT PRIMARY KEY, pass_hash TEXT NOT NULL, salt TEXT NOT NULL, updated_at TEXT NOT NULL)").run();
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const route = (params.sub || []).join("/");
    let b = {}; try { b = await request.json(); } catch {}

    if (route === "login") {
      const email = cleanEmail(b.email) || "", password = String(b.password || "");
      const ip = clientIp(request);
      if (!(await rateLimit(env, "pl-ip:" + ip, 12, 15 * 60 * 1000)) || !(await rateLimit(env, "pl-em:" + email.slice(0, 80), 8, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes, or log in with an email code.", 429);
      const fail = async () => { await audit(env, request, email || "?", "partner_login_failed"); return bad("Wrong email or password. If you have not set a password yet, use \"Email me a code\".", 401); };
      if (!email || password.length < 1 || password.length > 200) return fail();
      const row = await env.DB.prepare("SELECT * FROM partner_logins WHERE email = ?").bind(email).first();
      const h = await hashPassword(password, row ? row.salt : "00".repeat(16)); // always hash, so an unknown email takes as long as a wrong password
      if (!row || !safeEqual(h, row.pass_hash)) return fail();
      // the same password login serves partner firms and associates
      const role = (await partnerOfEmail(env, email)) ? "partner" : (await associateOfEmail(env, email)) ? "associate" : null;
      if (!role) return fail(); // removed since the password was set
      const token = await createSession(env, request, email, role, null);
      await audit(env, request, email, "login_ok", role + " (password)");
      return json({ ok: true, role }, 200, { "set-cookie": sessionCookie(token, Math.floor(SESSION_MAX_MS / 1000)) });
    }

    if (route === "password") {
      const s = await getSession(env, request);
      if (!s) return bad("Please log in.", 401);
      if (s.role !== "partner" && s.role !== "associate") return bad("Not allowed.", 403);
      const password = String(b.password || "");
      if (password.length < 10 || password.length > 200) return bad("Password must be at least 10 characters.");
      if (password.toLowerCase().includes(s.email.split("@")[0].toLowerCase())) return bad("Password must not contain your email name.");
      if (/^(.)\1+$/.test(password) || /^(0123456789|1234567890|password.*|qwertyuiop.*)$/i.test(password)) return bad("Please choose a stronger password.");
      const salt = randomToken(16);
      await env.DB.prepare("INSERT INTO partner_logins (email, pass_hash, salt, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET pass_hash = excluded.pass_hash, salt = excluded.salt, updated_at = excluded.updated_at")
        .bind(s.email, await hashPassword(password, salt), salt, nowIso()).run();
      // sign out this person's other sessions
      await env.DB.prepare("DELETE FROM sessions WHERE email = ? AND token_hash != ?").bind(s.email, s.token_hash).run();
      await audit(env, request, s.email, "partner_password_set");
      return json({ ok: true });
    }
    return bad("Not found.", 404);
  } catch (e) {
    console.log("partner-auth error", e && e.message);
    return bad("Server error.", 500);
  }
}
