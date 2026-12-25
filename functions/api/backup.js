// POST /api/backup  – called by the backup script in Sheryar's Google account, nobody else.
// Auth: a Google ID token from ScriptApp.getIdentityToken() for sheryar@nextgenca.co.uk, pinned to the first script that connects
// within 24 hours of the backup password being set. Everything returned is already encrypted for the owner of that password.
import { json, bad, ensureSchema, nowIso, audit, rateLimit, clientIp } from "../_shared/portal.js";
import { verifyGoogleIdToken } from "../_shared/google-id.js";
import { BACKUP_OWNER, getState, setState, dbPart, fileList, filePart, saveReport } from "../_shared/backup.js";
import { maybeSyncAlert } from "../_shared/sync.js";

const bin = (body, headers = {}) => new Response(body, { headers: { "content-type": "application/octet-stream", "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers } });
export async function onRequestPost({ request, env }) {
  try {
    await ensureSchema(env);
    const token = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const local = new URL(request.url).hostname === "localhost" && env.TEST_GOOGLE_KEYS;
    const claims = token.split(".").length === 3 ? await verifyGoogleIdToken(token, local ? JSON.parse(env.TEST_GOOGLE_KEYS) : undefined) : null;
    if (!claims || String(claims.email).toLowerCase() !== BACKUP_OWNER) {
      await rateLimit(env, "bk-bad:" + clientIp(request), 100, 36e5);
      return bad("Not allowed.", 403);
    }
    const st = await getState(env);
    if (!st.pub) return bad("Set the backup password in the portal first (Settings, Backup).", 409);
    if (!st.aud) {
      if (Date.now() > Number(st.pin_until || 0)) return bad("The connection window has closed. Press Reconnect in the portal (Settings, Backup).", 403);
      await setState(env, "aud", String(claims.aud)); st.aud = String(claims.aud);
      await audit(env, request, BACKUP_OWNER, "backup_connected");
    }
    if (st.aud !== String(claims.aud)) return bad("Not allowed.", 403);
    let b; try { b = await request.json(); } catch { return bad("Bad JSON."); }
    const pub = JSON.parse(st.pub);
    if (b.op === "start") await maybeSyncAlert(env); // this script runs every hour: a second pair of eyes on the mailbox sync
    if (b.op === "start") return json({ keyId: st.key_id, keyFile: { v: 1, about: "NextGen backup key. Useless without the backup password.", keyId: st.key_id, made: st.set_at, ...JSON.parse(st.wrapped) }, at: nowIso() });
    if (b.op === "db") { const r = await dbPart(env, pub, String(b.cursor || "")); return bin(r.body, { "x-next": r.next }); }
    if (b.op === "list") return json(await fileList(env, String(b.cursor || "")));
    if (b.op === "file") { const r = await filePart(env, pub, String(b.k || "")); return r ? bin(r) : bad("File not found.", 404); }
    if (b.op === "done") { const r = await saveReport(env, b); if (r.ok) await audit(env, request, BACKUP_OWNER, "backup_done", `${r.files} files (${r.added} new)`); return json({ ok: true }); }
    return bad("Unknown request.");
  } catch (e) {
    console.log("backup error", e && e.message);
    return bad("Something went wrong: " + String(e && e.message || "").slice(0, 120), 500);
  }
}
