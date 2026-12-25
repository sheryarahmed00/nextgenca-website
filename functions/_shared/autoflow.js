// Automatic ID check (Didit). A passed check goes to the admin "To do" list so the fee can be set;
// failed or flagged checks go there too, marked for review.
//
// Cloudflare variables:
//   DIDIT_API_KEY         secret, from Didit console (API & Webhooks)
//   DIDIT_WEBHOOK_SECRET  secret, the webhook "secret shared key" from Didit
//   DIDIT_WORKFLOW_ID     text, the KYC workflow ID from Didit console
import { startWorkWithDeadline } from "./reminders.js";
import {
  nowIso, gbp, sendEmail, audit, getSettings, bankOn, renderLetter, sha256, nextInvoiceNumber, nextNumber, DEFAULT_LETTER, files, randomToken,
} from "./portal.js";

// Creates the engagement letter, the invoice and the document checklist, then emails the client.
// "Year ends 30 Sep 2025 and 23 Sep 2026" is two pieces of work: one line per year, fee shared equally.
export function splitYears(period, pence) {
  const m = /^(years? (?:ends?|ended)) (.+)$/i.exec(String(period || "").trim());
  const parts = m ? m[2].split(/\s*(?:,|\band\b|&)\s*/i).filter(Boolean) : [];
  if (parts.length < 2 || parts.length > 6) return [{ period: period || null, pence }];
  const each = pence ? Math.floor(pence / parts.length) : 0;
  return parts.map((p, i) => ({ period: "Year ended " + p, pence: pence ? (i === parts.length - 1 ? pence - each * (parts.length - 1) : each) : 0 }));
}
const fmtFee = p => p ? "£" + (p / 100).toFixed(2) : null;
export async function addWorkForAgreement(env, clientId, service, period, docsNeeded, pence) {
  const now = nowIso();
  for (const part of splitYears(period, pence)) {
    const have = await env.DB.prepare("SELECT id FROM services WHERE client_id = ? AND service = ? AND COALESCE(period, '') = COALESCE(?, '') AND status NOT IN ('Submitted', 'Completed')").bind(clientId, service, part.period).first();
    if (have) { await env.DB.prepare("UPDATE services SET fee = ? WHERE id = ? AND (fee IS NULL OR fee = '')").bind(fmtFee(part.pence), have.id).run(); continue; }
    await env.DB.prepare("INSERT INTO services (client_id, service, period, notes, status, start_date, fee, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(clientId, service, part.period, docsNeeded ? "Waiting for your documents." : null, docsNeeded ? "Waiting for client" : "Not started", now.slice(0, 10), fmtFee(part.pence), now, now).run();
  }
}
// The engagement letter text for a client and a piece of work (also shown with a quote when it is sent with the letter).
export async function letterFor(env, { name, company, service, period, scope, pence, date }) {
  const st = await getSettings(env);
  return renderLetter(st.letter_template || DEFAULT_LETTER, {
    date: (date ? new Date(date) : new Date()).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }),
    name, company, service, period, scope: scope || "", fee: gbp(pence),
  });
}
export async function sendAgreementAndInvoice(env, request, c, { service, period, scope, pence, checklist, actor, idChecked, prepaid, signed }) {
  // signed: the client already read and signed this exact letter when accepting the quote
  const letter = signed && signed.text ? signed.text : await letterFor(env, { name: c.name, company: c.company, service, period, scope, pence });
  const now = nowIso();
  // An agreement is always created together with its invoice. One left without an invoice comes from a failed attempt: remove it so the client never sees a duplicate.
  await env.DB.prepare("DELETE FROM engagements WHERE client_id = ? AND status = 'sent' AND NOT EXISTS (SELECT 1 FROM invoices i WHERE i.engagement_id = engagements.id)").bind(c.id).run();
  const e = await env.DB.prepare("INSERT INTO engagements (client_id, service, period, scope, fee_pence, letter_text, letter_hash, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'sent', ?)")
    .bind(c.id, service, period || null, scope || null, pence, letter, await sha256(letter), now).run();
  const eid = e.meta.last_row_id;
  if (signed && signed.text) await env.DB.prepare("UPDATE engagements SET status = 'signed', signed_name = ?, signed_at = ?, signed_ip = ?, signed_ua = ? WHERE id = ?").bind(signed.name, signed.at, signed.ip, signed.ua, eid).run();
  let number;
  try {
    number = await nextInvoiceNumber(env);
    await env.DB.prepare("INSERT INTO invoices (number, client_id, engagement_id, description, amount_pence, status, created_at) VALUES (?, ?, ?, ?, ?, 'unpaid', ?)")
      .bind(number, c.id, eid, service + (period ? " (" + period + ")" : ""), pence, now).run();
  } catch (err) {
    await env.DB.prepare("DELETE FROM engagements WHERE id = ?").bind(eid).run();
    throw err;
  }
  // Fee already received before the quote was sent: the invoice is issued as paid, so the client only signs.
  if (prepaid) await env.DB.prepare("UPDATE invoices SET status = 'paid', paid_at = ?, paid_method = 'paid before quote' WHERE number = ?").bind(now, number).run();
  const items = (checklist || []).map(x => String(x).trim().slice(0, 150)).filter(Boolean).slice(0, 30);
  if (items.length) await env.DB.batch(items.map(label => env.DB.prepare("INSERT INTO checklist (client_id, engagement_id, label, created_at) VALUES (?, ?, ?, ?)").bind(c.id, eid, label, now)));
  await env.DB.prepare("UPDATE clients SET stage = 'active', active = 1 WHERE id = ?").bind(c.id).run();
  // every agreement is a piece of work: list it under "Work and status" (unless the same work is already there, e.g. created with its deadline)
  await addWorkForAgreement(env, c.id, service, period, items.length, pence);
  await audit(env, request, actor, idChecked ? "kyc_approved_and_agreement_sent" : "agreement_sent", `client#${c.id} ${service} ${gbp(pence)} ${number}${prepaid ? " (already paid)" : ""}`);
  if (signed && signed.text) {
    const st = await getSettings(env);
    await sendEmail(env, c.email, prepaid ? "Your NextGen portal is ready" : "Your NextGen invoice is ready",
      `Dear ${c.name},\n\n${idChecked ? "Thank you, your ID has been checked. " : ""}Thank you for signing the engagement letter for ${service}. ${prepaid ? "We have already received your payment, so you can upload your documents in your client portal now." : "Your invoice " + number + " (" + gbp(pence) + ") is ready in your client portal. You can pay by " + (bankOn(env, st) ? "bank transfer (0 charges), " : "") + "card, Apple Pay or Google Pay, then upload your documents."}\n\n${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nA copy of the signed letter is in the portal under Agreements.\n\nKind regards,\nNextGen Chartered Accountant`);
  } else
  await sendEmail(env, c.email, prepaid ? "Your NextGen agreement is ready to sign" : "Your NextGen agreement and invoice are ready",
    `Dear ${c.name},\n\n${idChecked ? "Thank you, your ID has been checked. " : ""}Your agreement${prepaid ? "" : " and invoice"} for ${service} (${gbp(pence)}) ${prepaid ? "is" : "are"} ready in your client portal.${prepaid ? " We have already received your payment, thank you (receipt: invoice " + number + ", paid)." : ""}\n\n1. Read and sign the agreement\n${prepaid ? "" : "2. Pay the invoice (" + number + ")\n"}${prepaid ? "2" : "3"}. Upload the documents on your checklist\n\nIt takes about 2 minutes on your phone: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
  return { engagement_id: eid, invoice: number };
}

// ---------- Didit ----------
let kycReady = false;
export async function ensureKycTable(env) {
  if (kycReady) return;
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS kyc_checks (id INTEGER PRIMARY KEY AUTOINCREMENT, client_id INTEGER NOT NULL, provider TEXT NOT NULL, session_id TEXT NOT NULL UNIQUE, status TEXT NOT NULL, summary TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`).run();
  for (const col of ["details TEXT", "media_saved INTEGER NOT NULL DEFAULT 0", "url TEXT"]) { try { await env.DB.prepare("ALTER TABLE kyc_checks ADD COLUMN " + col).run(); } catch (e) { /* already there */ } }
  kycReady = true;
}
// Values pasted into Cloudflare can carry a stray space or line break; trim them.
const strip = v => String(v || "").replace(/[\s\u0000-\u001f\u007f\u200b-\u200d\ufeff]/g, "");
const dkey = env => strip(env.DIDIT_API_KEY);
const dflow = env => strip(env.DIDIT_WORKFLOW_ID);
// Says, without revealing anything secret, whether the saved Didit settings look usable.
export function diditState(env) {
  const k = dkey(env), w = dflow(env);
  if (!k || !w) return "off";
  if (/[^\x21-\x7e]/.test(k)) return `key_has_invalid_characters(len=${k.length},bad=${(k.match(/[^\x21-\x7e]/g) || []).length})`;
  if (!/^[0-9a-f-]{36}$/i.test(w)) return `workflow_id_not_a_uuid(len=${w.length})`;
  return "ok";
}
export const diditOn = env => !!(dkey(env) && dflow(env));

