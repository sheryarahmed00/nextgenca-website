// POST /api/enquiry  – the website enquiry form saves straight into the portal (Enquiries & Calls),
// at the same moment it is emailed through FormSubmit. Public, so: same-site only, honeypot, strict limits.
import { json, bad, ensureSchema, rateLimit, clientIp, nowIso, sendEmail } from "../_shared/portal.js";
import { ensureEnquirySchema, enqEmail, enqText, enqBody } from "../_shared/enquiries.js";

export async function onRequestPost({ request, env }) {
  try {
    const site = new URL(request.url).host;
    let from = "";
    try { from = new URL(request.headers.get("origin") || request.headers.get("referer") || "").host; } catch (e) {}
    if (from !== site && from !== "www." + site && "www." + from !== site) return bad("Not allowed.", 403);
    let b; try { b = await request.json(); } catch { return bad("Bad request."); }
    if (!b || typeof b !== "object") return bad("Bad request.");
    if (b._honey) return json({ ok: true });                      // bots fill the hidden box
    await ensureSchema(env);
    await ensureEnquirySchema(env);
    if (!(await rateLimit(env, "enq-ip:" + clientIp(request), 5, 60 * 60 * 1000))) return json({ ok: true });
    if (!(await rateLimit(env, "enq-all", 120, 60 * 60 * 1000))) return json({ ok: true });
    const email = enqEmail(b.email);
    if (!email || email.endsWith("@nextgenca.co.uk")) return bad("Enter a valid email.");
    const name = enqText(b.name, 120), phone = enqText(b.phone, 40), service = enqText(b.service, 150);
    const heard = enqText(b["How did you hear about us?"] === "Other" ? b["Other source"] : b["How did you hear about us?"], 150);
    const ad = enqText(b["Ad source"], 150);
    const extra = [b.type ? "Client type: " + enqText(b.type, 80) : "", heard ? "Heard about us: " + heard : "", ad ? "Ad source: " + ad : ""].filter(Boolean).join("\n");
    const query = enqBody([String(b.message || "").trim(), extra].filter(Boolean).join("\n\n"), 6000);
    if (!name || !query) return bad("Please fill in the form.");
    const now = nowIso();
    await env.DB.prepare(`INSERT INTO enquiries (email, name, phone, service, query, form_at, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, 'New', ?, ?)
        ON CONFLICT(email) DO UPDATE SET name = COALESCE(enquiries.name, excluded.name), phone = COALESCE(excluded.phone, enquiries.phone),
          service = COALESCE(excluded.service, enquiries.service), query = excluded.query,
          form_at = COALESCE(enquiries.form_at, excluded.form_at), updated_at = excluded.updated_at`)
      .bind(email, name, phone, service, query, now, now, now).run();
    // Our own email to the team (FormSubmit is no longer relied on). Reply goes straight to the visitor.
    const to = String(env.ENQUIRY_EMAIL || "info@nextgenca.co.uk").trim();
    const siteUrl = env.SITE_URL || "https://nextgenca.co.uk";
    try {
      await sendEmail(env, to, `Website enquiry from ${name}${service ? " – " + service : ""}`,
        `Name: ${name}\nEmail: ${email}\nPhone: ${phone || "-"}\nService: ${service || "-"}\n\n${query}\n\nIt is also in the portal: ${siteUrl}/portal-admin (Enquiries)\nReply to this email to answer ${name} directly.`,
        { toStaff: true, noCc: true, replyTo: email });
    } catch (e) { console.log("enquiry email failed", e && e.message); }
    return json({ ok: true, saved: true });
  } catch (e) {
    console.log("enquiry form failed", e && e.message);
    return json({ ok: true });   // never block the visitor: the email copy still goes through FormSubmit
  }
}
