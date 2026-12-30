// What each paid order really was: the fee is split by the priced lines of the order's scope, and every line gets a service group
// from what the line says. The title of the order is only used when the lines say nothing. Staff can correct any line; a correction
// is kept in revenue_lines and always wins. Invoices themselves are never changed.
import { nowIso, cleanText } from "./portal.js";
import { cleanScope } from "./jobs.js";

export const GROUPS = ["Company accounts and Corporation Tax", "Self Assessment tax returns", "Monthly packages", "Capital gains tax", "Closing a company", "Accountant's letters and certificates",
  "Bookkeeping and management accounts", "Registrations (VAT, PAYE, CIS, UTR)", "Company formation and registered address", "Tax advice, reviews and appeals", "Payroll", "VAT returns", "Partnership tax returns", "Other"];
const [ACC, SA, MONTH, CGT, CLOSE, LETTER, BOOKS, REG, FORM, ADVICE, PAY, VAT, PART, OTHER] = GROUPS;
// first match wins
const RULES = [
  [ADVICE, /\bconsultation\b/i],
  [MONTH, /monthly (accounting |bookkeeping )?(package|plan)|\bper month\b/i],
  [LETTER, /accountant['’]?s?\W+(income |reference |verification |mortgage )*(letter|certificate|reference)|income (certificate|verification|reference)|verification letter/i],
  [CGT, /capital gains|\bcgt\b|private residence relief|60-day|uk property reports?/i],
  [PART, /partnership (accounts|tax return)|\bsa800\b/i],
  [FORM, /registered (office|address)|service address|company formation|incorporation fee/i],
  [PAY, /\bpayroll\b|payslips/i],
  [CLOSE, /\bds01\b|voluntary strike|closing a company|\bclosure\b/i],
  [REG, /\b(vat|eori|cis|paye|hmrc|self assessment|utr)\b[^.;]{0,50}\bregistration|registration with hmrc|landlord application/i],
  [SA, /self assessment (tax )?returns?\b|personal tax returns?|landlord tax return|\d{4}\/\d\d (uk )?(tax|departure|self assessment) returns?|\d{4}\/\d\d self assessment\b|departure return|rental income disclosure|\bsa100\b/i],
  [VAT, /vat returns?\b/i],
  [ACC, /(statutory|annual|dormant|company|limited company|overdue|year|amended) accounts\b|preparing the annual accounts|corporation tax (return|computation)|\bct600\b|confirmation statement|company corrections|director['’]s loan/i],
  [ADVICE, /time to pay|penalty|appeal|historical|(estimated|hmrc)\b.{0,40}\bassessments\b|correspondence|\badvice\b|tax planning|uk tax for non-residents|review of (your )?(20|historical|hmrc)/i],
  [BOOKS, /bookkeeping|management accounts|quickbooks|\bxero\b|profit and loss|balance sheet|reconcil/i],
];
export const groupOf = t => { const r = RULES.find(([, re]) => re.test(String(t || ""))); return r ? r[0] : null; };

const PRICED = /^(.*\S)\s*(?:—|–|-|:)\s*£\s?([\d,]+(?:\.\d{1,2})?)\s*(?:\([^)]*\))?\.?$/;
// -> [{ label, pence, group }]; the parts always add up to the amount paid
export function splitOrder(i) {
  const service = i.e_service || String(i.description || "").split(" · ")[0].split(" — ")[0], amount = i.amount_pence;
  const lines = cleanScope(i.scope).split(/\n+/).map(x => x.trim().replace(/^[-•*]\s*/, "")).filter(Boolean);
  const parts = []; let sum = 0;
  for (const l of lines) {
    const m = l.match(PRICED); if (!m || /^(total|subtotal|fee)\b/i.test(m[1])) continue;
    const pence = Math.round(Number(m[2].replace(/,/g, "")) * 100); if (!(pence > 0)) continue;
    parts.push({ label: m[1].slice(0, 160), pence }); sum += pence;
    if (sum >= amount) break;
  }
  if (parts.length > 1 && sum === amount) return parts.map(p => ({ ...p, group: groupOf(p.label) || groupOf(service) || OTHER }));
  const say = parts.length === 1 ? [parts[0].label] : lines.slice(0, 2); // the opening lines say what the order is
  return [{ label: (parts.length === 1 ? say[0] : service).slice(0, 160), pence: amount, group: say.map(t => groupOf(t.slice(0, 220))).find(Boolean) || groupOf(service) || groupOf(i.scope) || OTHER }];
}

export async function ensureRevenue(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS revenue_lines (invoice_id INTEGER PRIMARY KEY, lines TEXT NOT NULL, updated_by TEXT, updated_at TEXT NOT NULL)").run();
}
const valid = (lines, amount) => Array.isArray(lines) && lines.length > 0 && lines.length <= 12 && lines.every(l => l && GROUPS.includes(l.group) && Number.isInteger(l.pence) && l.pence > 0) && lines.reduce((t, l) => t + l.pence, 0) === amount;
// adds .parts to each paid invoice row (needs id, amount_pence, description, e_service, scope)
export async function addParts(env, paid) {
  await ensureRevenue(env);
  const own = new Map((await env.DB.prepare("SELECT invoice_id, lines FROM revenue_lines").all()).results.map(r => { try { return [r.invoice_id, JSON.parse(r.lines)]; } catch (e) { return [r.invoice_id, null]; } }));
  for (const p of paid) { const l = own.get(p.id); p.checked = valid(l, p.amount_pence); p.parts = p.checked ? l : splitOrder(p); }
  return paid;
}
// staff: change the group of one line ({ line, group }), or give the whole split ({ lines })
export async function setParts(env, invoiceId, b, by) {
  const inv = await env.DB.prepare("SELECT i.id, i.number, i.amount_pence, i.description, e.service AS e_service, e.scope FROM invoices i LEFT JOIN engagements e ON e.id = i.engagement_id WHERE i.id = ? AND i.status = 'paid'").bind(invoiceId).first();
  if (!inv) return { error: "Paid invoice not found." };
  let lines;
  if (Array.isArray(b.lines)) lines = b.lines.map(l => ({ label: cleanText(l && l.label, 160), pence: l && l.pence, group: l && l.group }));
  else {
    lines = (await addParts(env, [inv]))[0].parts.map(l => ({ ...l }));
    if (!Number.isInteger(b.line) || !lines[b.line]) return { error: "Line not found." };
    lines[b.line].group = b.group;
  }
  if (!valid(lines, inv.amount_pence)) return { error: "Choose a service from the list. The parts must add up to the amount paid." };
  await ensureRevenue(env);
  await env.DB.prepare("INSERT INTO revenue_lines (invoice_id, lines, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(invoice_id) DO UPDATE SET lines = excluded.lines, updated_by = excluded.updated_by, updated_at = excluded.updated_at").bind(inv.id, JSON.stringify(lines), by, nowIso()).run();
  return { ok: true, number: inv.number, lines };
}
