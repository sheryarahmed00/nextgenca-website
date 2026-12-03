// A proper invoice document for every portal invoice: a printable A4 page (Save as PDF from the browser)
// and the same invoice inside an HTML email. Used by staff (Billing, Jobs) and by the client (portal).
import { gbp, getSettings, nowIso, sendEmail, audit } from "./portal.js";

export const FIRM = {
  name: "NextGen Chartered Accountant",
  address: ["Runham Close", "Luton LU4 0HA", "United Kingdom"],
  email: "info@nextgenca.co.uk", phone: "+44 7591 246395", web: "nextgenca.co.uk",
  legal: "NextGen Chartered Accountant is a trading name of S. Ahmed ACA, a sole practitioner and member firm of the Institute of Chartered Accountants in England and Wales (ICAEW), firm number C011010236.",
  vat: "Not registered for VAT – no VAT is charged.",
};
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const day = iso => iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/London" }) : "";

export async function invoiceData(env, id, clientId = null) {
  const inv = await env.DB.prepare(`SELECT i.*, c.name, c.company, c.email, c.phone, e.service, e.period, e.scope
    FROM invoices i JOIN clients c ON c.id = i.client_id LEFT JOIN engagements e ON e.id = i.engagement_id WHERE i.id = ?`).bind(id).first();
  if (!inv || (clientId && inv.client_id !== clientId)) return null;
  const st = await getSettings(env);
  const title = inv.service ? inv.service + (inv.period ? " – " + inv.period : "") : inv.description;
  // a processing fee paid on top shows as its own line (recorded in the payment note)
  const feeM = String(inv.paid_method || "").match(/(?:processing )?fee (?:of )?£([\d,]+\.\d{2})/i);
  const fee = feeM ? Math.round(parseFloat(feeM[1].replace(/,/g, "")) * 100) : 0;
  const lines = [{ title, detail: inv.service ? (inv.scope || "") : "", pence: inv.amount_pence }];
  if (fee && inv.status === "paid") lines.push({ title: /direct debit/i.test(inv.paid_method) ? "Direct Debit processing fee" : "Card processing fee", detail: "Paid by the client on top of the fee", pence: fee });
  const total = lines.reduce((t, l) => t + l.pence, 0);
  return {
    id: inv.id, number: inv.number, status: inv.status, issued: inv.created_at, paid_at: inv.paid_at,
    method: String(inv.paid_method || "").replace(/,? ?(?:card |direct debit )?processing fee[^,)]*/i, "").replace(/\(\s*\)/, "").trim(),
    to: { name: inv.name, company: inv.company, email: inv.email, phone: inv.phone }, lines, total,
    paid: inv.status === "paid" ? total : 0, due: inv.status === "unpaid" ? total : 0,
    bank: inv.status === "unpaid" && st.account_number ? { name: st.account_name, bank: st.bank_name, sort: st.sort_code, account: st.account_number } : null,
    client_id: inv.client_id,
  };
}

const STATUS = { paid: ["PAID", "#1f7a4d", "#e6f4ec"], unpaid: ["DUE", "#b42318", "#fdeceb"], cancelled: ["CANCELLED", "#667085", "#f2f4f7"] };