// Live check that Didit accepts the saved key (asks for a session that does not exist: 404 = key accepted).
export async function diditPing(env) {
  const state = diditState(env);
  if (state !== "ok") return state;
  const r = await fetch("https://verification.didit.me/v3/session/00000000-0000-4000-8000-000000000000/decision/", { headers: { "x-api-key": dkey(env) } });
  return r.status === 401 || r.status === 403 ? "key_rejected_" + r.status : "key_accepted_" + r.status;
}

export async function diditStart(env, c, origin) {
  const state = diditState(env);
  if (state !== "ok") throw new Error("Didit settings: " + state);
  await ensureKycTable(env);
  const r = await fetch("https://verification.didit.me/v3/session/", {
    method: "POST",
    headers: { "x-api-key": dkey(env), "content-type": "application/json" },
    body: JSON.stringify({
      workflow_id: dflow(env),
      vendor_data: `client-${c.id}`,
      callback: `${origin}/portal?kyc=done`,
      callback_method: "both",
      metadata: { client_id: String(c.id) },
      language: "en",
      contact_details: { email: c.email, send_notification_emails: false },
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.url || !j.session_id) { console.log("didit create failed", r.status, JSON.stringify(j)); throw new Error(`Didit ${r.status}: ${JSON.stringify(j).slice(0, 300)}`); }
  const now = nowIso();
  await env.DB.prepare("INSERT INTO kyc_checks (client_id, provider, session_id, status, created_at, updated_at) VALUES (?, 'didit', ?, ?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET updated_at = excluded.updated_at")
    .bind(c.id, j.session_id, j.status || "Not Started", now, now).run();
  return j.url;
}

// A Didit session that is not tied to a client record (used for the director of a partner firm).
export async function diditSession(env, vendor, callback, email) {
  const state = diditState(env);
  if (state !== "ok") throw new Error("Didit settings: " + state);
  const r = await fetch("https://verification.didit.me/v3/session/", {
    method: "POST",
    headers: { "x-api-key": dkey(env), "content-type": "application/json" },
    body: JSON.stringify({ workflow_id: dflow(env), vendor_data: vendor, callback, callback_method: "both", metadata: { vendor }, language: "en", contact_details: { email, send_notification_emails: false } }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.url || !j.session_id) { console.log("didit create failed", r.status, JSON.stringify(j)); throw new Error(`Didit ${r.status}: ${JSON.stringify(j).slice(0, 300)}`); }
  return j;
}

export async function diditDecision(env, sessionId) {
  const r = await fetch(`https://verification.didit.me/v3/session/${encodeURIComponent(sessionId)}/decision/`, { headers: { "x-api-key": dkey(env) } });
  if (!r.ok) { console.log("didit decision failed", r.status); return null; }
  return r.json();
}

function summarise(d) {
  if (!d) return "";
  const parts = [];
  for (const k of ["id_verifications", "liveness_checks", "face_matches", "aml_screenings"]) {
    const arr = d[k] || (d[k.replace(/s$/, "")] ? [d[k.replace(/s$/, "")]] : []);
    for (const x of arr) if (x && x.status) parts.push(`${k.replace(/_/g, " ")}: ${x.status}${x.total_hits ? " (" + x.total_hits + " hits)" : ""}`);
  }
  return parts.join("; ").slice(0, 900);
}

// Applies a Didit result to a client. Safe to call many times.
// Keeps NextGen's own copy of the ID check for its anti-money-laundering records: the ID photos, the selfie used
// for the face match, and the details read from the ID. Didit's links expire quickly, so they are copied at once.
const list = (d, k) => (d && (d[k] || (d[k.replace(/s$/, "")] ? [d[k.replace(/s$/, "")]] : []))) || [];
async function saveKycMedia(env, request, k, decision, status) {
  if (!decision || k.media_saved) return;
  const idv = list(decision, "id_verifications")[0] || {};
  const face = list(decision, "face_matches")[0] || {};
  const live = list(decision, "liveness_checks")[0] || {};
  const wanted = [
    ["kyc_id", "Photo ID (front)", idv.full_front_image || idv.front_image],
    ["kyc_id", "Photo ID (back)", idv.full_back_image || idv.back_image],
    ["kyc_selfie", "Selfie (face match)", face.target_image || live.reference_image || face.source_image],
  ].filter(x => typeof x[2] === "string" && /^https:\/\//.test(x[2]));
  let saved = 0;
  for (const [category, title, url] of wanted) {
    try {
      let r = await fetch(url);
      if (!r.ok) r = await fetch(url, { headers: { "x-api-key": dkey(env) } });
      if (!r.ok) continue;
      const type = (r.headers.get("content-type") || "image/jpeg").split(";")[0];
      if (!/^image\/(jpeg|png|webp)$/.test(type)) continue;
      const buf = await r.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > 15 * 1024 * 1024) continue;
      const ext = type === "image/png" ? "png" : type === "image/webp" ? "webp" : "jpg";
      const key = `clients/${k.client_id}/kyc-${randomToken(16)}.${ext}`;
      await files(env).put(key, new Blob([buf], { type }), type);
      await env.DB.prepare("INSERT INTO documents (client_id, service_id, title, category, filename, r2_key, size, content_type, uploaded_by, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?, 'didit', ?)")
        .bind(k.client_id, title, category, title.toLowerCase().replace(/[^a-z]+/g, "-").replace(/-$/, "") + "." + ext, key, buf.byteLength, type, nowIso()).run();
      saved++;
    } catch (e) { console.log("kyc media not saved", e && e.message); }
  }
  const details = {
    name: idv.full_name || [idv.first_name, idv.last_name].filter(Boolean).join(" ") || null, date_of_birth: idv.date_of_birth || null,
    document_type: idv.document_type || null, document_number: idv.document_number || null, expiry: idv.expiration_date || null,
    issued_by: idv.issuing_state_name || idv.issuing_state || null, address: idv.formatted_address || idv.address || null,
    id_check: idv.status || null, face_match: face.status || null, face_score: face.score ?? null, aml: (list(decision, "aml_screenings")[0] || {}).status || null, result: status,
  };
  const final = ["Approved", "Declined", "In Review"].includes(status);
  await env.DB.prepare("UPDATE kyc_checks SET details = ?, media_saved = ? WHERE id = ?").bind(JSON.stringify(details), final && (saved || !wanted.length) ? 1 : 0, k.id).run();
  if (saved) await audit(env, request, "didit", "kyc_records_saved", `client#${k.client_id} ${saved} image(s) copied to the portal`);
}

// For checks finished before records were kept (or when Didit's links could not be read): fetch them once when staff open the client.
export async function backfillKyc(env, request, clientId) {
  if (diditState(env) !== "ok") return;
  await ensureKycTable(env);
  const k = await env.DB.prepare("SELECT * FROM kyc_checks WHERE client_id = ? AND provider = 'didit' AND media_saved = 0 AND status IN ('Approved','Declined','In Review') ORDER BY id DESC LIMIT 1").bind(clientId).first();
  if (!k) return;
  const d = await diditDecision(env, k.session_id);
  if (d) await saveKycMedia(env, request, k, d, k.status);
  // do not keep retrying a check that has nothing more to give
  await env.DB.prepare("UPDATE kyc_checks SET media_saved = CASE WHEN media_saved = 0 THEN 2 ELSE media_saved END WHERE id = ?").bind(k.id).run();
}

export async function diditApply(env, request, sessionId, status, decision, actor) {
  await ensureKycTable(env);
  const k = await env.DB.prepare("SELECT * FROM kyc_checks WHERE session_id = ?").bind(sessionId).first();
  if (!k) return { ok: false };
  try { await saveKycMedia(env, request, k, decision, status); } catch (e) { console.log("kyc records failed", e && e.message); }
  const summary = summarise(decision);
  await env.DB.prepare("UPDATE kyc_checks SET status = ?, summary = COALESCE(NULLIF(?, ''), summary), updated_at = ? WHERE id = ?").bind(status, summary, nowIso(), k.id).run();
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(k.client_id).first();
  if (!c || c.stage !== "kyc") return { ok: true, stage: c && c.stage };
  if (status === "Approved") {
    await env.DB.prepare("UPDATE clients SET stage = 'review' WHERE id = ? AND stage = 'kyc'").bind(c.id).run();
    try { await env.DB.prepare("UPDATE clients SET id_skipped = 0 WHERE id = ?").bind(c.id).run(); } catch (e) {}
    await audit(env, request, actor, "kyc_auto_passed", `client#${c.id} didit ${sessionId} ${summary}`);
    // A fee agreed in an accepted quote means no one needs to set it: send the agreement + invoice now.
    const q = await acceptedQuoteFor(env, c.id, c.email);
    if (q) {
      await quoteEvent(env, q.id, "id_checked", `didit ${status}`);
      const fresh = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(c.id).first();
      const r = await invoiceFromQuote(env, request, fresh, q, actor, true);
      return { ok: true, verified: true, invoice: r.invoice };
    }
    if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `ID verified: ${c.name} – set the fee`, `${c.name} <${c.email}> passed the automatic ID check for "${c.wanted_service}".${c.signup_note ? "\n\nTheir note: " + c.signup_note : ""}\n\nSet the fee and send the agreement and invoice from To do: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
    return { ok: true, verified: true };
  }
  if (status === "Declined" || status === "In Review") {
    await env.DB.prepare("UPDATE clients SET stage = 'review' WHERE id = ? AND stage = 'kyc'").bind(c.id).run();
    await audit(env, request, actor, "kyc_needs_review", `client#${c.id} didit ${status} ${summary}`);
    if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `ID check ${status.toLowerCase()}: ${c.name}`, `The automatic ID check for ${c.name} <${c.email}> came back "${status}".\n${summary}\n\nPlease review it in To do: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin\n(Full details are in your Didit console.)`);
    return { ok: true, review: true };
  }
  return { ok: true };
}

// Verifies Didit's X-Signature (HMAC-SHA256 hex of the raw body) and X-Timestamp (5 minutes).
export async function diditVerify(env, raw, sig, ts, prevSig) {
  if (!env.DIDIT_WEBHOOK_SECRET || !sig || !ts) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(String(env.DIDIT_WEBHOOK_SECRET).trim()), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = [...new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)))].map(b => b.toString(16).padStart(2, "0")).join("");
  const eq = s => typeof s === "string" && s.length === mac.length && [...s].reduce((r, ch, i) => r | (ch.charCodeAt(0) ^ mac.charCodeAt(i)), 0) === 0;
  return eq(sig) || eq(prevSig);
}

// ---------- Quotes ----------
// A quote is created by staff, emailed to the client, accepted online, and closed when its invoice is issued.
// Status: sent -> viewed -> accepted -> invoiced  (or expired / withdrawn / replaced / declined)
export async function ensureQuoteTables(env) {
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS quotes (id INTEGER PRIMARY KEY AUTOINCREMENT, number TEXT NOT NULL UNIQUE, token_hash TEXT NOT NULL UNIQUE, email TEXT NOT NULL, name TEXT NOT NULL, company TEXT, phone TEXT, service TEXT NOT NULL, period TEXT, scope TEXT, checklist TEXT, fee_pence INTEGER NOT NULL, status TEXT NOT NULL, valid_until TEXT NOT NULL, created_by TEXT NOT NULL, created_at TEXT NOT NULL, viewed_at TEXT, accepted_at TEXT, accepted_ip TEXT, client_id INTEGER, invoice_number TEXT, closed_at TEXT, reminded_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS quote_events (id INTEGER PRIMARY KEY AUTOINCREMENT, quote_id INTEGER NOT NULL, at TEXT NOT NULL, event TEXT NOT NULL, detail TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS quote_tokens (token_hash TEXT PRIMARY KEY, quote_id INTEGER NOT NULL, created_at TEXT NOT NULL)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_quotes_email ON quotes(email)`),
  ]);
  try { await env.DB.prepare("ALTER TABLE quotes ADD COLUMN prepaid INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* column already there */ }
  // kind: 'quote' (fee, letter, invoice) or 'invite' (ID check and portal only, no fee)
  try { await env.DB.prepare("ALTER TABLE quotes ADD COLUMN kind TEXT NOT NULL DEFAULT 'quote'").run(); } catch (e) { /* column already there */ }
  try { await env.DB.prepare("ALTER TABLE quotes ADD COLUMN deliver_days INTEGER").run(); } catch (e) { /* column already there */ }
  try { await env.DB.prepare("ALTER TABLE quotes ADD COLUMN lines TEXT").run(); } catch (e) { /* column already there */ }
  // no_kyc: staff chose to skip the ID check for this quote (e.g. a one-off consultation). id_skipped marks a client who has never been ID checked.
  try { await env.DB.prepare("ALTER TABLE quotes ADD COLUMN no_kyc INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* column already there */ }
  // with_letter: the engagement letter is sent with the quote and signed when the client accepts (chosen per quote)
  for (const col of ["with_letter INTEGER NOT NULL DEFAULT 0", "letter_text TEXT", "letter_name TEXT", "letter_signed_at TEXT", "letter_ip TEXT", "letter_ua TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE quotes ADD COLUMN " + col).run(); } catch (e) { /* column already there */ }
  }
  try { await env.DB.prepare("ALTER TABLE clients ADD COLUMN id_skipped INTEGER NOT NULL DEFAULT 0").run(); } catch (e) { /* column already there */ }
  for (const col of ["due_date TEXT", "due_label TEXT"]) { try { await env.DB.prepare("ALTER TABLE quotes ADD COLUMN " + col).run(); } catch (e) { /* column already there */ } }
}
export async function quoteEvent(env, quoteId, event, detail = "") {
  await env.DB.prepare("INSERT INTO quote_events (quote_id, at, event, detail) VALUES (?, ?, ?, ?)").bind(quoteId, nowIso(), event, String(detail).slice(0, 500)).run();
}
export async function nextQuoteNumber(env, prefix = "NGCA-Q") { return nextNumber(env, "quotes", prefix); }
// Marks old open quotes as expired. Cheap; called when quotes are listed or opened.
export async function expireQuotes(env) {
  const now = nowIso();
  const old = await env.DB.prepare("SELECT id FROM quotes WHERE status IN ('sent','viewed') AND valid_until < ?").bind(now).all();
  for (const q of old.results) {
    await env.DB.prepare("UPDATE quotes SET status = 'expired', closed_at = ? WHERE id = ?").bind(now, q.id).run();
    await quoteEvent(env, q.id, "expired");
  }
}
// The accepted, not yet invoiced quote for a client, if any.
export async function acceptedQuoteFor(env, clientId, email) {
  await ensureQuoteTables(env);
  return env.DB.prepare("SELECT * FROM quotes WHERE status = 'accepted' AND (client_id = ? OR email = ?) ORDER BY id DESC LIMIT 1").bind(clientId, email).first();
}
export async function closeQuote(env, quoteId, invoiceNumber, actor) {
  await env.DB.prepare("UPDATE quotes SET status = 'invoiced', invoice_number = ?, closed_at = ? WHERE id = ? AND status = 'accepted'").bind(invoiceNumber, nowIso(), quoteId).run();
  await quoteEvent(env, quoteId, "invoiced", `${invoiceNumber} by ${actor}`);
}
// Invite (no quote): once the ID check is done, open the portal, add the document checklist and close the invite.
export async function activateFromInvite(env, request, c, q, actor, idChecked) {
  let items = [];
  try { items = JSON.parse(q.checklist || "[]"); } catch (e) {}
  items = items.map(x => String(x).trim().slice(0, 150)).filter(Boolean).slice(0, 30);
  const now = nowIso();
  if (items.length) await env.DB.batch(items.map(label => env.DB.prepare("INSERT INTO checklist (client_id, engagement_id, label, created_at) VALUES (?, NULL, ?, ?)").bind(c.id, label, now)));
  await env.DB.prepare("UPDATE clients SET stage = 'active', active = 1 WHERE id = ?").bind(c.id).run();
  await env.DB.prepare("UPDATE quotes SET status = 'invoiced', closed_at = ? WHERE id = ? AND status = 'accepted'").bind(now, q.id).run();
  await quoteEvent(env, q.id, "portal_opened", `by ${actor}`);
  await audit(env, request, actor, "invite_completed", `client#${c.id} ${q.number}${idChecked ? " id checked" : ""}`);
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  await sendEmail(env, c.email, "Your NextGen client portal is ready",
    `Dear ${c.name},\n\n${idChecked ? "Thank you, your ID has been checked. " : ""}Your client portal is now open.${items.length ? "\n\nNext step: please upload the documents on your checklist so we can start." : " We will keep you updated there as we work."}\n\n${site}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Portal ready: ${c.name} (${q.number})`, `${c.name} <${c.email}> finished the invite ${q.number}${idChecked ? " and passed the ID check" : ""}. Their portal is open${items.length ? " and they have " + items.length + " documents to upload" : ""}. You can start the work.`);
  return { ok: true };
}

// Turns an accepted quote into the engagement letter + invoice + checklist, then closes the quote.
export async function invoiceFromQuote(env, request, c, q, actor, idChecked) {
  try { await startWorkWithDeadline(env, c.id, { service: q.service, period: q.period, due_date: q.due_date, due_label: q.due_label }); } catch (e) { console.log("deadline not recorded", e && e.message); }
  if (q.kind === "invite") return activateFromInvite(env, request, c, q, actor, idChecked);
  let checklist = [];
  try { checklist = JSON.parse(q.checklist || "[]"); } catch (e) {}
  const signed = q.with_letter && q.letter_signed_at && q.letter_text ? { text: q.letter_text, name: q.letter_name, at: q.letter_signed_at, ip: q.letter_ip, ua: q.letter_ua } : null;
  const r = await sendAgreementAndInvoice(env, request, c, {
    service: q.service, period: q.period, scope: q.scope, pence: q.fee_pence, checklist, actor, idChecked, prepaid: !!q.prepaid, signed,
  });
  await closeQuote(env, q.id, r.invoice, actor);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Quote ${q.number} accepted and invoiced`, `${c.name} <${c.email}> accepted quote ${q.number} (${q.service}, ${gbp(q.fee_pence)}).${idChecked ? " The ID check passed." : ""}\n\nThe engagement letter and invoice ${r.invoice} were sent automatically. ${q.prepaid ? "The quote was marked as already paid, so the invoice is recorded as paid; the client only needs to sign." : "Nothing to do until they sign and pay."}`);
  return r;
}
