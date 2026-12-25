// Identity documents: which files are accepted, what must be inside them, who approves them, and alerts about Didit.
import { nowIso, sendEmail, cleanText, MAX_UPLOAD_BYTES } from "./portal.js";

// ---------- the file ----------
const TYPES = { jpg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", pdf: "application/pdf" };
export const ID_FORMATS = "a photo (JPG, PNG, HEIC or WebP) or a PDF";
const MIN_W = 480, MIN_H = 300; // smaller than this nobody can read a passport

// The words of a PDF without its packed data, where any short word can turn up by chance.
const STREAM = [...new TextEncoder().encode("stream")], END = [...new TextEncoder().encode("endstream")];
function findBytes(b, w, from) {
  for (let i = b.indexOf(w[0], from); i >= 0; i = b.indexOf(w[0], i + 1)) { let j = 1; while (j < w.length && b[i + j] === w[j]) j++; if (j === w.length) return i; }
  return -1;
}
function pdfOutline(b) {
  const d = new TextDecoder("latin1"), out = [];
  for (let i = 0; ;) {
    const a = findBytes(b, STREAM, i), z = a < 0 ? -1 : findBytes(b, END, a + 6);
    if (z < 0) { out.push(d.decode(b.subarray(i))); return out.join(" "); }
    out.push(d.decode(b.subarray(i, a))); i = z + 9;
  }
}
// Reads the file itself, not its name. Returns { name, ext, type } or { error }.
// address: bills and bank statements are often locked against printing or carry an attachment, but open normally.
export async function checkIdFile(file, { address = false } = {}) {
  if (!file || typeof file === "string" || !file.size) return { error: "Please choose a photo or PDF." };
  if (file.size > MAX_UPLOAD_BYTES) return { error: "Files must be 20 MB or smaller." };
  const b = new Uint8Array(await file.arrayBuffer()), dv = new DataView(b.buffer), txt = (a, z) => String.fromCharCode(...b.subarray(a, z));
  const no = why => ({ error: why }), small = "The picture is too small to read. Please take a new photo with the whole document in it.", broken = "This picture is damaged or incomplete. Please take a new photo.";
  let ext, w = 0, h = 0;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) {
    ext = "jpg";
    for (let i = 2; i + 9 < b.length;) { // walk the sections to the one that holds the picture size
      if (b[i] !== 0xff) return no(broken);
      const m = b[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) { h = dv.getUint16(i + 5); w = dv.getUint16(i + 7); break; }
      if (m === 0xda || m === 0xd9) break;
      i += 2 + dv.getUint16(i + 2);
    }
  } else if (b[0] === 0x89 && txt(1, 4) === "PNG" && txt(12, 16) === "IHDR") { ext = "png"; w = dv.getUint32(16); h = dv.getUint32(20); }
  else if (txt(0, 4) === "RIFF" && txt(8, 12) === "WEBP") {
    ext = "webp"; const k = txt(12, 16);
    if (k === "VP8X") { w = 1 + (b[24] | b[25] << 8 | b[26] << 16); h = 1 + (b[27] | b[28] << 8 | b[29] << 16); }
    else if (k === "VP8 ") { w = dv.getUint16(26, true) & 0x3fff; h = dv.getUint16(28, true) & 0x3fff; }
    else if (k === "VP8L") { const n = dv.getUint32(21, true); w = 1 + (n & 0x3fff); h = 1 + (n >> 14 & 0x3fff); }
  } else if (txt(4, 8) === "ftyp" && /^(heic|heix|heim|heis|hevc|hevx|mif1|msf1)$/.test(txt(8, 12))) {
    ext = "heic"; // made of boxes, each with its length first: a box that runs past the end means the file was cut off
    let from = 0, to = 0;
    for (let i = 0; i < b.length;) {
      if (i + 8 > b.length) return no(broken);
      let n = dv.getUint32(i), head = 8;
      if (n === 1) { if (i + 16 > b.length) return no(broken); n = dv.getUint32(i + 8) * 4294967296 + dv.getUint32(i + 12); head = 16; }
      if (n === 0) n = b.length - i;
      if (n < head || i + n > b.length) return no(broken);
      if (txt(i + 4, i + 8) === "meta") { from = i + head; to = i + n; }
      i += n;
    }
    // the picture size is in the "ispe" boxes inside "meta" (one per tile, one for the whole): take the largest
    for (let i = from; i < to - 15; i++) if (b[i] === 0x69 && b[i + 1] === 0x73 && b[i + 2] === 0x70 && b[i + 3] === 0x65) { const x = dv.getUint32(i + 8), y = dv.getUint32(i + 12); if (x * y > w * h) { w = x; h = y; } }
    for (let i = 0, end = Math.min(b.length - 20, 65536); i < end; i++) if (b[i] === 0x69 && txt(i, i + 4) === "ispe") { const x = dv.getUint32(i + 8), y = dv.getUint32(i + 12); if (x * y > w * h) { w = x; h = y; } }
  } else if (txt(0, 5) === "%PDF-") {
    const t = pdfOutline(b);
    if (!/%%EOF/.test(t.slice(-2048)) || !/\/Type\s*\/(Page|Pages|ObjStm|XRef)\b/.test(t)) return no("This PDF is damaged or incomplete. Please save it again, or take a photo instead.");
    if (!address && /\/Encrypt\b/.test(t)) return no("This PDF has a password, so we cannot open it. Please send one without a password, or take a photo instead.");
    if ((address ? /\/(JavaScript|JS|Launch|RichMedia)\b/ : /\/(JavaScript|JS|Launch|EmbeddedFile|RichMedia)\b/).test(t)) return no("This PDF contains more than a scan. Please send a plain PDF, or take a photo instead.");
    ext = "pdf";
  } else return no(`This is not a file we can accept as ID. Please send ${ID_FORMATS}.`);
  if (ext !== "pdf") { if (!w || !h) return no(broken); if (Math.max(w, h) < MIN_W || Math.min(w, h) < MIN_H) return no(small); }
  // the name follows what the file really is ("photo.png" that is a JPG becomes "photo.jpg")
  const base = (cleanText(file.name, 150).replace(/[\\/:*?"<>|]+/g, "_").replace(/\.[^.]*$/, "") || "document");
  return { name: base + "." + ext, ext, type: TYPES[ext] };
}

// ---------- approval by a person ----------
// Without an automatic "Approved" from Didit, someone at NextGen must look at the ID before work is sent out or finished.
// Counts for ID uploaded from the day this rule started, so earlier clients are not affected.
let ready = false;
export async function ensureKycRule(env) {
  if (ready) return;
  for (const c of ["id_checked_at TEXT", "id_checked_by TEXT", "id_again TEXT"]) { try { await env.DB.prepare("ALTER TABLE clients ADD COLUMN " + c).run(); } catch (e) { /* already there */ } }
  await env.DB.prepare("INSERT OR IGNORE INTO settings (k, v) VALUES ('kyc_rule_from', ?)").bind(nowIso()).run();
  ready = true;
}
export async function idNeedsApproval(env, clientId) {
  await ensureKycRule(env);
  const c = await env.DB.prepare("SELECT id, stage, id_checked_at, id_again FROM clients WHERE id = ?").bind(clientId).first();
  if (!c || c.id_checked_at) return false;
  if (c.id_again) return true; // the first ID was not accepted and the new one has not come yet
  const from = (await env.DB.prepare("SELECT v FROM settings WHERE k = 'kyc_rule_from'").first()).v;
  const up = await env.DB.prepare("SELECT 1 FROM documents WHERE client_id = ? AND category = 'kyc_id' AND uploaded_by = 'client' AND created_at >= ? LIMIT 1").bind(clientId, from).first();
  if (!up) return false;
  try { if (await env.DB.prepare("SELECT 1 FROM kyc_checks WHERE client_id = ? AND status = 'Approved' LIMIT 1").bind(clientId).first()) return false; } catch (e) { /* no automatic checks yet */ }
  return true;
}
export const HOLD_MSG = "This client's ID has not been approved yet. Open To do, look at the photos and press \"ID looks fine\" first.";
export async function approveId(env, clientId, by) {
  await ensureKycRule(env);
  await env.DB.prepare("UPDATE clients SET id_checked_at = ?, id_checked_by = ?, id_again = NULL WHERE id = ?").bind(nowIso(), by, clientId).run();
}

// ---------- Didit: credits and availability (alerts to staff only; nothing is ever bought) ----------
const strip = v => String(v || "").replace(/[\s\u0000-\u001f\u007f\u200b-\u200d\ufeff]/g, "");
const base = env => env.DEV_MODE === "1" && env.DIDIT_TEST_URL ? env.DIDIT_TEST_URL : "https://verification.didit.me/v3";
export async function diditBalance(env) {
  const r = await fetch(base(env) + "/billing/balance/", { headers: { "x-api-key": strip(env.DIDIT_API_KEY) } });
  if (!r.ok) return { ok: false, status: r.status };
  const n = Number((await r.json()).balance);
  return Number.isFinite(n) ? { ok: true, balance: n } : { ok: false, status: "no balance in the answer" };
}
const get = async (env, k) => { const x = await env.DB.prepare("SELECT v FROM settings WHERE k = ?").bind(k).first(); return x ? x.v : ""; };
const put = (env, k, v) => env.DB.prepare("INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(v)).run();
export const KYC_PRICE = 0.47; // what one ID + face match + AML check costs at Didit
// kind: "low" | "down". One email when it starts, one when it is over.
export async function diditAlert(env, kind, on, detail) {
  const k = "didit_alert_" + kind, open = await get(env, k);
  if (!!open === !!on) return false;
  await put(env, k, on ? nowIso() : "");
  const to = String(env.NOTIFY_EMAIL || "").trim();
  if (to) await sendEmail(env, to, on ? (kind === "low" ? "Didit credits are low: " + detail : "Automatic ID check is not available (Didit)") : (kind === "low" ? "Didit credits are fine again" : "Automatic ID check works again (Didit)"),
    on ? (kind === "low" ? `The Didit balance is ${detail}. When it runs out, new clients upload a photo of their ID instead and someone at NextGen must approve it in To do.\n\nNothing is bought automatically. To top up: https://business.didit.me`
      : `Didit did not carry out an ID check: ${detail}\n\nNew clients now upload a photo of their ID instead. Someone at NextGen must approve each one in To do before work is sent out.\n\nIf the credits have run out you can top up at https://business.didit.me. Nothing is bought automatically.`)
      : "Nothing to do. New clients can use the automatic check again.", { toStaff: true });
  return true;
}
// Once a day with the health check.
export async function diditWatch(env) {
  const b = await diditBalance(env), limit = Number(await get(env, "didit_low")) || 5;
  if (!b.ok) { if (b.status === 401 || b.status === 403 || Number(b.status) >= 500) await diditAlert(env, "down", true, "it answered " + b.status); return { ok: false, detail: "balance not available (" + b.status + ")" }; }
  const money = "$" + b.balance.toFixed(2);
  await diditAlert(env, "low", b.balance < limit, money);
  // topped up again: the automatic check is offered at once, not after the pause
  if (b.balance > KYC_PRICE && env.DOCS_KV) try { if ((await env.DOCS_KV.get("didit_off")) === "credit") await env.DOCS_KV.delete("didit_off"); } catch (e) {}
  if (b.balance > 0) await diditAlert(env, "down", false, "");
  return { ok: b.balance >= limit, detail: (b.balance < limit ? "credits are low: " : "credits: ") + money };
}