// The invoice itself, with inline styles so it looks the same in a browser and in an email.
export function invoiceBody(d, site) {
  const [label, col, bg] = STATUS[d.status] || STATUS.unpaid;
  const row = (a, b, strong) => `<tr><td style="padding:6px 0;color:#475467">${a}</td><td style="padding:6px 0;text-align:right;${strong ? "font-weight:800;color:#0b1b34;font-size:16px" : "color:#101828"}">${b}</td></tr>`;
  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:720px;margin:0 auto;background:#fff;border:1px solid #e4e7ec;border-radius:14px;overflow:hidden;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif;color:#101828;font-size:14px;line-height:1.5">
  <tr><td style="background:#0b1b34;padding:24px 28px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:middle"><img src="${site}/img/mark.jpg" width="46" height="46" alt="" style="border-radius:8px;vertical-align:middle;margin-right:12px"><span style="color:#fff;font-family:Georgia,serif;font-size:20px;letter-spacing:.5px;vertical-align:middle">NEXT<span style="color:#c9a24a">GEN</span></span><div style="color:#c9a24a;font-size:10px;letter-spacing:3px;margin:2px 0 0 60px">CHARTERED ACCOUNTANT</div></td>
      <td style="text-align:right;vertical-align:middle"><div style="color:#fff;font-family:Georgia,serif;font-size:26px">Invoice</div><div style="color:#c9a24a;font-weight:700">${esc(d.number)}</div></td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:24px 28px 8px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:top;width:50%">
        <div style="font-size:11px;font-weight:800;letter-spacing:1.5px;color:#b8923f">BILLED TO</div>
        <div style="font-weight:700;font-size:15px;margin-top:4px">${esc(d.to.name)}</div>
        ${d.to.company ? `<div>${esc(d.to.company)}</div>` : ""}<div style="color:#475467">${esc(d.to.email)}</div>${d.to.phone ? `<div style="color:#475467">${esc(d.to.phone)}</div>` : ""}
      </td>
      <td style="vertical-align:top;text-align:right">
        <span style="display:inline-block;background:${bg};color:${col};font-weight:800;letter-spacing:2px;border-radius:999px;padding:4px 14px;font-size:12px">${label}</span>
        <table role="presentation" cellpadding="0" cellspacing="0" style="margin:10px 0 0 auto;font-size:13px">
          <tr><td style="color:#475467;padding:2px 12px 2px 0">Issue date</td><td style="text-align:right">${day(d.issued)}</td></tr>
          ${d.status === "paid" ? `<tr><td style="color:#475467;padding:2px 12px 2px 0">Paid on</td><td style="text-align:right">${day(d.paid_at)}</td></tr>` : d.status === "unpaid" ? `<tr><td style="color:#475467;padding:2px 12px 2px 0">Due</td><td style="text-align:right">On receipt</td></tr>` : ""}
        </table>
      </td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:16px 28px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
      <tr><th align="left" style="font-size:11px;letter-spacing:1.5px;color:#b8923f;border-bottom:2px solid #0b1b34;padding:8px 0">DESCRIPTION</th><th align="right" style="font-size:11px;letter-spacing:1.5px;color:#b8923f;border-bottom:2px solid #0b1b34;padding:8px 0">AMOUNT</th></tr>
      ${d.lines.map(l => `<tr><td style="padding:12px 16px 12px 0;border-bottom:1px solid #eaecf0;vertical-align:top"><div style="font-weight:700">${esc(l.title)}</div>${l.detail ? `<div style="color:#475467;font-size:13px;white-space:pre-wrap">${esc(l.detail)}</div>` : ""}</td><td style="padding:12px 0;border-bottom:1px solid #eaecf0;text-align:right;vertical-align:top;white-space:nowrap">${gbp(l.pence)}</td></tr>`).join("")}
    </table>
  </td></tr>
  <tr><td style="padding:8px 28px 0">
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin-left:auto;min-width:260px">
      ${row("Subtotal", gbp(d.total))}${row("VAT", "£0.00")}${row("Total", gbp(d.total), true)}
      ${d.status === "paid" ? row("Paid" + (d.method ? " – " + esc(d.method) : ""), "−" + gbp(d.paid)) + row("Balance due", "£0.00", true) : d.status === "unpaid" ? row("Balance due", gbp(d.due), true) : ""}
    </table>
  </td></tr>
  ${d.status === "unpaid" ? `<tr><td style="padding:18px 28px 0">
    <div style="background:#fff8e6;border-left:4px solid #b8923f;border-radius:8px;padding:12px 14px">
      <div style="font-weight:800;margin-bottom:4px">How to pay</div>
      <div>Pay online by card or Direct Debit in your client portal: <a href="${site}/portal" style="color:#0b1b34">${site.replace(/^https?:\/\//, "")}/portal</a></div>
      ${d.bank ? `<div style="margin-top:6px">Or by bank transfer (no fee): <b>${esc(d.bank.name || "")}</b>${d.bank.bank ? ", " + esc(d.bank.bank) : ""} · Sort code <b>${esc(d.bank.sort)}</b> · Account <b>${esc(d.bank.account)}</b> · Reference <b>${esc(d.number)}</b></div>` : ""}
    </div></td></tr>` : d.status === "paid" ? `<tr><td style="padding:18px 28px 0"><div style="background:#e6f4ec;border-radius:8px;padding:12px 14px;color:#14532d"><b>Thank you.</b> This invoice is paid in full. Please keep it for your records.</div></td></tr>` : ""}
  <tr><td style="padding:22px 28px 24px">
    <div style="border-top:1px solid #eaecf0;padding-top:14px;font-size:12px;color:#667085">
      <b style="color:#0b1b34">${FIRM.name}</b> · ${FIRM.address.join(", ")} · ${FIRM.email} · ${FIRM.phone} · ${FIRM.web}<br>${FIRM.vat}<br>${FIRM.legal}
    </div>
  </td></tr>
</table>`;
}

// Full page for the browser: the invoice plus Print / Save as PDF.
export function invoicePage(d, site) {
  return `<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice ${esc(d.number)} – ${FIRM.name}</title><meta name="robots" content="noindex">
<style>body{margin:0;background:#f2f4f7;padding:24px 12px}.bar{max-width:720px;margin:0 auto 14px;display:flex;gap:8px;justify-content:flex-end}
.bar button{font:600 14px Inter,Arial,sans-serif;border:0;border-radius:8px;padding:10px 16px;cursor:pointer;background:#0b1b34;color:#fff}.bar button.l{background:#fff;color:#0b1b34;border:1px solid #d0d5dd}
@media print{body{background:#fff;padding:0}.bar{display:none}table{border:0!important}@page{size:A4;margin:12mm}}</style></head>
<body><div class="bar"><button class="l" onclick="history.length>1?history.back():window.close()">Close</button><button onclick="window.print()">Print / Save as PDF</button></div>
${invoiceBody(d, site)}</body></html>`;
}

export function invoicePageResponse(d, site) {
  return new Response(invoicePage(d, site), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "content-security-policy": "default-src 'none'; img-src 'self' https:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'self'" } });
}

// Email the invoice (paid or unpaid) to the client.
export async function sendInvoiceEmail(env, request, id, actor, note) {
  const d = await invoiceData(env, id);
  if (!d) return { error: "Invoice not found." };
  if (d.status === "cancelled") return { error: "This invoice is cancelled." };
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  const paid = d.status === "paid";
  const subject = paid ? `Your paid invoice ${d.number} – NextGen Chartered Accountant` : `Invoice ${d.number} – ${gbp(d.due)} – NextGen Chartered Accountant`;
  const intro = paid ? `Thank you for your payment. Please find your paid invoice below for your records.` : `Please find your invoice below. You can pay it in your client portal.`;
  const text = `Dear ${d.to.name},\n\n${intro}\n${note ? "\n" + note + "\n" : ""}\nInvoice ${d.number}\n${d.lines.map(l => "- " + l.title + ": " + gbp(l.pence)).join("\n")}\nTotal: ${gbp(d.total)}${paid ? "\nPaid on " + day(d.paid_at) + (d.method ? " (" + d.method + ")" : "") + "\nBalance due: £0.00" : "\nBalance due: " + gbp(d.due)}\n\nView or download it any time in your portal: ${site}/portal\n\nKind regards,\nNextGen Chartered Accountant\n\n${FIRM.vat}\n${FIRM.legal}`;
  const html = `<div style="background:#f2f4f7;padding:24px 10px;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif">
<div style="max-width:720px;margin:0 auto 16px;color:#101828;font-size:15px;line-height:1.6">Dear ${esc(d.to.name)},<br><br>${intro}${note ? "<br><br>" + esc(note).replace(/\n/g, "<br>") : ""}</div>
${invoiceBody(d, site)}
<div style="max-width:720px;margin:16px auto 0;text-align:center"><a href="${site}/portal" style="display:inline-block;background:#b8923f;color:#fff;text-decoration:none;font-weight:700;border-radius:8px;padding:12px 22px">${paid ? "View in your portal" : "Pay in your portal"}</a></div>
<div style="max-width:720px;margin:16px auto 0;color:#475467;font-size:14px">Kind regards,<br>NextGen Chartered Accountant</div></div>`;
  const ok = await sendEmail(env, d.to.email, subject, text, { html });
  if (!ok) return { error: "The email could not be sent. Please try again." };
  try { await env.DB.prepare("ALTER TABLE invoices ADD COLUMN sent_at TEXT").run(); } catch (e) { /* already there */ }
  await env.DB.prepare("UPDATE invoices SET sent_at = ? WHERE id = ?").bind(nowIso(), id).run();
  await audit(env, request, actor, "invoice_emailed", `${d.number} ${paid ? "paid" : "unpaid"} to ${d.to.email}`);
  return { ok: true };
}

// After a payment: send the paid invoice on its own when the setting is on.
export async function autoSendPaidInvoice(env, request, id) {
  try {
    const st = await getSettings(env);
    if (st.invoice_auto_send !== "1") return;
    await sendInvoiceEmail(env, request, id, "auto");
  } catch (e) { console.log("auto invoice", e && e.message); }
}
