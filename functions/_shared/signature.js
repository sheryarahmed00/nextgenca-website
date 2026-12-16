// Email signature of NextGen Chartered Accountant: used at the foot of every client email the portal sends,
// and (as copied HTML) in Sheryar's and Fiza's Gmail. One place to change the seasonal notice and the details.
const SITE = "https://nextgenca.co.uk";
const PHONE = "+44 7591 246395";
const LINKEDIN = "https://www.linkedin.com/company/nextgen-chartered-accountant";
const ADDRESS = "Runham Close, Luton LU4 0HA, United Kingdom";
const LEGAL = "NextGen Chartered Accountant is the trading name of S. Ahmed ACA, a sole practitioner and member firm of the Institute of Chartered Accountants in England and Wales (ICAEW), firm number C011010236.";
const CONFIDENTIAL = "This email and any attachments are confidential and intended only for the addressee. If you have received it in error, please tell us by replying and delete it. Please do not send passwords or bank details by email; documents go through our secure client portal.";

// Seasonal notice in red (shown until the date passes, then nothing).
function notice(now = new Date()) {
  if (now < new Date("2027-02-01T00:00:00Z")) {
    return {
      text: "The filing deadline for the 2025/26 Self Assessment tax return is 31 January 2027. If you have not filed yet, we can help.",
      link: SITE + "/insights/self-assessment-31-january-2027-countdown-checklist",
      linkText: "See the Self Assessment checklist",
    };
  }
  return null;
}

const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// person: { name, title, email } — leave name empty for emails sent by the portal (team).
export function signatureHtml(person = {}) {
  const n = notice();
  const a = (href, text) => `<a href="${esc(href)}" style="color:#1d4ed8;text-decoration:underline">${esc(text)}</a>`;
  const who = person.name
    ? `<p style="margin:0 0 2px;font-style:italic;color:#374151">Kind regards</p><p style="margin:0;font-weight:bold;color:#14213d;font-size:15px">${esc(person.name)}</p>${person.title ? `<p style="margin:0 0 6px;color:#374151">${esc(person.title)}</p>` : ""}`
    : "";
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:13px;line-height:1.5;color:#1f2933">${who}
<p style="margin:0">Phone: ${a("tel:" + PHONE.replace(/\s+/g, ""), PHONE)}</p>
<p style="margin:0">Email: ${a("mailto:" + (person.email || "info@nextgenca.co.uk"), person.email || "info@nextgenca.co.uk")}</p>
<p style="margin:0">Website: ${a(SITE, "www.nextgenca.co.uk")} &nbsp;·&nbsp; ${a(LINKEDIN, "NextGen on LinkedIn")}</p>
${n ? `<p style="margin:12px 0 0;color:#c0262d;font-weight:bold">${esc(n.text)} ${a(n.link, n.linkText)}.</p>` : ""}
<table cellpadding="0" cellspacing="0" border="0" style="margin:14px 0 0"><tr>
<td style="padding-right:12px;vertical-align:middle"><a href="${SITE}"><img src="${SITE}/img/brand/email-logo.png" width="80" height="60" alt="NextGen Chartered Accountant" style="display:block;border:0"></a></td>
<td style="vertical-align:middle;border-left:2px solid #c8a24a;padding-left:12px"><p style="margin:0;font-weight:bold;color:#14213d;font-size:15px">NextGen Chartered Accountant</p><p style="margin:0;color:#374151">ICAEW Chartered Accountants</p><p style="margin:0;color:#6b7280">${esc(ADDRESS)}</p></td>
</tr></table>
<p style="margin:12px 0 0;font-size:11px;color:#6b7280">${esc(LEGAL)}</p>
<p style="margin:6px 0 0;font-size:11px;color:#9ca3af">${esc(CONFIDENTIAL)}</p></div>`;
}

export function signatureText(person = {}) {
  const n = notice();
  return [
    person.name ? "Kind regards\n" + person.name + (person.title ? "\n" + person.title : "") : null,
    "Phone: " + PHONE,
    "Email: " + (person.email || "info@nextgenca.co.uk"),
    "Website: www.nextgenca.co.uk",
    n ? "\n" + n.text + " " + n.linkText + ": " + n.link : null,
    "\nNextGen Chartered Accountant · ICAEW Chartered Accountants · " + ADDRESS,
    LEGAL,
  ].filter(Boolean).join("\n");
}
