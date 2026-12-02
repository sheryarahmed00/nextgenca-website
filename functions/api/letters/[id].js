// Public letter check used by /verify: returns the letter details encrypted with the letter's own key
// (the key is only in the QR code / link, never sent here). Unknown ids get 404 so the page can try the old files.
import { json, bad, ensureSchema, rateLimit, clientIp } from "../../_shared/portal.js";
import { ensureLetters, publicRecord } from "../../_shared/letters.js";

export async function onRequestGet({ request, env, params }) {
  try {
    const id = String(params.id || "");
    if (!/^[a-z2-7]{12}$/.test(id)) return bad("Not found.", 404);
    await ensureSchema(env); await ensureLetters(env);
    if (!(await rateLimit(env, "letter-ip:" + clientIp(request), 120, 60 * 60 * 1000))) return bad("Too many checks. Please try later.", 429);
    const row = await env.DB.prepare("SELECT * FROM letters WHERE id = ?").bind(id).first();
    if (!row) return bad("Not found.", 404);
    return json(await publicRecord(row));
  } catch (e) {
    console.log("letter check error", e && e.message);
    return bad("Something went wrong.", 500);
  }
}
