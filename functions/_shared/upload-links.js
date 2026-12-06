// Upload links: a secure link for a second person (an accountant, a co-director, a family member) to send
// documents for a client or an open quote, without a portal login.
// The person with the link can ONLY upload (files, or a typed note such as a UTR or an authentication code).
// They never see the client's documents, quote, invoices, payments or messages; the page lists only what they
// sent themselves through that link. Links expire (14 days by default) and staff can switch one off at any time.
// Files sent for a quote before it is accepted wait on the quote and move into the client's documents
// automatically when the quote is accepted (or at once, if the client already has a portal).
import { nowIso, randomToken, sha256, cleanText, cleanEmail, checkUpload, sniffOk, files, sendEmail, audit, rateLimit, clientIp } from "./portal.js";

let ready = false;
export async function ensureUploadLinks(env) {
  if (ready) return;
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS upload_links (id INTEGER PRIMARY KEY AUTOINCREMENT, token_hash TEXT NOT NULL UNIQUE, quote_id INTEGER, client_id INTEGER,
      name TEXT NOT NULL, email TEXT NOT NULL, note TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, expires_at TEXT NOT NULL, revoked_at TEXT, last_used_at TEXT, uploads INTEGER NOT NULL DEFAULT 0)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS link_uploads (id INTEGER PRIMARY KEY AUTOINCREMENT, link_id INTEGER NOT NULL, quote_id INTEGER, client_id INTEGER, title TEXT NOT NULL,
      filename TEXT NOT NULL, r2_key TEXT NOT NULL UNIQUE, size INTEGER NOT NULL, content_type TEXT NOT NULL, sha256 TEXT, document_id INTEGER, created_at TEXT NOT NULL)`),
  ]);
  ready = true;
}

const site = env => env.SITE_URL || "https://nextgenca.co.uk";
const fmt = d => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });

// The quote or client a link belongs to, as one shape: { company, service, mainName, mainEmail, clientId, quoteId, checklist }
async function target(env, link) {
  let q = null, c = null;
  if (link.quote_id) q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(link.quote_id).first();
  const cid = link.client_id || (q && q.client_id) || null;
  if (cid) c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(cid).first();
  let checklist = [];
  if (q) { try { checklist = JSON.parse(q.checklist || "[]"); } catch (e) {} }
  if (c && !checklist.length) {
    const r = await env.DB.prepare("SELECT label FROM checklist WHERE client_id = ? AND done_at IS NULL ORDER BY id LIMIT 30").bind(c.id).all();
    checklist = r.results.map(x => x.label);
  }
  return {
    quoteId: q ? q.id : null, quoteNumber: q ? q.number : null, clientId: c ? c.id : null,
    company: (q && q.company) || (c && c.company) || "", service: q ? q.service : "",
    mainName: (q && q.name) || (c && c.name) || "", mainEmail: (q && q.email) || (c && c.email) || "", checklist,
  };
}

// One folder per client: a quote that has no client yet gets its client file now (at the ID step, exactly as when the
// quote is accepted), so files from the second person and from the client land in the same Documents.
// Nothing is sent to the client; accepting the quote later uses this same client file.
async function clientForLink(env, l) {
  if (l.client_id) return l.client_id;
  if (!l.quote_id) return null;
  const q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(l.quote_id).first();
  if (!q) return null;
  let cid = q.client_id;
  if (!cid) {
    let c = await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(q.email).first();
    if (!c) {
      await env.DB.prepare("INSERT INTO clients (email, name, company, phone, active, stage, wanted_service, signup_note, created_at) VALUES (?, ?, ?, ?, 1, 'kyc', ?, ?, ?)")
        .bind(q.email, q.name, q.company, q.phone, q.service, `Client file opened for documents sent by ${l.name} (quote ${q.number}, not accepted yet)`, nowIso()).run();
      c = await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(q.email).first();
    }
    cid = c.id;
  }
  if (l.id) await env.DB.prepare("UPDATE upload_links SET client_id = ? WHERE id = ?").bind(cid, l.id).run();
  l.client_id = cid;
  await moveLinkUploads(env, q.id, cid);
  return cid;
}

// Staff make a link for a quote or a client and email it to the person.
export async function createUploadLink(env, request, actor, { quoteId, clientId, name, email, note, days, tellMain }) {
  await ensureUploadLinks(env);
  name = cleanText(name, 80); email = cleanEmail(email);
  if (name.length < 2) return { error: "Write the person's name." };
  if (!email) return { error: "Write a valid email address." };
  if (!quoteId && !clientId) return { error: "Choose a quote or a client." };
  const t = await target(env, { quote_id: quoteId || null, client_id: clientId || null });
  if (!t.quoteId && !t.clientId) return { error: "Quote or client not found." };
  if (t.mainEmail && t.mainEmail.toLowerCase() === email) return { error: "That is the client's own email. They upload in their portal; this link is for someone else." };
  const d = Math.min(Math.max(Number(days) || 14, 1), 60);
  const token = randomToken(24);
  const exp = new Date(Date.now() + d * 864e5).toISOString();
  const r = await env.DB.prepare("INSERT INTO upload_links (token_hash, quote_id, client_id, name, email, note, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(await sha256(token), t.quoteId, t.quoteId ? null : t.clientId, name, email, cleanText(note, 500) || null, actor, nowIso(), exp).run();
  const url = `${site(env)}/upload?t=${token}`;
  const forWhat = (t.company || t.mainName) + (t.service ? " – " + t.service : "") + (t.quoteNumber ? " (" + t.quoteNumber + ")" : "");
  const list = t.checklist.length ? "\n\nWhat we need:\n" + t.checklist.map(x => "- " + x).join("\n") : "";
  await sendEmail(env, email, `Secure upload link: ${t.company || t.mainName}`,
`Dear ${name.split(/\s+/)[0]},

Here is your secure link to send us documents for ${forWhat}:

${url}

You can upload files (PDF, photos, Excel, Word, CSV, or a ZIP of these) and you can also type information such as the Corporation Tax UTR or the Companies House authentication code into a secure note on the same page, so it does not need to go by email.

The link is for uploading only: it does not show the client's portal, quote, invoices or payments. ${t.mainName ? t.mainName + " stays the main contact for the quote, agreement, ID check, payment and approving the final accounts." : ""}${list}

The link works until ${fmt(exp)}. Please do not forward it.

Kind regards,
Team NextGen Chartered Accountant
${site(env)}`, { noCc: false });
  if (tellMain && t.mainEmail) {
    await sendEmail(env, t.mainEmail, `${name} can now send us documents for you`,
`Dear ${t.mainName.split(/\s+/)[0] || "client"},

As requested, ${name} (${email}) has been given a secure link to upload documents to us for ${forWhat}.

${name} can only upload. They cannot see your portal, your documents, the quote, invoices or payments, and you stay the main contact for everything else, including approving the final accounts. The link stops working on ${fmt(exp)}.

If you did not expect this, please reply to this email and we will switch the link off straight away.

Kind regards,
Team NextGen Chartered Accountant`);
  }
  try { await clientForLink(env, { id: r.meta.last_row_id, quote_id: t.quoteId, client_id: t.quoteId ? null : t.clientId, name }); } catch (e) { console.log("client for link", e && e.message); }
  await audit(env, request, actor, "upload_link_created", `#${r.meta.last_row_id} ${name} <${email}> for ${t.quoteNumber || "client#" + t.clientId}${tellMain ? " (main contact told)" : ""}`);
  return { ok: true, id: r.meta.last_row_id, expires_at: exp };
}

