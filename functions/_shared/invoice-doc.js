// A proper invoice document for every portal invoice: a printable A4 page (Save as PDF from the browser)
// and the same invoice inside an HTML email. Used by staff (Billing, Jobs) and by the client (portal).
import { gbp, getSettings, bankOn, nowIso, sendEmail, audit } from "./portal.js";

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
  // from the quote's scope keep what was bought; leave out process notes ("After acceptance we will…", totals, VAT notes)
  const detail = String(inv.service ? inv.scope || "" : "").split(/\n+/).map(x => x.trim()).filter(x => x && x.length <= 160
    && !/^(after|once|then|scope is|total|registration work|work (begins|starts)|we will|please|payment|note)/i.test(x) && !/no vat (is )?charged/i.test(x)).join("\n");
  let lines = [{ title, detail, pence: inv.amount_pence }];
  try {
    const qq = await env.DB.prepare("SELECT lines FROM quotes WHERE invoice_number = ?").bind(inv.number).first();
    const ql = qq && qq.lines ? JSON.parse(qq.lines) : [];
    if (ql.length && ql.reduce((t, l) => t + l.pence, 0) === inv.amount_pence) lines = ql.map(l => ({ title: l.label, detail: "", pence: l.pence }));
  } catch (e) { /* older database */ }
  if (fee && inv.status === "paid") lines.push({ title: /direct debit/i.test(inv.paid_method) ? "Direct Debit processing fee" : "Card processing fee", detail: "Paid by the client on top of the fee", pence: fee });
  const total = lines.reduce((t, l) => t + l.pence, 0);
  return {
    id: inv.id, number: inv.number, status: inv.status, issued: inv.created_at, paid_at: inv.paid_at,
    method: String(inv.paid_method || "").replace(/,? ?(?:card |direct debit )?processing fee[^,)]*/i, "").replace(/\(\s*\)/, "").trim(),
    to: { name: inv.name, company: inv.company, email: inv.email, phone: inv.phone }, lines, total,
    paid: inv.status === "paid" ? total : 0, due: inv.status === "unpaid" ? total : 0,
    bank: inv.status === "unpaid" && bankOn(env, st) ? { name: st.account_name, bank: st.bank_name, sort: st.sort_code, account: st.account_number } : null,
    client_id: inv.client_id,
  };
}

const STATUS = { paid: ["PAID", "#1f7a4d", "#e6f4ec"], unpaid: ["DUE", "#b42318", "#fdeceb"], cancelled: ["CANCELLED", "#667085", "#f2f4f7"] };

