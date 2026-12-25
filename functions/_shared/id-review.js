// Looking at a client's ID: the photos, and the two answers a person can give.
//   approve: the ID is fine. A new client with an accepted quote then gets the engagement letter and invoice (as before); for everyone else nothing is sent.
//   reject:  this ID is not good enough. The client is asked for a new one. The client is not turned away, and the old file stays on record.
import { nowIso, sendEmail, audit, cleanText } from "./portal.js";
import { ensureKycRule } from "./kyc.js";
import { acceptedQuoteFor, invoiceFromQuote, ensureKycTable } from "./autoflow.js";

const one = (env, q, ...b) => env.DB.prepare(q).bind(...b).first();
async function look(env, id) {
  await ensureKycRule(env); await ensureKycTable(env);
  const c = await one(env, "SELECT * FROM clients WHERE id = ?", id); if (!c) return null;
  const docs = (await env.DB.prepare("SELECT id, title, category, filename, content_type, created_at FROM documents WHERE client_id = ? AND category IN ('kyc_id','kyc_address') ORDER BY category DESC, id DESC").bind(id).all()).results;
  return { c, docs, q: c.stage === "review" ? await acceptedQuoteFor(env, c.id, c.email) : null };
}
export async function idReview(env, id) {
  const x = await look(env, id); if (!x) return null; const { c, docs, q } = x;
  const auto = await one(env, "SELECT status, summary FROM kyc_checks WHERE client_id = ? ORDER BY id DESC LIMIT 1", id);
  return { id: c.id, name: c.name, company: c.company || "", client_no: c.client_no, stage: c.stage, checked_at: c.id_checked_at, checked_by: c.id_checked_by, asked: c.id_again || "", auto: auto && auto.status !== "Expired" ? auto : null,
    docs: docs.map(d => ({ id: d.id, title: d.title, address: d.category === "kyc_address", name: d.filename, type: d.content_type || "", at: d.created_at })),
    // what Approve does next, said before anyone presses it
    next: c.stage !== "review" ? "none" : !q ? "fee" : q.kind === "invite" ? "invite" : "invoice", quote: q ? { number: q.number, service: q.service, fee_pence: q.fee_pence } : null };
}
export async function idApprove(env, request, id, by) {
  const x = await look(env, id); if (!x) return { error: "Client not found.", status: 404 }; const { c, docs, q } = x;
  if (!docs.some(d => d.category === "kyc_id")) return { error: "There is no ID to approve. Ask the client for it first." };
  if (c.id_checked_at) return { error: "This ID is already approved." };
  // two people pressing at once: only the first goes on
  const first = await env.DB.prepare("UPDATE clients SET id_checked_at = ?, id_checked_by = ?, id_again = NULL WHERE id = ? AND id_checked_at IS NULL").bind(nowIso(), by, id).run();
  if (!first.meta.changes) return { error: "This ID is already approved." };
  await audit(env, request, by, "id_checked", "client#" + id);
  if (c.stage !== "review") return { ok: true, sent: "none" };
  if (!q) return { ok: true, sent: "fee" };
  try {
    try { await env.DB.prepare("UPDATE clients SET id_skipped = 0 WHERE id = ?").bind(id).run(); } catch (e) {}
    const r = await invoiceFromQuote(env, request, await one(env, "SELECT * FROM clients WHERE id = ?", id), q, by, true);
    return { ok: true, sent: q.kind === "invite" ? "invite" : "invoice", invoice: r && r.invoice };
  } catch (e) { console.log("after id approval", e && e.message); return { ok: true, sent: "failed" }; }
}
export async function idReject(env, request, id, by, reason) {
  const why = cleanText(reason, 300); if (why.length < 3) return { error: "Choose or write the reason. The client sees it." };
  const x = await look(env, id); if (!x) return { error: "Client not found.", status: 404 }; const { c, docs } = x;
  if (c.id_checked_at) return { error: "This ID is already approved." };
  if (!docs.some(d => d.category === "kyc_id")) return { error: "The client was already asked for a new ID." };
  if (!["review", "active"].includes(c.stage) || !c.active) return { error: "This client's portal is not open, so a new ID cannot be sent in it." };
  await env.DB.batch([
    env.DB.prepare("UPDATE documents SET category = 'kyc_rejected' WHERE client_id = ? AND category = 'kyc_id'").bind(id),
    env.DB.prepare("UPDATE clients SET id_again = ?, stage = CASE WHEN stage = 'review' THEN 'kyc' ELSE stage END WHERE id = ?").bind(why, id),
  ]);
  await audit(env, request, by, "id_rejected", `client#${id} ${why}`);
  const sent = await sendEmail(env, c.email, "Please send a new photo of your ID", `Dear ${c.name},\n\nThank you for sending your ID. We could not accept it: ${why.replace(/[.\s]+$/, "")}.\n\nPlease log in to your client portal and add a new photo or PDF. It takes about a minute: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nUK rules ask accountants to check who their clients are, so we need it before we can finish your work. If you have a question, just reply to this email.\n\nKind regards,\nNextGen Chartered Accountant`);
  return { ok: true, emailed: sent !== false };
}