export async function listUploadLinks(env, { quoteId, clientId }) {
  await ensureUploadLinks(env);
  let where = "quote_id = ?", v = [quoteId];
  if (clientId) {
    where = "client_id = ? OR quote_id IN (SELECT id FROM quotes WHERE client_id = ?)"; v = [clientId, clientId];
  }
  const links = (await env.DB.prepare(`SELECT id, quote_id, client_id, name, email, created_by, created_at, expires_at, revoked_at, last_used_at, uploads FROM upload_links WHERE ${where} ORDER BY id DESC`).bind(...v).all()).results;
  for (const l of links) {
    if (!l.client_id && l.quote_id && !l.revoked_at) { try { await clientForLink(env, l); } catch (e) {} }
    l.files = (await env.DB.prepare("SELECT id, title, filename, size, document_id, created_at FROM link_uploads WHERE link_id = ? ORDER BY id").bind(l.id).all()).results;
    l.active = !l.revoked_at && l.expires_at > nowIso();
  }
  return links;
}

export async function revokeUploadLink(env, request, actor, id) {
  await ensureUploadLinks(env);
  const r = await env.DB.prepare("UPDATE upload_links SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL").bind(nowIso(), id).run();
  if (!r.meta.changes) return { error: "Link not found or already off." };
  await audit(env, request, actor, "upload_link_revoked", "#" + id);
  return { ok: true };
}