// The invoice itself, with inline styles so it looks the same in a browser, in print and in an email.
export function invoiceBody(d, site) {
  const [label, col, bg] = STATUS[d.status] || STATUS.unpaid;
  const NAVY = "#0b1b34", GOLD = "#b8923f", MUTED = "#5b6577", RULE = "#e6e8ee";
  const font = "font-family:Inter,'Segoe UI',Helvetica,Arial,sans-serif";
  const serif = "font-family:Georgia,'Times New Roman',serif";
  const cap = `font-size:10.5px;font-weight:800;letter-spacing:1.6px;color:${GOLD};text-transform:uppercase`;
  const meta = (k, v, hi) => `<td style="padding:12px 14px;border:1px solid ${RULE};${hi ? "background:" + NAVY + ";color:#fff;" : "background:#fafbfc;"}vertical-align:top"><div style="${cap};${hi ? "color:#e6c77d" : ""}">${k}</div><div style="margin-top:3px;font-weight:700;font-size:${hi ? "17px" : "14px"}">${v}</div></td>`;
  const tot = (k, v, strong) => `<tr><td style="padding:7px 18px 7px 0;color:${strong ? NAVY : MUTED};${strong ? "font-weight:800;font-size:15px;border-top:2px solid " + NAVY : ""}">${k}</td><td style="padding:7px 0;text-align:right;white-space:nowrap;${strong ? "font-weight:800;font-size:17px;color:" + NAVY + ";border-top:2px solid " + NAVY : "color:#101828"}">${v}</td></tr>`;
  const amountBox = d.status === "paid" ? ["Amount paid", gbp(d.paid)] : d.status === "unpaid" ? ["Amount due", gbp(d.due)] : ["Total", gbp(d.total)];
  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:0 auto;background:#fff;border:1px solid ${RULE};border-radius:6px;overflow:hidden;${font};color:#101828;font-size:14px;line-height:1.5">
  <tr><td style="padding:28px 34px 18px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:middle">
        <table role="presentation" cellpadding="0" cellspacing="0"><tr>
          <td style="vertical-align:middle;padding-right:14px"><img src="${site}/img/brand/nextgen-logo.png" width="86" height="86" alt="NextGen" style="display:block"></td>
          <td style="vertical-align:middle;border-left:2px solid ${GOLD};padding-left:14px">
            <div style="${serif};font-size:24px;letter-spacing:2px;color:${NAVY};line-height:1.1">NEXT<span style="color:${GOLD}">GEN</span></div>
            <div style="font-size:10.5px;letter-spacing:3.2px;color:${GOLD};font-weight:700;margin-top:3px">CHARTERED ACCOUNTANT</div>
            <div style="font-size:11px;color:${MUTED};margin-top:5px">ICAEW member firm · C011010236</div>
          </td></tr></table>
      </td>
      <td style="vertical-align:top;text-align:right;font-size:12.5px;color:${MUTED};line-height:1.6">
        ${FIRM.address.slice(0, 2).join("<br>")}<br>${FIRM.email}<br>${FIRM.phone}<br><span style="color:${NAVY};font-weight:700">${FIRM.web}</span>
      </td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:0 34px"><div style="height:4px;background:${GOLD};border-radius:2px"></div><div style="height:1px;background:${NAVY};margin-top:2px"></div></td></tr>
  <tr><td style="padding:22px 34px 6px">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:bottom"><div style="${serif};font-size:34px;letter-spacing:6px;color:${NAVY};line-height:1">INVOICE</div></td>
      <td style="vertical-align:bottom;text-align:right"><span style="display:inline-block;border:2px solid ${col};background:${bg};color:${col};font-weight:800;letter-spacing:3px;border-radius:4px;padding:4px 14px;font-size:13px">${label}</span></td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:14px 34px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr>
      ${meta("Invoice no.", esc(d.number))}${meta("Issue date", day(d.issued))}${d.status === "paid" ? meta("Paid on", day(d.paid_at)) : meta("Due", d.status === "unpaid" ? "On receipt" : "—")}${meta(amountBox[0], amountBox[1], true)}
    </tr></table>
  </td></tr>
  <tr><td style="padding:22px 34px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="vertical-align:top;width:50%;padding-right:12px">
        <div style="${cap}">Billed to</div>
        <div style="font-weight:800;font-size:15.5px;color:${NAVY};margin-top:5px">${esc(d.to.name)}</div>
        ${d.to.company ? `<div style="font-weight:600">${esc(d.to.company)}</div>` : ""}<div style="color:${MUTED}">${esc(d.to.email)}</div>${d.to.phone ? `<div style="color:${MUTED}">${esc(d.to.phone)}</div>` : ""}
      </td>
      <td style="vertical-align:top;width:50%;padding-left:12px">
        <div style="${cap}">From</div>
        <div style="font-weight:800;font-size:15.5px;color:${NAVY};margin-top:5px">${FIRM.name}</div>
        <div style="color:${MUTED}">${FIRM.address.join(", ")}</div>
      </td>
    </tr></table>
  </td></tr>
  <tr><td style="padding:24px 34px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
      <tr><th align="left" style="background:${NAVY};color:#fff;font-size:11px;letter-spacing:1.6px;padding:10px 14px;font-weight:700">DESCRIPTION</th><th align="center" style="background:${NAVY};color:#fff;font-size:11px;letter-spacing:1.6px;padding:10px 8px;font-weight:700;width:50px">QTY</th><th align="right" style="background:${NAVY};color:#fff;font-size:11px;letter-spacing:1.6px;padding:10px 14px;font-weight:700;width:110px">AMOUNT</th></tr>
      ${d.lines.map((l, i) => `<tr style="background:${i % 2 ? "#fafbfc" : "#fff"}"><td style="padding:13px 14px;border-bottom:1px solid ${RULE};vertical-align:top"><div style="font-weight:700;color:${NAVY}">${esc(l.title)}</div>${l.detail ? `<div style="color:${MUTED};font-size:12.5px;margin-top:2px;white-space:pre-wrap">${esc(l.detail)}</div>` : ""}</td><td style="padding:13px 8px;border-bottom:1px solid ${RULE};text-align:center;vertical-align:top">1</td><td style="padding:13px 14px;border-bottom:1px solid ${RULE};text-align:right;vertical-align:top;white-space:nowrap;font-weight:600">${gbp(l.pence)}</td></tr>`).join("")}
    </table>
  </td></tr>
  <tr><td style="padding:12px 34px 0">
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin-left:auto;min-width:280px">
      ${tot("Subtotal", gbp(d.total))}${tot("VAT (not VAT registered)", "£0.00")}${tot("Total", gbp(d.total), true)}
      ${d.status === "paid" ? tot("Paid" + (d.method ? " · " + esc(d.method) : ""), "−" + gbp(d.paid)) + tot("Balance due", "£0.00", true) : d.status === "unpaid" ? tot("Balance due", gbp(d.due), true) : ""}
    </table>
  </td></tr>
  ${d.status === "unpaid" ? `<tr><td style="padding:22px 34px 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #ecd9a8;background:#fffaf0;border-radius:6px"><tr><td style="padding:14px 16px">
      <div style="${cap}">How to pay</div>
      <div style="margin-top:6px"><b>Online:</b> card, Apple Pay, Google Pay or Direct Debit in your client portal – <a href="${site}/portal" style="color:${NAVY};font-weight:700">${site.replace(/^https?:\/\//, "")}/portal</a></div>
      ${d.bank ? `<div style="margin-top:4px"><b>Bank transfer (0 charges):</b> ${esc(d.bank.name || "")}${d.bank.bank ? " · " + esc(d.bank.bank) : ""} · Sort code <b>${esc(d.bank.sort)}</b> · Account <b>${esc(d.bank.account)}</b> · Reference <b>${esc(d.number)}</b></div>` : ""}
    </td></tr></table></td></tr>` : d.status === "paid" ? `<tr><td style="padding:22px 34px 0"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#eaf6ef;border-left:4px solid #1f7a4d;border-radius:4px"><tr><td style="padding:12px 16px;color:#14532d"><b>Paid in full – thank you.</b> Please keep this invoice for your records.</td></tr></table></td></tr>` : ""}
  <tr><td style="padding:26px 34px 0;text-align:center;${serif};font-style:italic;color:${NAVY};font-size:15px">Thank you for your business.</td></tr>
  <tr><td style="padding:20px 0 0">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${NAVY};color:#d7deea;font-size:12px"><tr>
      <td style="padding:16px 34px;vertical-align:top;width:34%"><div style="color:#e6c77d;font-weight:800;letter-spacing:1.4px;font-size:10.5px">QUESTIONS?</div><div style="margin-top:4px">${FIRM.email}<br>${FIRM.phone} (WhatsApp)</div></td>
      <td style="padding:16px 10px;vertical-align:top;width:33%"><div style="color:#e6c77d;font-weight:800;letter-spacing:1.4px;font-size:10.5px">YOUR PORTAL</div><div style="margin-top:4px">Invoices, documents and updates:<br>${site.replace(/^https?:\/\//, "")}/portal</div></td>
      <td style="padding:16px 34px 16px 10px;vertical-align:top;text-align:right"><div style="color:#e6c77d;font-weight:800;letter-spacing:1.4px;font-size:10.5px">VAT</div><div style="margin-top:4px">Not VAT registered<br>No VAT charged</div></td>
    </tr><tr><td colspan="3" style="padding:0 34px 16px;color:#9aa6bb;font-size:10.5px;line-height:1.5;border-top:1px solid #23365a;padding-top:10px">${FIRM.legal}</td></tr></table>
  </td></tr>
</table>`;
}

// Full page for the browser: the invoice plus Print / Save as PDF.
export function invoicePage(d, site) {
  return `<!DOCTYPE html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Invoice ${esc(d.number)} – ${FIRM.name}</title><meta name="robots" content="noindex">
<style>body{margin:0;background:#f2f4f7;padding:24px 12px}.bar{max-width:720px;margin:0 auto 14px;display:flex;gap:8px;justify-content:flex-end}
@media print{*{-webkit-print-color-adjust:exact;print-color-adjust:exact}}.bar button{font:600 14px Inter,Arial,sans-serif;border:0;border-radius:8px;padding:10px 16px;cursor:pointer;background:#0b1b34;color:#fff}.bar button.l{background:#fff;color:#0b1b34;border:1px solid #d0d5dd}
@media print{body{background:#fff;padding:0;zoom:.86}.bar{display:none}body>table{border:0!important;max-width:none!important}@page{size:A4;margin:10mm}}</style></head>
<body><div class="bar"><button class="l" onclick="history.length>1?history.back():window.close()">Close</button><button onclick="window.print()">Print / Save as PDF</button></div>
${invoiceBody(d, site)}</body></html>`;
}

export function invoicePageResponse(d, site) {
  return new Response(invoicePage(d, site), { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex", "content-security-policy": "default-src 'none'; img-src 'self' https:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'self'" } });
}

// Email the invoice (paid or unpaid) to the client.
export async function sendInvoiceEmail(env, request, id, actor, note, reminder = 0) {
  const d = await invoiceData(env, id);
  if (!d) return { error: "Invoice not found." };
  if (d.status === "cancelled") return { error: "This invoice is cancelled." };
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  const paid = d.status === "paid";
  const subject = paid ? `Your paid invoice ${d.number} – NextGen Chartered Accountant` : reminder ? `Reminder: invoice ${d.number} – ${gbp(d.due)} still to pay` : `Invoice ${d.number} – ${gbp(d.due)} – NextGen Chartered Accountant`;
  const intro = paid ? `Thank you for your payment. Please find your paid invoice below for your records.`
    : reminder ? `${["A friendly reminder", "A second reminder", "A final reminder"][reminder - 1] || "A reminder"} that the invoice below is still unpaid. We start your work as soon as it is paid. You can pay in a minute in your client portal by card, Apple Pay, Google Pay or Direct Debit${d.bank ? ", or by bank transfer with 0 charges" : ""}. If you have already paid, please ignore this email or reply and let us know.`
    : `Please find your invoice below. You can pay it in your client portal.`;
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

// Payment reminders for an unpaid invoice: at most PAY_REMINDERS, counted on the invoice.
export const PAY_REMINDERS = 3;
export async function remindPayment(env, request, id, actor) {
  for (const col of ["pay_reminders INTEGER NOT NULL DEFAULT 0", "pay_reminded_at TEXT"]) { try { await env.DB.prepare("ALTER TABLE invoices ADD COLUMN " + col).run(); } catch (e) { /* already there */ } }
  const inv = await env.DB.prepare("SELECT * FROM invoices WHERE id = ?").bind(id).first();
  if (!inv) return { error: "Invoice not found.", status: 404 };
  if (inv.status !== "unpaid") return { error: "This invoice is not waiting for payment." };
  if (inv.client_says_paid_at) return { error: "The client says they have paid. Check your bank before reminding them." };
  const n = inv.pay_reminders || 0;
  if (n >= PAY_REMINDERS) return { error: `${PAY_REMINDERS} payment reminders have already been sent. Please call or WhatsApp the client instead.` };
  const r = await sendInvoiceEmail(env, request, id, actor, "", n + 1);
  if (r.error) return r;
  await env.DB.prepare("UPDATE invoices SET pay_reminders = ?, pay_reminded_at = ? WHERE id = ?").bind(n + 1, nowIso(), id).run();
  await audit(env, request, actor, "payment_reminder", `${inv.number} (${n + 1}/${PAY_REMINDERS})`);
  return { ok: true, sent: n + 1, max: PAY_REMINDERS };
}
