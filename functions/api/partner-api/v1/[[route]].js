// Partner API v1, for a partner's own system (server to server).
// Auth: "Authorization: Bearer ngp_..." (the key is made in the partner portal and shown once).
//   GET  /api/partner-api/v1/balance
//   GET  /api/partner-api/v1/cases                 newest first (?status=Completed to filter)
//   GET  /api/partner-api/v1/cases/P-0001
//   POST /api/partner-api/v1/cases                 { service, applicant_name, applicant_email, applicant_phone, note, consent: true }
// service is one of: sole_trader, ltd, ct, vat, paye. Money is in pence (GBP).
import { json, ensureSchema, rateLimit, clientIp } from "../../../_shared/portal.js";
import { ensurePartnerSchema, partnerOfKey, balanceOf, pricesOf, publicCase, createCase, syncCases, CASE_STATUSES } from "../../../_shared/partners.js";

const err = (status, code, message) => json({ error: { code, message } }, status);
const apiCase = c => { const p = publicCase(c); return { ref: p.ref, service: p.service, applicant_name: p.applicant_name, applicant_email: p.applicant_email, status: p.status, status_note: p.status_note, result: p.result,
  fee_pence: p.fee_pence, government_fee_pence: p.gov_pence, charged: p.charged, refunded: p.refunded, created_at: p.created_at, updated_at: p.updated_at, completed_at: p.completed_at }; };

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env); await ensurePartnerSchema(env);
    if (!(await rateLimit(env, "papi-ip:" + clientIp(request), 600, 60 * 60 * 1000))) return err(429, "rate_limited", "Too many requests. Try again later.");
    const auth = request.headers.get("authorization") || "";
    const p = await partnerOfKey(env, auth.startsWith("Bearer ") ? auth.slice(7).trim() : "");
    if (!p) return err(401, "unauthorized", "Missing or invalid API key.");
    if (p.status !== "active") return err(403, "account_not_active", "This partner account is not active.");
    if (!(await rateLimit(env, "papi:" + p.id, 1200, 60 * 60 * 1000))) return err(429, "rate_limited", "Too many requests. Try again later.");
    const route = (params.route || []).join("/");
    const m = request.method;
    let x;

    if (route === "balance" && m === "GET") {
      return json({ balance_pence: await balanceOf(env, p.id), currency: "GBP", prices: Object.fromEntries(Object.entries(pricesOf(p)).filter(([, s]) => s.on).map(([k, s]) => [k, { label: s.label, fee_pence: s.fee, government_fee_pence: s.gov }])) });
    }
    if (route === "cases" && m === "GET") {
      await syncCases(env, p.id);
      const status = new URL(request.url).searchParams.get("status");
      if (status && !CASE_STATUSES.includes(status)) return err(400, "bad_status", "status must be one of: " + CASE_STATUSES.join(", "));
      const r = await env.DB.prepare(`SELECT * FROM partner_cases WHERE partner_id = ?${status ? " AND status = ?" : ""} ORDER BY id DESC LIMIT 500`).bind(...(status ? [p.id, status] : [p.id])).all();
      return json({ cases: r.results.map(apiCase) });
    }
    if ((x = route.match(/^cases\/P-0*(\d+)$/i)) && m === "GET") {
      await syncCases(env, p.id);
      const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ? AND partner_id = ?").bind(Number(x[1]), p.id).first();
      if (!c) return err(404, "not_found", "No such case.");
      const ev = await env.DB.prepare("SELECT at, status, note FROM partner_events WHERE case_id = ? ORDER BY id").bind(c.id).all();
      return json({ case: apiCase(c), history: ev.results });
    }
    if (route === "cases" && m === "POST") {
      let b = {}; try { b = await request.json(); } catch { return err(400, "bad_json", "The body must be JSON."); }
      const r = await createCase(env, request, p, b, "api");
      if (r.error) return err(400, "invalid", r.error);
      return json({ ref: r.ref, started: r.started, status: r.started ? "ID check sent" : "Waiting for payment", needed_pence: r.needed }, 201);
    }
    return err(404, "not_found", "Unknown endpoint.");
  } catch (e) {
    console.log("partner api error", e && e.message);
    return err(500, "server_error", "Server error.");
  }
}