// Staff download of a file still waiting on a quote (once it is in the client's documents, use those).
export async function linkUploadFile(env, id) {
  await ensureUploadLinks(env);
  const f = await env.DB.prepare("SELECT * FROM link_uploads WHERE id = ?").bind(id).first();
  if (!f) return null;
  const body = await files(env).get(f.r2_key);
  return body ? { body, f } : null;
}

// Files sent for a quote move into the client's documents once there is a client (quote accepted).
export async function moveLinkUploads(env, quoteId, clientId) {
  try {
    await ensureUploadLinks(env);
    const rows = (await env.DB.prepare("SELECT * FROM link_uploads WHERE quote_id = ? AND document_id IS NULL ORDER BY id").bind(quoteId).all()).results;
    for (const f of rows) {
      const d = await env.DB.prepare("INSERT INTO documents (client_id, title, category, filename, r2_key, size, content_type, uploaded_by, created_at) VALUES (?, ?, 'general', ?, ?, ?, ?, 'client', ?)")
        .bind(clientId, f.title, f.filename, f.r2_key, f.size, f.content_type, f.created_at).run();
      try { await env.DB.prepare("UPDATE documents SET sha256 = ? WHERE id = ?").bind(f.sha256, d.meta.last_row_id).run(); } catch (e) {}
      await env.DB.prepare("UPDATE link_uploads SET document_id = ?, client_id = ? WHERE id = ?").bind(d.meta.last_row_id, clientId, f.id).run();
    }
    return rows.length;
  } catch (e) { console.log("move link uploads failed", e && e.message); return 0; }
}

// ---------- the public page (/upload?t=...) ----------
async function linkFor(env, token) {
  await ensureUploadLinks(env);
  if (!token || token.length < 20) return null;
  const l = await env.DB.prepare("SELECT * FROM upload_links WHERE token_hash = ?").bind(await sha256(token)).first();
  if (!l) return null;
  l.open = !l.revoked_at && l.expires_at > nowIso();
  return l;
}

export async function publicInfo(env, token) {
  const l = await linkFor(env, token);
  if (!l) return { error: "This link is not valid. Please ask NextGen for a new one.", status: 404 };
  if (!l.open) return { error: l.revoked_at ? "This link has been switched off. Please ask NextGen for a new one." : "This link has expired. Please ask NextGen for a new one.", status: 410 };
  const t = await target(env, l);
  const sent = (await env.DB.prepare("SELECT title, filename, created_at FROM link_uploads WHERE link_id = ? ORDER BY id").bind(l.id).all()).results;
  return { name: l.name, company: t.company || t.mainName, service: t.service, quote: t.quoteNumber, checklist: t.checklist, expires_at: l.expires_at, sent };
}

