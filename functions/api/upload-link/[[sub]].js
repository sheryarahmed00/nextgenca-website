// Public side of upload links (see functions/_shared/upload-links.js). The token comes in the x-upload-token header.
import { json, bad, sameOrigin, ensureSchema } from "../../_shared/portal.js";
import { publicInfo, publicUpload, publicNote } from "../../_shared/upload-links.js";

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env);
    if (request.method !== "GET" && !sameOrigin(request)) return bad("Request blocked.", 403);
    const token = String(request.headers.get("x-upload-token") || "").trim();
    const sub = (params.sub || []).join("/");
    const out = r => r.error ? bad(r.error, r.status || 400) : json(r);
    if (sub === "info" && request.method === "GET") return out(await publicInfo(env, token));
    if (sub === "file" && request.method === "POST") return out(await publicUpload(env, request, token));
    if (sub === "note" && request.method === "POST") { let b = {}; try { b = await request.json(); } catch (e) {} return out(await publicNote(env, request, token, b)); }
    return bad("Not found.", 404);
  } catch (e) {
    console.log("upload link error", e && e.stack);
    return bad("Something went wrong. Please try again or email us.", 500);
  }
}