async function save(env, request, l, { name, ext, type, blob, title }) {
  try { await clientForLink(env, l); } catch (e) { console.log("client for link", e && e.message); }
  const t = await target(env, l);
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map(b => b.toString(16).padStart(2, "0")).join("");
  const dupL = await env.DB.prepare("SELECT id FROM link_uploads WHERE sha256 = ? AND (link_id = ? OR (quote_id IS NOT NULL AND quote_id = ?) OR (client_id IS NOT NULL AND client_id = ?)) LIMIT 1")
    .bind(hash, l.id, t.quoteId || -1, t.clientId || -1).first();
  let dupD = null;
  if (t.clientId) { try { dupD = await env.DB.prepare("SELECT id FROM documents WHERE client_id = ? AND sha256 = ? LIMIT 1").bind(t.clientId, hash).first(); } catch (e) {} }
  if (dupL || dupD) return { error: `"${name}" has already been sent to us, so we have not saved it twice.`, status: 409 };
  const key = (t.clientId ? `clients/${t.clientId}/` : `quotes/${t.quoteId}/`) + randomToken(16) + "." + ext;
  await files(env).put(key, blob, type);
  const fullTitle = `From ${l.name}: ${title}`.slice(0, 160);
  let docId = null;
  if (t.clientId) {
    const d = await env.DB.prepare("INSERT INTO documents (client_id, title, category, filename, r2_key, size, content_type, uploaded_by, created_at) VALUES (?, ?, 'general', ?, ?, ?, ?, 'client', ?)")
      .bind(t.clientId, fullTitle, name, key, blob.size, type, nowIso()).run();
    docId = d.meta.last_row_id;
    try { await env.DB.prepare("UPDATE documents SET sha256 = ? WHERE id = ?").bind(hash, docId).run(); } catch (e) {}
  }
  await env.DB.prepare("INSERT INTO link_uploads (link_id, quote_id, client_id, title, filename, r2_key, size, content_type, sha256, document_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(l.id, t.quoteId, t.clientId, fullTitle, name, key, blob.size, type, hash, docId, nowIso()).run();
  await env.DB.prepare("UPDATE upload_links SET uploads = uploads + 1, last_used_at = ? WHERE id = ?").bind(nowIso(), l.id).run();
  await audit(env, request, l.email, "upload_link_file", `link#${l.id} ${name} for ${t.quoteNumber || "client#" + t.clientId}`);
  try {
    const { pushToStaff } = await import("./push.js");
    await pushToStaff(env, { title: `${l.name} sent a file for ${t.company || t.mainName}`, body: `${title}${name !== title ? " – " + name : ""}`.slice(0, 150), url: "/portal-admin" });
  } catch (e) {}
  return { ok: true };
}

export async function publicUpload(env, request, token) {
  const l = await linkFor(env, token);
  if (!l || !l.open) return { error: "This link is not valid any more. Please ask NextGen for a new one.", status: 410 };
  if (!(await rateLimit(env, "ulink:" + l.id, 300, 24 * 3600 * 1000)) || !(await rateLimit(env, "ulinkip:" + clientIp(request), 400, 24 * 3600 * 1000))) return { error: "Too many uploads today. Please email us.", status: 429 };
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 21 * 1024 * 1024) return { error: "Files must be 20 MB or smaller.", status: 413 };
  const form = await request.formData();
  const file = form.get("file");
  const chk = checkUpload(file, { allowZip: true });
  if (chk.error) return { error: chk.error, status: 400 };
  if (!(await sniffOk(file, chk.ext))) return { error: "This file does not look like a real " + chk.ext.toUpperCase() + " file.", status: 400 };
  const title = cleanText(form.get("title"), 120) || chk.name;
  return save(env, request, l, { name: chk.name, ext: chk.ext, type: chk.type, blob: file, title });
}

// A typed note (UTR, authentication code, anything short) saved as a text file with the documents.
export async function publicNote(env, request, token, b) {
  const l = await linkFor(env, token);
  if (!l || !l.open) return { error: "This link is not valid any more. Please ask NextGen for a new one.", status: 410 };
  if (!(await rateLimit(env, "ulink:" + l.id, 300, 24 * 3600 * 1000))) return { error: "Too many notes today. Please email us.", status: 429 };
  const text = cleanText(b && b.text, 4000);
  if (text.length < 2) return { error: "Write the note first.", status: 400 };
  const title = cleanText(b && b.title, 80) || "Note";
  const stamp = new Date().toISOString().slice(0, 16).replace("T", " ");
  const blob = new Blob([`${title}\nSent by ${l.name} <${l.email}> on ${stamp} UTC\n\n${text}\n`], { type: "text/plain" });
  return save(env, request, l, { name: title.replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 40) + "-" + stamp.slice(0, 10) + ".txt", ext: "txt", type: "text/plain", blob, title });
}
