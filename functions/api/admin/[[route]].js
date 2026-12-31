// NextGen staff API: /api/admin/*  (only emails listed in ADMIN_EMAILS can use it)
import { invoiceData, invoicePageResponse, sendInvoiceEmail, autoSendPaidInvoice, remindPayment } from "../../_shared/invoice-doc.js";
import { listJobs, ensureJobMeta, ensureJobTasks, unticked } from "../../_shared/jobs.js";
import { decorateJobs, lastByClient, home, homeList, docsSeen } from "../../_shared/activity.js";
import { setParts } from "../../_shared/revenue.js";
import { addSteps, setStep, setAssignee, stepsFor, PEOPLE, billsFor, addBill, BILL_KINDS, mtdList, setMtdIncome, moneyReport, readDoc, docReads } from "../../_shared/practice.js";
import { clientHealth, renewals, skipRenewal, todoList, todoSeen } from "../../_shared/tracking.js";
import { planChase, runChase, ensureChaseSchema } from "../../_shared/chase.js";
import { createPlan, setStart, startDate, changePlan, plansFor, SUB_LABEL } from "../../_shared/monthly.js";
import { linkCompany, refreshCompany, unlinkCompany, companyFor, chSearch, TRACK } from "../../_shared/companies-house.js";
import { ensureDueSchema, runReminders, daysLeft, REMINDER_DAYS } from "../../_shared/reminders.js";
import {
  json, bad, ensureSchema, sameOrigin, cleanEmail, cleanText, cleanDate, getSession, audit,
  checkUpload, sniffOk, downloadResponse, nowIso, sendEmail, storeUpload,
  getSettings, bankOn, renderLetter, sha256, nextInvoiceNumber, parsePence, gbp,
  SERVICES, SERVICE_STATUSES, ORDER_STATUSES, DEFAULT_CHECKLIST, smartChecklist, addChecklist, DEFAULT_LETTER, files, randomToken, hmac, FIRM_DOC_TYPES, ensureDocExtras, nextCertRef,
  isAdminEmail, ensureClientNumbers } from "../../_shared/portal.js";
import { splitYears, backfillKyc, activateFromInvite, sendAgreementAndInvoice, ensureKycTable, ensureQuoteTables, quoteEvent, nextQuoteNumber, expireQuotes, acceptedQuoteFor, closeQuote, invoiceFromQuote } from "../../_shared/autoflow.js";


import { ensurePushSchema, vapid, pushToStaff } from "../../_shared/push.js";
import { makeZip } from "../../_shared/zip.js";
import { maybeSyncAlert } from "../../_shared/sync.js";
import { idReview, idApprove, idReject } from "../../_shared/id-review.js";
import { crmApi } from "../../_shared/crm-api.js";
import { financeApi, finRole } from "../../_shared/finance.js";
import { keepInvoice, matchedPence } from "../../_shared/ledger.js";
import { checkIdFile, idNeedsApproval, approveId, HOLD_MSG } from "../../_shared/kyc.js";
import { ensureDeadlines, withDeadlines, rulesOf, cleanRules, setDeadline } from "../../_shared/deadlines.js";
import { backupStatus, saveKey, setState } from "../../_shared/backup.js";
import { aiReady, suggestReply } from "../../_shared/ai.js";
import { rateLimit } from "../../_shared/portal.js";
import { daily, buildDigest, sendDigest, searchAll, ensureFeedback, autoChecklistOnPaid } from "../../_shared/extras.js";
import { chatList, chatPost, chatUnread, ensureChat, chatTopics, chatThreads, cleanTopic, chatMeta, touchPresence, maybeRunChatEmails, chatAttach, chatFile, chatDelete } from "../../_shared/chat.js";
import { ensureLetters, newLetterId, newLetterKey, cleanLetter, nextLetterRef, letterRow } from "../../_shared/letters.js";
import { syncReferrals, ensureReferralSchema, linkReferral, referralPercent } from "../../_shared/referrals.js";
import { ensurePartnerSchema, caseRef, PARTNER_SERVICES, CASE_STATUSES, partnerChecklist } from "../../_shared/partners.js";
// ---- What Fiza looks at (only her login; nobody else's views are recorded). Repeats within the gap are not written again.
const VIEW_TABS = { tHome: "Home", tClients: "Clients", tSignups: "To do", tJobs: "Jobs", tRenew: "Renewals", tReports: "Reports", tChats: "Chat", tQuotes: "Quotes", tOrders: "Orders",
  tEnquiries: "Enquiries & Calls", tPartners: "Partners", tAssoc: "Outsourcing", tLetters: "Letters", tContacts: "Contacts", tFinance: "Finance", tAudit: "Activity log", tSettings: "Settings" };
const FIZA_EMAIL = "fiza@nextgenca.co.uk";
// her email, plus the login name and email if her staff login uses another address
async function fizaActors(env) {
  const out = new Set([FIZA_EMAIL]);
  try { for (const l of (await env.DB.prepare("SELECT username, email FROM staff_logins WHERE LOWER(username) LIKE 'fiza%' OR LOWER(email) = ?").bind(FIZA_EMAIL).all()).results) { out.add(l.username.toLowerCase()); out.add(l.email.toLowerCase()); } } catch (e) {}
  return [...out];
}
async function isFiza(env, email) { return (await fizaActors(env)).includes(String(email || "").toLowerCase()); }
// gapMin 0 = once a day (UK date)
async function noteView(env, request, s, action, detail, gapMin) {
  try {
    if (!(await isFiza(env, s.email))) return;
    const last = await env.DB.prepare("SELECT at FROM audit WHERE actor = ? AND action = ? AND COALESCE(detail,'') = ? ORDER BY id DESC LIMIT 1").bind(s.email, action, detail).first();
    const day = d => new Date(d).toLocaleDateString("en-GB", { timeZone: "Europe/London" });
    if (last && (gapMin ? Date.now() - Date.parse(last.at) < gapMin * 60000 : day(last.at) === day(Date.now()))) return;
    await audit(env, request, s.email, action, detail);
  } catch (e) { /* never block the page on this */ }
}
async function noteClientView(env, request, s, action, id) {
  try {
    if (!(await isFiza(env, s.email))) return;
    const c = await env.DB.prepare("SELECT name FROM clients WHERE id = ?").bind(id).first();
    if (c) await noteView(env, request, s, action, cleanText(`${c.name} (client#${id})`, 200), 30);
  } catch (e) {}
}

export async function onRequest(context) {
  const { request, env, params } = context;
  try {
    await ensureSchema(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);
    if (s.role !== "admin") return bad("Not allowed.", 403);
    const route = (params.route || []).join("/");
    const m = request.method;
    let x;

    if (route === "meta" && m === "GET") await noteView(env, request, s, "portal_opened", "", 0);
    if (route === "meta" && m === "GET") return json({ finance: finRole(env, s.email, await isFiza(env, s.email)), trackViews: await isFiza(env, s.email), services: SERVICES, serviceStatuses: SERVICE_STATUSES, orderStatuses: ORDER_STATUSES, checklists: DEFAULT_CHECKLIST, docTypes: FIRM_DOC_TYPES, reminderDays: REMINDER_DAYS, email: s.email });
    // steps of a job and the person doing it
    if ((x = route.match(/^jobs\/(\d+)\/step$/)) && m === "PUT") {
      const b = await body(request), inv = await env.DB.prepare("SELECT i.id, i.description, e.service FROM invoices i LEFT JOIN engagements e ON e.id = i.engagement_id WHERE i.id = ?").bind(Number(x[1])).first();
      const st = inv && stepsFor(inv.service || inv.description.split(" · ")[0].split(" — ")[0]).find(z => z.k === b.k && !z.auto);
      if (!st) return bad("Step not found.", 404);
      await setStep(env, inv.id, st.k, !!b.done, s.email); await audit(env, request, s.email, "job_step", `invoice#${inv.id} ${st.label}: ${b.done ? "done" : "open"}`);
      return json({ ok: true });
    }
    if ((x = route.match(/^jobs\/(\d+)\/assign$/)) && m === "PUT") {
      const n = cleanText((await body(request)).name, 40);
      if (n && !PEOPLE.includes(n)) return bad("Choose a person.");
      await setAssignee(env, Number(x[1]), n, s.email); await audit(env, request, s.email, "job_assigned", `invoice#${x[1]} ${n || "nobody"}`);
      return json({ ok: true });
    }
    // tax bills shown in the client's portal
    if ((x = route.match(/^clients\/(\d+)\/tax-bills$/))) {
      if (m === "GET") return json({ items: await billsFor(env, Number(x[1])), kinds: Object.entries(BILL_KINDS).map(([k, v]) => ({ k, label: v.label })) });
      if (m === "POST") {
        if (!(await env.DB.prepare("SELECT id FROM clients WHERE id = ?").bind(Number(x[1])).first())) return bad("Client not found.", 404);
        const r = await addBill(env, Number(x[1]), await body(request), s.email);
        if (r.error) return bad(r.error);
        await audit(env, request, s.email, "tax_bill_added", `client#${x[1]} ${gbp(r.pence)}`); return json({ ok: true, id: r.id });
      }
    }
    if ((x = route.match(/^tax-bills\/(\d+)$/)) && m === "DELETE") { await env.DB.prepare("DELETE FROM tax_bills WHERE id = ?").bind(Number(x[1])).run(); await audit(env, request, s.email, "tax_bill_removed", "#" + x[1]); return json({ ok: true }); }
    // reports: money in, and who must join Making Tax Digital
    if ((x = route.match(/^reports\/service\/(\d+)$/)) && m === "PUT") {
      const r = await setParts(env, Number(x[1]), await body(request), s.email); if (r.error) return bad(r.error);
      await audit(env, request, s.email, "revenue_split", `${r.number} ${r.lines.map(l => l.group + " " + gbp(l.pence)).join(", ")}`.slice(0, 400));
      return json({ ok: true });
    }
    if (route === "reports" && m === "GET") return json({ money: await moneyReport(env), mtd: await mtdList(env) });
    if (route === "mtd" && m === "PUT") {
      const b = await body(request), cid = Number(b.client_id);
      if (!cid) return bad("Client not found.", 404);
      const err = await setMtdIncome(env, cid, Number(b.year), b.income, s.email); if (err) return bad(err);
      await audit(env, request, s.email, "mtd_income", `client#${cid} ${Number(b.year)}`); return json({ ok: true });
    }
    // AI: what is this file? Staff press the button, and staff accept or ignore the answer
    if ((x = route.match(/^clients\/(\d+)\/doc-reads$/)) && m === "GET") return json({ on: aiReady(env), items: await docReads(env, Number(x[1])) });
    if ((x = route.match(/^documents\/(\d+)\/read$/)) && m === "POST") {
      const r = await readDoc(env, Number(x[1])); if (r.error) return bad(r.error);
      await audit(env, request, s.email, "document_ai_read", "#" + x[1]); return json(r);
    }
    if ((x = route.match(/^documents\/(\d+)\/match$/)) && m === "POST") {
      const b = await body(request), d = await env.DB.prepare("SELECT id, client_id FROM documents WHERE id = ?").bind(Number(x[1])).first();
      if (!d) return bad("Document not found.", 404);
      const u = await env.DB.prepare("UPDATE checklist SET document_id = ?, done_at = ? WHERE id = ? AND client_id = ? AND done_at IS NULL").bind(d.id, nowIso(), Number(b.item_id), d.client_id).run();
      if (!u.meta.changes) return bad("That item is already ticked.");
      await audit(env, request, s.email, "checklist_matched", `document#${d.id} item#${Number(b.item_id)}`); return json({ ok: true });
    }
    if (route === "todo" && m === "GET") return json(await todoList(env));
    if (route === "todo/seen" && m === "POST") {
      const k = cleanText((await body(request)).key, 120);
      if (!/^(paid|draft|changes|letter):\d+/.test(k)) return bad("Not found.", 404);
      await todoSeen(env, k, s.email); await audit(env, request, s.email, "todo_done", k);
      return json({ ok: true });
    }
    if (route === "signups" && m === "GET") {
      await ensureDocExtras(env);
      try { await env.DB.prepare("ALTER TABLE clients ADD COLUMN id_checked_at TEXT").run(); } catch (e) { /* already there */ }
      const r = await env.DB.prepare(`SELECT c.*, (SELECT COUNT(*) FROM invoices i WHERE i.client_id = c.id AND i.status = 'unpaid') AS unpaid,
        (SELECT COUNT(*) FROM invoices i WHERE i.client_id = c.id AND i.status = 'unpaid' AND i.client_says_paid_at IS NOT NULL) AS says_paid,
        (SELECT s.service FROM services s WHERE s.client_id = c.id AND s.status = 'Under review' ORDER BY s.id DESC LIMIT 1) AS review_service,
        (SELECT s.updated_at FROM services s WHERE s.client_id = c.id AND s.status = 'Under review' ORDER BY s.id DESC LIMIT 1) AS review_since,
        (SELECT COUNT(*) FROM documents d WHERE d.client_id = c.id AND d.uploaded_by = 'client' AND d.category NOT LIKE 'kyc%' AND d.category != 'payment_proof') AS docs,
        (SELECT COUNT(*) FROM checklist k WHERE k.client_id = c.id AND k.done_at IS NULL) AS missing,
        (SELECT COUNT(*) FROM orders o WHERE o.client_id = c.id AND o.status = 'New') AS new_orders,
        (SELECT d.title FROM documents d WHERE d.client_id = c.id AND d.change_requested = 1 ORDER BY d.id DESC LIMIT 1) AS draft_changes,
        (SELECT d.title FROM documents d WHERE d.client_id = c.id AND d.category = 'draft' AND d.approved_at IS NOT NULL AND d.approved_at > datetime('now','-30 days')
           AND EXISTS (SELECT 1 FROM services s WHERE s.client_id = c.id AND s.status NOT IN ('Submitted','Completed','Not started')) ORDER BY d.id DESC LIMIT 1) AS draft_approved,
        (SELECT i.number FROM invoices i WHERE i.client_id = c.id AND i.status = 'paid' AND i.paid_at > datetime('now','-7 days') ORDER BY i.paid_at DESC LIMIT 1) AS paid_recent,
        (SELECT MAX(d.created_at) FROM documents d WHERE d.client_id = c.id AND d.category = 'kyc_id' AND d.uploaded_by = 'client' AND d.created_at >= '2026-12-20') AS id_uploaded_at
        FROM clients c WHERE c.stage IN ('kyc','review')
          OR (c.id_checked_at IS NULL AND c.stage NOT IN ('kyc','review') AND EXISTS (SELECT 1 FROM documents d WHERE d.client_id = c.id AND d.category = 'kyc_id' AND d.uploaded_by = 'client' AND d.created_at >= '2026-12-20')) OR EXISTS (SELECT 1 FROM invoices i WHERE i.client_id = c.id AND i.status = 'unpaid')
          OR EXISTS (SELECT 1 FROM services s WHERE s.client_id = c.id AND s.status = 'Under review')
          OR EXISTS (SELECT 1 FROM orders o WHERE o.client_id = c.id AND o.status = 'New')
          OR EXISTS (SELECT 1 FROM documents d WHERE d.client_id = c.id AND (d.change_requested = 1 OR (d.category = 'draft' AND d.approved_at > datetime('now','-30 days') AND EXISTS (SELECT 1 FROM services s WHERE s.client_id = c.id AND s.status NOT IN ('Submitted','Completed','Not started')))))
        ORDER BY COALESCE((SELECT MAX(s.updated_at) FROM services s WHERE s.client_id = c.id AND s.status = 'Under review'), c.created_at) DESC LIMIT 200`).all();
      return json({ items: r.results });
    }
    if (route === "quotes" && m === "GET") return await listQuotes(env, request);
    if (route === "quotes" && m === "POST") return await createQuote(env, request, s);
    if ((x = route.match(/^quotes\/(\d+)$/)) && m === "GET") return await getQuote(env, Number(x[1]));
    if ((x = route.match(/^quotes\/(\d+)$/)) && m === "DELETE") return await deleteQuote(env, request, s, Number(x[1]));
    if ((x = route.match(/^quotes\/(\d+)\/withdraw$/)) && m === "POST") return await withdrawQuote(env, request, s, Number(x[1]));
    if ((x = route.match(/^quotes\/(\d+)\/resend$/)) && m === "POST") return await resendQuote(env, request, s, Number(x[1]));
    if ((x = route.match(/^quotes\/(\d+)\/remind$/)) && m === "POST") return await remindQuote(env, request, s, Number(x[1]));
    // upload links: a second person can send documents for a quote or a client (upload only)
    if ((x = route.match(/^(quotes|clients)\/(\d+)\/upload-links$/))) {
      const { createUploadLink, listUploadLinks } = await import("../../_shared/upload-links.js");
      const key = x[1] === "quotes" ? "quoteId" : "clientId";
      if (m === "GET") return json({ items: await listUploadLinks(env, { [key]: Number(x[2]) }) });
      if (m === "POST") { const b = await request.json().catch(() => ({})); const r = await createUploadLink(env, request, s.email, Object.assign({}, b, { [key]: Number(x[2]) })); return r.error ? bad(r.error) : json(r); }
    }
    if ((x = route.match(/^upload-links\/(\d+)$/)) && m === "DELETE") { const { revokeUploadLink } = await import("../../_shared/upload-links.js"); const r = await revokeUploadLink(env, request, s.email, Number(x[1])); return r.error ? bad(r.error) : json(r); }
    if ((x = route.match(/^link-uploads\/(\d+)\/file$/)) && m === "GET") {
      const { linkUploadFile } = await import("../../_shared/upload-links.js");
      const r = await linkUploadFile(env, Number(x[1])); if (!r) return bad("File not found.", 404);
      await audit(env, request, s.email, "link_upload_downloaded", "#" + x[1]);
      return downloadResponse(r.body, r.f.filename, r.f.content_type);
    }
    // search everything, today's summary, automation
    if (route === "search" && m === "GET") return json({ items: await searchAll(env, new URL(request.url).searchParams.get("q")) });
    if (route === "digest" && m === "GET") return json(await buildDigest(env));
    if (route === "digest/send" && m === "POST") { const r = await sendDigest(env); return r.sent ? json({ ok: true, sent: r.sent }) : bad("No phone has notifications switched on. Turn them on in the Chat tab first."); }
    if (route === "automation/run" && m === "POST") return json({ ok: true, quotes: await autoQuoteFollowUps(env, request) });
    // Nightly encrypted backup: only Sheryar sets its password (made in his browser; the portal gets the public key and the locked private key)
    if (route === "crm" || route.startsWith("crm/")) return await crmApi(env, request, s, route.slice(4), finRole(env, s.email, await isFiza(env, s.email)) === "owner");
    if (route === "finance" || route.startsWith("finance/")) return await financeApi(env, request, s, route.slice(8), await isFiza(env, s.email));
    if (route === "backup" && m === "GET") return json({ ...(await backupStatus(env)), owner: !(await isFiza(env, s.email)) });
    if (route === "backup" && (m === "PUT" || m === "POST")) {
      if (await isFiza(env, s.email)) return bad("Only Sheryar can change the backup.", 403);
      if (m === "PUT") { const err = await saveKey(env, await body(request)); if (err) return bad(err); }
      else { await env.DB.prepare("DELETE FROM backup_state WHERE k = 'aud'").run(); await setState(env, "pin_until", Date.now() + 24 * 36e5); }
      await audit(env, request, s.email, m === "PUT" ? "backup_password_set" : "backup_reconnect");
      return json(await backupStatus(env));
    }
    if (route === "settings" && m === "GET") return json(await getSettings(env));
    if (route === "settings" && m === "PUT") return await saveSettings(env, request, s);
    if ((x = route.match(/^clients\/(\d+)\/approve$/)) && m === "POST") return await approve(env, request, s, Number(x[1]));
    if ((x = route.match(/^clients\/(\d+)\/reject$/)) && m === "POST") return await reject(env, request, s, Number(x[1]));
    if ((x = route.match(/^invoices\/(\d+)\/view$/)) && m === "GET") { const d = await invoiceData(env, Number(x[1])); return d ? invoicePageResponse(d, env.SITE_URL || "https://nextgenca.co.uk") : bad("Invoice not found.", 404); }
    if ((x = route.match(/^invoices\/(\d+)\/remind$/)) && m === "POST") { const r = await remindPayment(env, request, Number(x[1]), s.email); return r.error ? bad(r.error, r.status || 400) : json(r); }
    if ((x = route.match(/^invoices\/(\d+)\/send$/)) && m === "POST") { const r = await sendInvoiceEmail(env, request, Number(x[1]), s.email, cleanText((await body(request)).note, 1000)); return r.error ? bad(r.error) : json(r); }
    if ((x = route.match(/^invoices\/(\d+)$/)) && m === "PUT") return await updateInvoice(env, request, s, Number(x[1]));
    if ((x = route.match(/^invoices\/(\d+)$/)) && m === "DELETE") return await deleteRecordedPayment(env, request, s, Number(x[1]));
    if (route === "chat/unread" && m === "GET") { await touchPresence(env, "firm"); await maybeRunChatEmails(env, request); await maybeSyncAlert(env); return json({ items: await chatUnread(env) }); }
    // phone notifications for staff (admin portal installed as an app)
    if (route === "push/key" && m === "GET") { await ensurePushSchema(env); return json({ key: (await vapid(env)).pub }); }
    if (route === "push/subscribe" && m === "POST") {
      await ensurePushSchema(env);
      const sub = ((await body(request)) || {}).subscription || {};
      const ep = String(sub.endpoint || ""), k = sub.keys || {};
      if (!/^https:\/\//.test(ep) || ep.length > 1000 || !k.p256dh || !k.auth) return bad("This device could not be set up for notifications.");
      await env.DB.prepare("INSERT INTO push_subs (client_id, endpoint, p256dh, auth, ua, created_at, staff) VALUES (0, ?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET client_id = 0, p256dh = excluded.p256dh, auth = excluded.auth, staff = excluded.staff, fails = 0")
        .bind(ep, String(k.p256dh).slice(0, 200), String(k.auth).slice(0, 100), (request.headers.get("user-agent") || "").slice(0, 200), nowIso(), s.email).run();
      return json({ ok: true });
    }
    if (route === "push/unsubscribe" && m === "POST") {
      await ensurePushSchema(env);
      await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ? AND staff IS NOT NULL").bind(String(((await body(request)) || {}).endpoint || "")).run();
      return json({ ok: true });
    }
    if (route === "push/test" && m === "POST") {
      const n = await pushToStaff(env, { title: "Notifications are on", body: "You will get a notification here when a client writes in the portal chat.", url: "/portal-admin?chat=0" });
      return n ? json({ ok: true, sent: n }) : bad("The test did not arrive. Switch notifications off and on again.");
    }
    if (route === "chat/threads" && m === "GET") return json({ items: await chatThreads(env) });
    if ((x = route.match(/^clients\/(\d+)\/chat\/topics$/)) && m === "GET") return json({ items: await chatTopics(env, Number(x[1]), "firm") });
    // AI draft for staff: a reply to read, edit and send yourself, plus suggested prices from the rate card. Never sent, never saved.
    if (route === "ai/status" && m === "GET") return json({ on: aiReady(env) });
    if (route === "health" && m === "GET") {
      const { runHealth, sendHealth, healthText } = await import("../../_shared/health.js");
      const r = await runHealth(env, request);
      if (new URL(request.url).searchParams.get("email") === "1") await sendHealth(env, request, r);
      if (new URL(request.url).searchParams.get("format") === "text" || (request.headers.get("accept") || "").includes("text/html")) return new Response(healthText(r), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
      return json(r);
    }
    if ((x = route.match(/^clients\/(\d+)\/chat\/suggest$/)) && m === "POST") {
      if (!aiReady(env)) return bad("AI is not switched on yet. In Cloudflare: Pages → nextgenca-website → Settings → Bindings → Add → Workers AI, name it AI, then redeploy.", 503);
      if (!(await rateLimit(env, "ai:" + s.email, 60, 60 * 60 * 1000))) return bad("Too many AI drafts this hour. Please wait a little.", 429);
      const c = await env.DB.prepare("SELECT id, name, company FROM clients WHERE id = ?").bind(Number(x[1])).first();
      if (!c) return bad("Client not found.", 404);
      await ensureChat(env);
      const tp = cleanTopic(new URL(request.url).searchParams.get("topic"));
      const msgs = (await env.DB.prepare("SELECT side, body FROM client_messages WHERE client_id = ? AND " + (tp ? "topic = ?" : "topic IS NULL") + " ORDER BY id DESC LIMIT 12").bind(...(tp ? [c.id, tp] : [c.id])).all()).results.reverse();
      if (!msgs.some(v => v.side === "client")) return bad("The client has not written anything here yet.");
      const sv = (await env.DB.prepare("SELECT service, period, status FROM services WHERE client_id = ? AND status NOT IN ('Completed') ORDER BY id DESC LIMIT 4").bind(c.id).all()).results;
      const miss = (await env.DB.prepare("SELECT label FROM checklist WHERE client_id = ? AND done_at IS NULL LIMIT 8").bind(c.id).all()).results.map(v => v.label);
      try {
        const r = await suggestReply(env, { name: c.name, signature: "NextGen Chartered Accountant",
          context: `Existing client${c.company ? " (" + c.company + ")" : ""}. Open work: ${sv.map(v => v.service + (v.period ? " " + v.period : "") + " – " + v.status).join("; ") || "none"}. Documents we are still waiting for: ${miss.join("; ") || "none"}.`,
          conversation: msgs.map(v => ({ who: v.side === "client" ? "Client" : "NextGen", text: v.body })) });
        await audit(env, request, s.email, "ai_draft", `chat client#${c.id}`);
        return json(r);
      } catch (e) { console.log("ai draft", e && e.message); return json({ error: "The AI could not write a draft just now (the free daily allowance may be used up). Please write the reply yourself.", detail: String(e && e.message || e).slice(0, 300) }, 503); }
    }
    // a photo, PDF or voice note in the chat
    if ((x = route.match(/^clients\/(\d+)\/chat\/attach$/)) && m === "POST") {
      const form = await request.formData();
      const r = await chatAttach(env, Number(x[1]), "firm", s.email, form.get("file"), form.get("text"), cleanTopic(new URL(request.url).searchParams.get("topic")));
      if (r.error) return bad(r.error);
      await audit(env, request, s.email, "chat_file", `client#${x[1]}`);
      return json(r);
    }
    if ((x = route.match(/^clients\/(\d+)\/chat\/file\/(\d+)$/)) && m === "GET") return (await chatFile(env, Number(x[1]), Number(x[2]), request)) || bad("File not found.", 404);
    if ((x = route.match(/^clients\/(\d+)\/chat\/(\d+)$/)) && m === "DELETE") {
      const r = await chatDelete(env, Number(x[1]), Number(x[2]));
      if (r.error) return bad(r.error);
      await audit(env, request, s.email, "chat_message_deleted", `client#${x[1]} msg#${x[2]}`);
      return json(r);
    }
    if ((x = route.match(/^clients\/(\d+)\/chat$/))) {
      const tp = cleanTopic(new URL(request.url).searchParams.get("topic"));
      if (m === "GET" && !new URL(request.url).searchParams.get("after")) await noteClientView(env, request, s, "chat_viewed", Number(x[1]));
      if (m === "GET") { const messages = await chatList(env, Number(x[1]), new URL(request.url).searchParams.get("after"), "firm", tp); return json({ messages, ...(await chatMeta(env, Number(x[1]), "firm", tp)) }); }
      if (m === "POST") {
        const r = await chatPost(env, Number(x[1]), "firm", s.email, (await body(request)).text, tp);
        if (r.error) return bad(r.error);
        await audit(env, request, s.email, "chat_reply", `client#${x[1]}`);
        return json(r);
      }
    }
    if (route === "clients" && m === "GET") return await listClients(env, request);
    if (route === "clients" && m === "POST") return await createClient(env, request, s);
    if ((x = route.match(/^clients\/(\d+)$/))) {
      if (m === "GET") { await noteClientView(env, request, s, "client_opened", Number(x[1])); return await getClient(env, Number(x[1]), request); }
      if (m === "PUT") return await updateClient(env, request, s, Number(x[1]));
      if (m === "DELETE") return await deleteClient(env, request, s, Number(x[1]));
    }
    // document / information checklist: add items by hand (the chaser reminds the client about every open item)
    if ((x = route.match(/^clients\/(\d+)\/checklist$/)) && m === "POST") {
      const id = Number(x[1]), b = await body(request);
      const items = (Array.isArray(b.labels) ? b.labels : String(b.labels || "").split("\n")).map(v => cleanText(v, 150)).filter(Boolean).slice(0, 30);
      if (!items.length) return bad("Write at least one item.");
      if (!(await env.DB.prepare("SELECT id FROM clients WHERE id = ?").bind(id).first())) return bad("Client not found.", 404);
      const now = nowIso();
      await env.DB.batch(items.map(label => env.DB.prepare("INSERT INTO checklist (client_id, engagement_id, label, created_at) VALUES (?, NULL, ?, ?)").bind(id, label, now)));
      await audit(env, request, s.email, "checklist_added", `client#${id} ${items.join("; ")}`.slice(0, 500));
      return json({ ok: true, added: items.length });
    }
    // smart fill: the checklist each open piece of work needs (work lines and open partner cases), adding only what is missing
    if ((x = route.match(/^clients\/(\d+)\/checklist\/auto$/)) && m === "POST") {
      const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(Number(x[1])).first();
      if (!c) return bad("Client not found.", 404);
      let labels = [];
      for (const sv of (await env.DB.prepare("SELECT service FROM services WHERE client_id = ? AND status NOT IN ('Completed', 'Submitted')").bind(c.id).all()).results) labels.push(...smartChecklist(sv.service, c));
      try { await ensurePartnerSchema(env); for (const pc of (await env.DB.prepare("SELECT service FROM partner_cases WHERE LOWER(applicant_email) = LOWER(?) AND status NOT IN ('Completed', 'Cancelled')").bind(c.email).all()).results) labels.push(...partnerChecklist(pc.service, c)); } catch (e) {}
      if (!labels.length) return bad("No open work with a standard checklist. Add the items by hand.");
      const added = await addChecklist(env, c.id, labels);
      await audit(env, request, s.email, "checklist_auto", `client#${c.id} ${added} item(s)`);
      return json({ ok: true, added });
    }
    // manual reminder: one email listing every open checklist item (partner firm copied by sendEmail)
    if ((x = route.match(/^clients\/(\d+)\/checklist\/remind$/)) && m === "POST") {
      const c = await env.DB.prepare("SELECT id, name, email FROM clients WHERE id = ?").bind(Number(x[1])).first();
      if (!c) return bad("Client not found.", 404);
      const open = (await env.DB.prepare("SELECT label FROM checklist WHERE client_id = ? AND done_at IS NULL ORDER BY id").bind(c.id).all()).results;
      if (!open.length) return bad("Nothing is open on the checklist.");
      const site = env.SITE_URL || "https://nextgenca.co.uk";
      const ok = await sendEmail(env, c.email, "A quick reminder from NextGen",
        `Dear ${c.name},\n\nA friendly reminder: we are waiting for the following from you so we can carry on with your work.\n\n${open.map(o => "  - " + o.label).join("\n")}\n\nYou can upload everything in your client portal:\n${site}/portal\n\nIf you have already sent this, or something has changed, just reply to this email.\n\nKind regards,\nNextGen Chartered Accountant`);
      if (!ok) return bad("The email could not be sent. Please try again.");
      await audit(env, request, s.email, "checklist_reminder_sent", `client#${c.id} ${open.length} item(s)`);
      return json({ ok: true, items: open.length });
    }
    if ((x = route.match(/^checklist\/(\d+)$/)) && (m === "PUT" || m === "DELETE")) {
      const it = await env.DB.prepare("SELECT * FROM checklist WHERE id = ?").bind(Number(x[1])).first();
      if (!it) return bad("Item not found.", 404);
      if (m === "DELETE") { await env.DB.prepare("DELETE FROM checklist WHERE id = ?").bind(it.id).run(); await audit(env, request, s.email, "checklist_removed", `client#${it.client_id} ${it.label}`); return json({ ok: true }); }
      const done = !!(await body(request)).done;
      await env.DB.prepare("UPDATE checklist SET done_at = ? WHERE id = ?").bind(done ? nowIso() : null, it.id).run();
      await audit(env, request, s.email, done ? "checklist_done" : "checklist_reopened", `client#${it.client_id} ${it.label}`);
      return json({ ok: true });
    }
    if ((x = route.match(/^clients\/(\d+)\/payments$/)) && m === "POST") return await recordPayment(env, request, s, Number(x[1]));
    // automatic chasers
    if (route === "chase" && m === "GET") return json(await planChase(env));
    if (route === "chase/run" && m === "POST") return json(await runChase(env, request, { actor: s.email, force: true }));
    if ((x = route.match(/^clients\/(\d+)\/no-chase$/)) && m === "PUT") { await ensureChaseSchema(env); const on = !!(await body(request)).paused; await env.DB.prepare("UPDATE clients SET no_chase = ? WHERE id = ?").bind(on ? 1 : 0, Number(x[1])).run(); await audit(env, request, s.email, on ? "chase_paused" : "chase_resumed", "client#" + x[1]); return json({ ok: true }); }
    // monthly plans
    if ((x = route.match(/^clients\/(\d+)\/plans$/)) && m === "POST") {
      const b = await body(request), pence = parsePence(b.amount), service = cleanText(b.service, 120);
      if (!service) return bad("Enter the service.");
      if (!pence || pence < 500) return bad("Enter the monthly fee (at least £5).");
      const r = await createPlan(env, request, s.email, Number(x[1]), { service, pence, note: cleanText(b.note, 200), start: startDate(b.start), email: b.email !== false });
      return r.error ? bad(r.error) : json(r);
    }
    if ((x = route.match(/^plans\/(\d+)\/start$/)) && m === "PUT") { const r = await setStart(env, request, s.email, Number(x[1]), (await body(request)).start); return r.error ? bad(r.error, r.status || 400) : json(r); }
    if ((x = route.match(/^plans\/(\d+)\/(cancel|pause|resume)$/)) && m === "POST") {
      try { const r = await changePlan(env, request, s.email, Number(x[1]), x[2]); return r.error ? bad(r.error, r.status || 400) : json(r); }
      catch (e) { return bad(e.message); }
    }
    // Companies House
    if (route === "companies-house/search" && m === "GET") { try { return json({ items: await chSearch(env, cleanText(new URL(request.url).searchParams.get("q"), 100)) }); } catch (e) { return bad(e.message); } }
    if ((x = route.match(/^clients\/(\d+)\/companies-house$/))) {
      if (m === "PUT") { const b = await body(request); const r = await linkCompany(env, request, s.email, Number(x[1]), b.number, b.track); return r.error ? bad(r.error) : json(r); }
      if (m === "POST") { const r = await refreshCompany(env, request, Number(x[1]), s.email); return r.error ? bad(r.error) : json(r); }
      if (m === "DELETE") return json(await unlinkCompany(env, request, s.email, Number(x[1])));
    }
    // Revise an engagement letter the client has not signed yet: same agreement, same invoice and fee, new wording.
    // The client is emailed and signs the revised letter in the portal. A signed letter can never be changed here.
    if ((x = route.match(/^engagements\/(\d+)\/revise$/)) && m === "POST") {
      for (const col of ["revised_at TEXT", "revisions INTEGER NOT NULL DEFAULT 0"]) { try { await env.DB.prepare("ALTER TABLE engagements ADD COLUMN " + col).run(); } catch (e) { /* already there */ } }
      const e = await env.DB.prepare("SELECT e.*, c.name, c.email FROM engagements e JOIN clients c ON c.id = e.client_id WHERE e.id = ?").bind(Number(x[1])).first();
      if (!e) return bad("Agreement not found.", 404);
      if (e.status !== "sent") return bad("This agreement is already signed, so it cannot be changed. Send a new agreement instead.");
      const b = (await body(request)) || {};
      const text = String(b.letter_text || "").replace(/\r\n/g, "\n").trim().slice(0, 30000);
      if (text.length < 200) return bad("The letter text looks too short. Paste the full revised letter.");
      if (text === (e.letter_text || "").trim()) return bad("Nothing has changed in the letter.");
      const now = nowIso(), n = (e.revisions || 0) + 1;
      await env.DB.prepare("UPDATE engagements SET letter_text = ?, letter_hash = ?, revised_at = ?, revisions = ? WHERE id = ? AND status = 'sent'")
        .bind(text, await sha256(text), now, n, e.id).run();
      const inv = await env.DB.prepare("SELECT number, status FROM invoices WHERE engagement_id = ? ORDER BY id DESC LIMIT 1").bind(e.id).first();
      await audit(env, request, s.email, "agreement_revised", `#${e.id} client#${e.client_id} ${e.service} revision ${n}${inv ? " invoice " + inv.number + " unchanged" : ""}`);
      let emailed = false;
      if (b.notify !== false) {
        const site = env.SITE_URL || "https://nextgenca.co.uk";
        await sendEmail(env, e.email, "Your revised NextGen engagement letter is ready to sign",
          `Dear ${e.name},\n\nWe have revised your engagement letter for ${e.service}${e.period ? " (" + e.period + ")" : ""}. The fee stays the same (${gbp(e.fee_pence)})${inv ? " and your invoice " + inv.number + " is unchanged" : ""}.\n\nPlease log in to your client portal, read the revised letter and sign it online:\n${site}/portal\n\nIf you have any questions, just reply to this email.\n\nKind regards,\nNextGen Chartered Accountant`);
        emailed = true;
      }
      return json({ ok: true, revision: n, revised_at: now, emailed });
    }
    // jobs: every paid client invoice with its progress
    if (route === "jobs" && m === "GET") {
      const r = await listJobs(env);
      try { r.renewals = await renewals(env, r.items); } catch (e) { console.log("renewals failed", e && e.message); r.renewals = { items: [], due: 0 }; }
      try { await addSteps(env, r.items); r.people = PEOPLE; } catch (e) { console.log("steps failed", e && e.message); }
      await ensureDeadlines(env);
      r.deadline_rules = rulesOf(await getSettings(env));
      r.items = withDeadlines(r.items, (await env.DB.prepare("SELECT * FROM job_meta").all()).results, r.deadline_rules);
      try { r.items = await decorateJobs(env, r.items); } catch (e) { console.log("job activity failed", e && e.message); }
      try { r.finance = finRole(env, s.email, await isFiza(env, s.email)); if (r.finance) { const { jobCosts } = await import("../../_shared/expenses.js"); const c = await jobCosts(env); r.items.forEach(j => { j.costs = c.get(j.id) || 0; }); } } catch (e) { console.log("job costs failed", e && e.message); }
      return json(r);
    }
    // Home page: today's figures, what needs a person, and what happened last
    if (route === "home" && m === "GET") return json(await home(env, (await listJobs(env)).items));
    if (route === "home/list" && m === "GET") { const l = await homeList(env, new URL(request.url).searchParams.get("what")); return l ? json(l) : bad("Unknown list.", 404); }
    // staff looked at this client's documents: they are no longer "new"
    if ((x = route.match(/^clients\/(\d+)\/docs-seen$/)) && m === "POST") { await docsSeen(env, Number(x[1])); return json({ ok: true }); }
    // Didit at a glance for Settings (nothing is bought or started here)
    if (route === "kyc-status" && m === "GET") {
      const { diditBalance, KYC_PRICE } = await import("../../_shared/kyc.js");
      let b = { ok: false, status: "off" }; try { if (env.DIDIT_API_KEY) b = await diditBalance(env); } catch (e) { b = { ok: false, status: "no answer" }; }
      let paused = false; try { paused = !!(env.DOCS_KV && await env.DOCS_KV.get("didit_off")); } catch (e) {}
      return json({ balance: b.ok ? b.balance : null, price: KYC_PRICE, left: b.ok ? Math.floor(b.balance / KYC_PRICE + 1e-9) : null, error: b.ok ? "" : String(b.status), paused });
    }
    if (route === "jobs/deadline-rules" && m === "GET") return json({ rules: rulesOf(await getSettings(env)) });
    // statutory and internal deadline of a job: always set or confirmed by a person, never emailed to the client
    if ((x = route.match(/^jobs\/(\d+)\/deadline$/)) && m === "PUT") {
      const b = await body(request), err = await setDeadline(env, Number(x[1]), b, s.email);
      if (err) return bad(err);
      await audit(env, request, s.email, "job_deadline", `invoice#${x[1]} ${b.type} ${b.none ? "none applies" : b.date || "cleared"}${b.confirmed ? " (suggestion confirmed)" : ""}`);
      return json({ ok: true });
    }
    // red / amber / green per client, and "not needed" for a client's next-year work
    if (route === "client-health" && m === "GET") return json({ items: await clientHealth(env) });
    if (route === "renewals/skip" && m === "POST") {
      const b = await body(request), cid = Number(b.client_id), kind = cleanText(b.kind, 20), period = cleanText(b.period, 60);
      if (!cid || !["sa", "accounts"].includes(kind) || !period) return bad("Not found.", 404);
      await skipRenewal(env, cid, kind, period, s.email);
      await audit(env, request, s.email, "renewal_not_needed", `client#${cid} ${kind} ${period}`);
      return json({ ok: true });
    }
    // finish a whole job in one go (all its work lines Completed), or open it again
    // an ongoing monthly client: the job leaves the active list and sits under Monthly clients (and back)
    if ((x = route.match(/^jobs\/(\d+)\/monthly$/)) && m === "PUT") {
      const inv = await env.DB.prepare("SELECT id, number, client_id, engagement_id FROM invoices WHERE id = ? AND status = 'paid'").bind(Number(x[1])).first();
      if (!inv) return bad("Job not found.", 404);
      const on = !!(await body(request)).on, key = inv.engagement_id ? ["eng", inv.engagement_id] : ["inv", inv.id];
      await ensureOrderTrack(env);
      if (on) await env.DB.prepare("INSERT INTO order_track (src, src_id, state, updated_at, updated_by) VALUES (?, ?, 'Monthly', ?, ?) ON CONFLICT(src, src_id) DO UPDATE SET state = 'Monthly', updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(...key, nowIso(), s.email).run();
      else await env.DB.prepare("DELETE FROM order_track WHERE src = ? AND src_id = ? AND state = 'Monthly'").bind(...key).run();
      await audit(env, request, s.email, on ? "job_to_monthly" : "job_to_active", `${inv.number} client#${inv.client_id}`);
      return json({ ok: true });
    }
    if ((x = route.match(/^jobs\/(\d+)\/(complete|reopen)$/)) && m === "POST") {
      const inv = await env.DB.prepare("SELECT i.*, e.service AS e_service, e.period AS e_period FROM invoices i LEFT JOIN engagements e ON e.id = i.engagement_id WHERE i.id = ?").bind(Number(x[1])).first();
      if (!inv) return bad("Job not found.", 404);
      await listJobs(env); // makes sure older work lines are tied to this job
      if (x[2] === "complete" && await idNeedsApproval(env, inv.client_id)) return bad(HOLD_MSG, 409);
      const today = nowIso().slice(0, 10), now = nowIso();
      if (x[2] === "complete") {
        const r = await env.DB.prepare("UPDATE services SET status = 'Completed', completed_date = COALESCE(completed_date, ?), updated_at = ? WHERE invoice_id = ? AND status NOT IN ('Completed','Submitted')").bind(today, now, inv.id).run();
        const any = await env.DB.prepare("SELECT COUNT(*) AS n FROM services WHERE invoice_id = ?").bind(inv.id).first();
        if (!any.n) await env.DB.prepare("INSERT INTO services (client_id, service, period, status, start_date, completed_date, fee, invoice_id, created_at, updated_at) VALUES (?, ?, ?, 'Completed', ?, ?, ?, ?, ?, ?)")
          .bind(inv.client_id, inv.e_service || inv.description.split(" · ")[0].split(" — ")[0], inv.e_period || null, today, today, gbp(inv.amount_pence), inv.id, now, now).run();
        await ensureJobTasks(env);
        await env.DB.prepare("UPDATE job_tasks SET done_at = ?, done_by = ? WHERE invoice_id = ? AND done_at IS NULL").bind(now, s.email, inv.id).run();
        await audit(env, request, s.email, "job_completed", `${inv.number} client#${inv.client_id} (${r.meta.changes || 0} work line(s) closed)`);
      } else {
        await env.DB.prepare("UPDATE services SET status = 'In progress', completed_date = NULL, updated_at = ? WHERE invoice_id = ?").bind(now, inv.id).run();
        await audit(env, request, s.email, "job_reopened", `${inv.number} client#${inv.client_id}`);
      }
      return json({ ok: true });
    }
    // the job's tasks (one per line item of the order): add, tick / untick, remove
    if ((x = route.match(/^jobs\/(\d+)\/tasks$/)) && m === "POST") {
      await ensureJobTasks(env);
      const inv = await env.DB.prepare("SELECT id, number, client_id FROM invoices WHERE id = ?").bind(Number(x[1])).first();
      if (!inv) return bad("Job not found.", 404);
      const label = cleanText((await body(request)).label, 150);
      if (!label) return bad("Type the task first.");
      const mx = await env.DB.prepare("SELECT COALESCE(MAX(sort), -1) AS n FROM job_tasks WHERE invoice_id = ?").bind(inv.id).first();
      await env.DB.prepare("INSERT INTO job_tasks (invoice_id, label, sort, created_at) VALUES (?, ?, ?, ?)").bind(inv.id, label, (mx.n || 0) + 1, nowIso()).run();
      await env.DB.prepare("INSERT INTO job_meta (invoice_id, tasks_seeded, updated_by, updated_at) VALUES (?, 1, ?, ?) ON CONFLICT(invoice_id) DO UPDATE SET tasks_seeded = 1").bind(inv.id, s.email, nowIso()).run();
      await audit(env, request, s.email, "job_task_added", `${inv.number}: ${label}`);
      return json({ ok: true });
    }
    if ((x = route.match(/^jobs\/tasks\/(\d+)$/)) && (m === "PUT" || m === "DELETE")) {
      await ensureJobTasks(env);
      const t = await env.DB.prepare("SELECT t.*, i.number FROM job_tasks t JOIN invoices i ON i.id = t.invoice_id WHERE t.id = ?").bind(Number(x[1])).first();
      if (!t) return bad("Task not found.", 404);
      if (m === "DELETE") {
        await env.DB.prepare("DELETE FROM job_tasks WHERE id = ?").bind(t.id).run();
        await audit(env, request, s.email, "job_task_removed", `${t.number}: ${t.label}`);
        return json({ ok: true });
      }
      const done = !!(await body(request)).done;
      await env.DB.prepare("UPDATE job_tasks SET done_at = ?, done_by = ? WHERE id = ?").bind(done ? nowIso() : null, done ? s.email : null, t.id).run();
      await audit(env, request, s.email, done ? "job_task_done" : "job_task_reopened", `${t.number}: ${t.label}`);
      return json({ ok: true });
    }
    // the job's own checklist: add items by hand, or the standard list for its service
    if ((x = route.match(/^jobs\/(\d+)\/checklist(\/standard)?$/)) && m === "POST") {
      await ensureSchema(env);
      const inv = await env.DB.prepare("SELECT i.*, c.name, c.email, c.company FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?").bind(Number(x[1])).first();
      if (!inv) return bad("Job not found.", 404);
      let labels;
      if (x[2]) {
        const svs = (await env.DB.prepare("SELECT service FROM services WHERE invoice_id = ?").bind(inv.id).all()).results.map(v => v.service);
        labels = (svs.length ? svs : [inv.description]).flatMap(sv => smartChecklist(sv, inv));
        if (!labels.length) return bad("No standard list for this service. Add the items by hand.");
      } else {
        const b = (await body(request)) || {};
        labels = (Array.isArray(b.labels) ? b.labels : [b.label]).map(l => cleanText(l, 150)).filter(Boolean);
      }
      if (!labels.length) return bad("Type the item first.");
      const have = new Set((await env.DB.prepare("SELECT label FROM checklist WHERE client_id = ? AND (invoice_id = ? OR (? IS NOT NULL AND engagement_id = ? AND invoice_id IS NULL))").bind(inv.client_id, inv.id, inv.engagement_id, inv.engagement_id).all()).results.map(r => r.label.trim().toLowerCase()));
      const add = [...new Set(labels.map(l => String(l).trim().slice(0, 150)))].filter(l => l && !have.has(l.toLowerCase())).slice(0, 40);
      if (!add.length) return bad("Those items are already on the list.");
      const now = nowIso();
      await env.DB.batch(add.map(l => env.DB.prepare("INSERT INTO checklist (client_id, engagement_id, invoice_id, label, created_at) VALUES (?, ?, ?, ?, ?)").bind(inv.client_id, inv.engagement_id || null, inv.id, l, now)));
      await audit(env, request, s.email, "job_checklist_added", `${inv.number}: ${add.join(", ")}`.slice(0, 500));
      return json({ ok: true, added: add.length });
    }
    // remind the client about the documents still missing for this job (email)
    if ((x = route.match(/^jobs\/(\d+)\/remind-docs$/)) && m === "POST") {
      const job = (await listJobs(env)).items.find(j => j.id === Number(x[1]));
      if (!job) return bad("Job not found.", 404);
      if (!job.docs_missing.length) return bad("Nothing is missing for this job.");
      const site = env.SITE_URL || "https://nextgenca.co.uk";
      const note = cleanText((await body(request)).note, 1000);
      const ok = await sendEmail(env, job.email, `Documents still needed: ${job.service}`,
        `Dear ${job.client},\n\nTo carry on with your ${job.service}${job.period ? " (" + job.period + ")" : ""}, we still need the following from you:\n\n${job.docs_missing.map(d => "  - " + d).join("\n")}\n${note ? "\n" + note + "\n" : ""}\nIn your client portal, open "What we need": for each item you can type the answer (for example a number or a date) or upload a file – you can take photos with your phone too. You will see each item ticked off straight away.\n${site}/portal?need=1\n\nIf you have already sent them another way, or something is not available, just reply to this email and let us know.\n\nKind regards,\nNextGen Chartered Accountant`);
      if (!ok) return bad("The email could not be sent. Please try again.");
      await ensureJobMeta(env);
      await env.DB.prepare("INSERT INTO job_meta (invoice_id, docs_reminded_at, docs_reminded_n, updated_by, updated_at) VALUES (?, ?, 1, ?, ?) ON CONFLICT(invoice_id) DO UPDATE SET docs_reminded_at = excluded.docs_reminded_at, docs_reminded_n = job_meta.docs_reminded_n + 1, updated_by = excluded.updated_by, updated_at = excluded.updated_at")
        .bind(job.id, nowIso(), s.email, nowIso()).run();
      await audit(env, request, s.email, "docs_reminder", `${job.invoice} client#${job.client_id}: ${job.docs_missing.join(", ")}`.slice(0, 500));
      return json({ ok: true });
    }
    if ((x = route.match(/^jobs\/(\d+)\/promise$/)) && m === "PUT") {
      const d = cleanDate((await body(request)).date) || null;
      await ensureJobMeta(env);
      await env.DB.prepare("INSERT INTO job_meta (invoice_id, promise_date, updated_by, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(invoice_id) DO UPDATE SET promise_date = excluded.promise_date, updated_by = excluded.updated_by, updated_at = excluded.updated_at").bind(Number(x[1]), d, s.email, nowIso()).run();
      await audit(env, request, s.email, "job_promise", `invoice#${x[1]} ${d || "cleared"}`);
      return json({ ok: true });
    }
    if ((x = route.match(/^services\/(\d+)\/status$/)) && m === "PUT") {
      const st = cleanText((await body(request)).status, 40);
      if (!SERVICE_STATUSES.includes(st)) return bad("Choose a status.");
      const sv = await env.DB.prepare("SELECT * FROM services WHERE id = ?").bind(Number(x[1])).first();
      if (!sv) return bad("Not found.", 404);
      const done = ["Completed", "Submitted"].includes(st);
      if (done && await idNeedsApproval(env, sv.client_id)) return bad(HOLD_MSG, 409);
      await env.DB.prepare("UPDATE services SET status = ?, completed_date = CASE WHEN ? THEN COALESCE(completed_date, ?) ELSE completed_date END, updated_at = ? WHERE id = ?").bind(st, done ? 1 : 0, nowIso().slice(0, 10), nowIso(), sv.id).run();
      await audit(env, request, s.email, "service_updated", `#${sv.id} client#${sv.client_id} ${sv.service} ${sv.status} -> ${st}`);
      return json({ ok: true, left: st === "Completed" ? await unticked(env, sv.id) : null });
    }
    if (route === "contacts" && m === "GET") return await listContacts(env, request);
    if (route === "contacts" && m === "POST") return await saveContact(env, request, s, null);
    if ((x = route.match(/^contacts\/(\d+)$/)) && (m === "PUT" || m === "DELETE")) return m === "PUT" ? await saveContact(env, request, s, Number(x[1])) : await deleteContact(env, request, s, Number(x[1]));
    if ((x = route.match(/^clients\/(\d+)\/services$/)) && m === "POST") return await saveService(env, request, s, Number(x[1]), null);
    if ((x = route.match(/^services\/(\d+)\/remind$/)) && m === "POST") {
      const r = await runReminders(env, request, { actor: s.email, onlyServiceId: Number(x[1]), force: true });
      return r.sent ? json({ ok: true }) : bad("No reminder was sent. Check the work has a due date that has not passed, is not Submitted or Completed, and the client's portal access is on.");
    }
    if ((x = route.match(/^services\/(\d+)$/))) {
      if (m === "PUT") return await saveService(env, request, s, null, Number(x[1]));
      if (m === "DELETE") return await deleteService(env, request, s, Number(x[1]));
    }
    if ((x = route.match(/^clients\/(\d+)\/documents$/)) && m === "POST") return await uploadDoc(env, request, s, Number(x[1]));
    if ((x = route.match(/^clients\/(\d+)\/kyc-upload$/)) && m === "POST") return await staffKyc(env, request, s, Number(x[1]));
    // the ID itself, with Approve and Reject
    if ((x = route.match(/^clients\/(\d+)\/id-review$/)) && m === "GET") { const r = await idReview(env, Number(x[1])); return r ? json(r) : bad("Client not found.", 404); }
    if ((x = route.match(/^clients\/(\d+)\/id-(approve|reject)$/)) && m === "POST") {
      const r = x[2] === "approve" ? await idApprove(env, request, Number(x[1]), s.email) : await idReject(env, request, Number(x[1]), s.email, (await body(request)).reason);
      return r.error ? bad(r.error, r.status || 400) : json(r);
    }
    if ((x = route.match(/^clients\/(\d+)\/id-checked$/)) && m === "POST") {
      await approveId(env, Number(x[1]), s.email);
      await audit(env, request, s.email, "id_checked", "client#" + x[1]);
      return json({ ok: true });
    }
    if ((x = route.match(/^documents\/(\d+)$/)) && m === "DELETE") return await deleteDoc(env, request, s, Number(x[1]));
    if ((x = route.match(/^documents\/(\d+)\/download$/)) && m === "GET") return await downloadDoc(env, request, s, Number(x[1]));
    // remind the client to look at a draft and approve it (email), at most 3 times
    if ((x = route.match(/^documents\/(\d+)\/remind-approval$/)) && m === "POST") {
      await ensureDocExtras(env);
      const doc = await env.DB.prepare("SELECT d.*, c.name, c.email, c.active FROM documents d JOIN clients c ON c.id = d.client_id WHERE d.id = ?").bind(Number(x[1])).first();
      if (!doc) return bad("Document not found.", 404);
      if (!doc.needs_approval || doc.approved_at) return bad("This document is not waiting for approval.");
      if (!doc.active) return bad("This client's portal is switched off.");
      if ((doc.approval_reminders || 0) >= 3) return bad("3 reminders have already been sent. Please call or WhatsApp the client.");
      const first = String(doc.name || "").trim().split(/\s+/)[0] || "there";
      const site = env.SITE_URL || "https://nextgenca.co.uk";
      const sent = new Date(doc.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "long" });
      await sendEmail(env, doc.email, `Reminder: please review and approve ${doc.title}`,
        `Dear ${first},\n\nOn ${sent} we shared "${doc.title}" with you in your client portal for review. We cannot file it until you approve it.\n\nPlease log in, open Documents, read it, then press "Approve" – or "Request changes" and tell us what to change:\n${site}/portal\n\nIf you have any questions, just reply or send us a message in the portal.\n\nKind regards,\nNextGen Chartered Accountant`);
      await env.DB.prepare("UPDATE documents SET approval_reminders = COALESCE(approval_reminders, 0) + 1, approval_reminded_at = ? WHERE id = ?").bind(nowIso(), doc.id).run();
      await audit(env, request, s.email, "approval_reminder", `doc#${doc.id} ${doc.title}`);
      return json({ ok: true, count: (doc.approval_reminders || 0) + 1 });
    }
    // all of one client's files in one ZIP: ?group=client (uploaded by the client) or firm or all
    if ((x = route.match(/^clients\/(\d+)\/documents\/zip$/)) && m === "GET") {
      const c = await env.DB.prepare("SELECT id, name FROM clients WHERE id = ?").bind(Number(x[1])).first();
      if (!c) return bad("Client not found.", 404);
      const g = new URL(request.url).searchParams.get("group") || "client";
      const where = g === "firm" ? "uploaded_by = 'firm'" : g === "all" ? "1 = 1" : "uploaded_by <> 'firm' AND COALESCE(category, '') NOT LIKE 'kyc%'";
      const docs = (await env.DB.prepare(`SELECT id, title, filename, r2_key, size, created_at FROM documents WHERE client_id = ? AND ${where} ORDER BY id`).bind(c.id).all()).results;
      if (!docs.length) return bad("No files to download.", 404);
      if (docs.reduce((n, d) => n + (d.size || 0), 0) > 80 * 1024 * 1024) return bad("These files are over 80 MB together. Download them one by one.", 413);
      const used = new Set(), entries = [];
      for (const d of docs) {
        const st = await files(env).get(d.r2_key); if (!st) continue;
        const data = new Uint8Array(await new Response(st).arrayBuffer());
        let name = String(d.filename || "file").replace(/[\\/:*?"<>|]+/g, "_").slice(0, 120), base = name, n = 2;
        while (used.has(name.toLowerCase())) { const dot = base.lastIndexOf("."); name = dot > 0 ? base.slice(0, dot) + " (" + n + ")" + base.slice(dot) : base + " (" + n + ")"; n++; }
        used.add(name.toLowerCase()); entries.push({ name, data, date: new Date(d.created_at) });
      }
      if (!entries.length) return bad("The files could not be found.", 404);
      await audit(env, request, s.email, "firm_download_zip", `client#${c.id} ${g} ${entries.length} file(s)`);
      const label = g === "firm" ? "from NextGen" : g === "all" ? "all files" : "client uploads";
      return downloadResponse(makeZip(entries), `${c.name} - ${label}.zip`, "application/zip");
    }
    if (route === "orders/all" && m === "GET") return await allOrders(env);
    if (route === "orders/state" && m === "PUT") return await setOrderState(env, request, s);
    if (route === "orders" && m === "GET") return await listOrders(env, request);
    if ((x = route.match(/^orders\/(\d+)$/)) && m === "PUT") return await updateOrder(env, request, s, Number(x[1]));
    if (route.startsWith("letters")) return await letters(env, request, s, route, m);
    if (route === "today" && m === "GET") return await today(env, request);
    if (route === "referrals" && m === "GET") return await listReferrals(env, request);
    if ((x = route.match(/^referrals\/(\d+)\/paid$/)) && m === "POST") return await payReferral(env, request, s, Number(x[1]));
    if ((x = route.match(/^clients\/(\d+)\/referrer$/)) && m === "POST") return await setReferrer(env, request, s, Number(x[1]));
    if (route === "view" && m === "POST") {
      const tab = VIEW_TABS[String((await body(request)).tab || "")];
      if (tab) await noteView(env, request, s, "tab_viewed", tab, 30);
      return json({ ok: true });
    }
    if (route === "audit" && m === "GET") {
      // newest first, 200 at a time (before = last id shown), optional search; who each person is (staff, client, partner, associate)
      const u = new URL(request.url), before = Number(u.searchParams.get("before")) || 0, q = cleanText(u.searchParams.get("q"), 80).toLowerCase();
      const where = [], vals = [];
      if (before) { where.push("id < ?"); vals.push(before); }
      for (const [k, op] of [["from", ">="], ["to", "<"]]) { const v = u.searchParams.get(k) || ""; if (/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v)) { where.push("at " + op + " ?"); vals.push(v); } }
      if (u.searchParams.get("staff") === "fiza") { const f = await fizaActors(env); where.push("LOWER(actor) IN (" + f.map(() => "?").join(",") + ")"); vals.push(...f); }
      if (q) { where.push("(LOWER(actor) LIKE ? OR LOWER(action) LIKE ? OR LOWER(COALESCE(detail,'')) LIKE ?)"); vals.push("%" + q + "%", "%" + q + "%", "%" + q + "%"); }
      const r = await env.DB.prepare(`SELECT * FROM audit ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY id DESC LIMIT 200`).bind(...vals).all();
      const who = {};
      const emails = [...new Set(r.results.map(a => String(a.actor || "").toLowerCase()).filter(e => e.includes("@")))];
      for (const e of emails) {
        if (isAdminEmail(env, e)) { who[e] = "Staff"; continue; }
        let k = await env.DB.prepare("SELECT name FROM clients WHERE email = ?").bind(e).first();
        if (k) { who[e] = "Client · " + k.name; continue; }
        try { k = await env.DB.prepare("SELECT p.name FROM partner_users u JOIN partners p ON p.id = u.partner_id WHERE u.email = ?").bind(e).first(); if (k) { who[e] = "Partner · " + k.name; continue; } } catch (er) {}
        try { k = await env.DB.prepare("SELECT name FROM associates WHERE email = ?").bind(e).first(); if (k) { who[e] = "Associate · " + k.name; continue; } } catch (er) {}
      }
      return json({ items: r.results, who, more: r.results.length === 200 });
    }
    return bad("Not found.", 404);
  } catch (e) {
    console.log("admin error", e && e.stack || e);
    return bad("Something went wrong: " + (e && e.message || "error"), 500);
  }
}

async function body(request) { try { return await request.json(); } catch { return {}; } }

// Anyone who has paid us shows as a client: an enquiry marked Paid, Draft shared, Draft approved, Completed or Monthly client
// becomes a client record (no email is sent, no portal invite) if there is none yet for that email.
const PAID_ENQUIRY = ["Paid", "Draft shared", "Draft approved", "Submitted", "Completed", "Monthly client"];
async function clientsFromPaidEnquiries(env, request) {
  let rows = [];
  try {
    rows = (await env.DB.prepare(`SELECT e.id, e.email, e.name, e.phone, e.service FROM enquiries e WHERE e.status IN (${PAID_ENQUIRY.map(() => "?").join(",")})
      AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.email = LOWER(e.email))`).bind(...PAID_ENQUIRY).all()).results;
  } catch (e) { return; }
  for (const e of rows) {
    const email = cleanEmail(e.email);
    if (!email || isAdminEmail(env, email)) continue;
    try { if (await env.DB.prepare("SELECT 1 FROM partner_users WHERE email = ?").bind(email).first()) continue; } catch (er) {}
    try { if (await env.DB.prepare("SELECT 1 FROM associates WHERE email = ?").bind(email).first()) continue; } catch (er) {}
    const raw = cleanText(e.name, 150) || email.split("@")[0], m = /^(.*?)\s*\((.+)\)\s*$/.exec(raw);
    const name = (m ? m[1] : raw).slice(0, 120), company = m ? m[2].slice(0, 150) : null;
    const r = await env.DB.prepare("INSERT INTO clients (email, name, company, phone, active, wanted_service, signup_note, created_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)")
      .bind(email, name, company, cleanText(e.phone, 40) || null, e.service || null, "Paid client from enquiry E-" + String(e.id).padStart(4, "0"), nowIso()).run();
    await audit(env, request, "system", "client_from_paid_enquiry", `#${r.meta.last_row_id} ${email} (enquiry E-${String(e.id).padStart(4, "0")})`);
  }
}
// A payment taken outside the portal (bank transfer before the portal existed, cash, a payment link): a paid invoice
// for the record, and, when the work is done, a completed work line, so the client's history shows it.
async function recordPayment(env, request, s, id) {
  const b = await body(request);
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(id).first();
  if (!c) return bad("Client not found.", 404);
  const service = cleanText(b.service, 120), period = cleanText(b.period, 60), note = cleanText(b.note, 300);
  const pence = parsePence(b.amount);
  if (!service) return bad("Enter the service.");
  if (!pence || pence < 1) return bad("Enter the amount paid.");
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date || "")) ? b.date : nowIso().slice(0, 10);
  const at = day + "T12:00:00.000Z";
  const method = ["Bank transfer", "Card", "Direct Debit", "Cash", "Payment link", "Other"].includes(b.method) ? b.method : "Bank transfer";
  const number = await nextInvoiceNumber(env);
  const desc = service + (period ? " · " + period : "") + (note ? " — " + note : "");
  await env.DB.prepare("INSERT INTO invoices (number, client_id, engagement_id, description, amount_pence, status, paid_at, paid_method, created_at) VALUES (?, ?, NULL, ?, ?, 'paid', ?, ?, ?)")
    .bind(number, id, desc, pence, at, method + " (recorded by staff)", at).run();
  const status = SERVICE_STATUSES.includes(b.status) ? b.status : "Completed";
  if (b.work !== false) {
    const done = ["Completed", "Submitted"].includes(status);
    await env.DB.prepare("INSERT INTO services (client_id, service, period, notes, status, start_date, completed_date, fee, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, service, period || null, note || null, status, day, done ? day : null, gbp(pence), at, at).run();
  }
  await audit(env, request, s.email, "payment_recorded", `client#${id} ${number} ${gbp(pence)} ${service} ${method}`);
  await syncReferrals(env, request);
  return json({ ok: true, number });
}

// Only a payment typed in by staff ("Record a payment") can be deleted; invoices from quotes, Stripe or agreements stay.
async function deleteRecordedPayment(env, request, s, id) {
  const inv = await env.DB.prepare("SELECT * FROM invoices WHERE id = ?").bind(id).first();
  if (!inv) return bad("Not found.", 404);
  if (inv.engagement_id || !/recorded by staff/.test(inv.paid_method || "")) return bad("Only a payment you recorded by hand can be deleted. Cancel this invoice instead.");
  if (await matchedPence(env, id)) return bad("This payment is matched in Finance. Reverse the match there first.");
  // the work line saved with it (same client, same moment, same fee)
  const amt = gbp(inv.amount_pence);
  if (!(await keepInvoice(env, inv, "recorded payment removed", s.email))) return bad("The payment was not removed, because its history could not be saved. Please try again.", 500);
  await env.DB.prepare("DELETE FROM invoices WHERE id = ?").bind(id).run();
  let lines = 0;
  if (new URL(request.url).searchParams.get("work") === "1") {
    const r = await env.DB.prepare("DELETE FROM services WHERE client_id = ? AND created_at = ? AND fee = ?").bind(inv.client_id, inv.created_at, amt).run();
    lines = r.meta.changes || 0;
  }
  await audit(env, request, s.email, "payment_deleted", `client#${inv.client_id} ${inv.number} ${amt}` + (lines ? " + work line" : ""));
  return json({ ok: true, lines });
}

// One address book: everyone we have a name, email or number for (clients, enquiries, partner applicants, partners,
// associates) plus contacts saved by hand.
async function ensureContacts(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT, phone TEXT, company TEXT, note TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)").run();
}
async function listContacts(env, request) {
  await ensureContacts(env);
  const map = new Map(), out = [];
  const put = (src, o) => {
    const email = (o.email || "").trim().toLowerCase(), key = email || ("phone:" + (o.phone || "").replace(/\D/g, "")) || ("id:" + src + o.ref);
    if (!email && !(o.phone || "").replace(/\D/g, "") && src !== "Saved") return;
    let x = map.get(key);
    if (!x) { x = { name: o.name || "", email, phone: o.phone || "", company: o.company || "", types: [], client_id: null, contact_id: null, note: "", last_at: o.at || "" }; map.set(key, x); out.push(x); }
    if (!x.types.includes(src)) x.types.push(src);
    if (!x.name && o.name) x.name = o.name; if (!x.phone && o.phone) x.phone = o.phone; if (!x.company && o.company) x.company = o.company;
    if (o.client_id) x.client_id = o.client_id; if (o.contact_id) { x.contact_id = o.contact_id; x.note = o.note || ""; if (o.name) x.name = o.name; if (o.phone) x.phone = o.phone; }
    if (o.at && String(o.at) > String(x.last_at)) x.last_at = o.at;
    if (o.status && !x.status) x.status = o.status;
  };
  const safe = async (sql) => { try { return (await env.DB.prepare(sql).all()).results; } catch (e) { return []; } };
  for (const r of await safe("SELECT id, name, email, phone, company, note, created_at FROM contacts")) put("Saved", { ref: r.id, contact_id: r.id, name: r.name, email: r.email, phone: r.phone, company: r.company, note: r.note, at: r.created_at });
  for (const r of await safe("SELECT id, name, email, phone, company, created_at FROM clients")) put("Client", { client_id: r.id, name: r.name, email: r.email, phone: r.phone, company: r.company, at: r.created_at });
  for (const r of await safe("SELECT name, email, phone, service, status, created_at FROM enquiries")) put("Enquiry", { name: r.name, email: r.email, phone: r.phone, status: r.status, at: r.created_at });
  for (const r of await safe("SELECT applicant_name AS name, applicant_email AS email, applicant_phone AS phone, created_at FROM partner_cases")) put("Partner applicant", { ...r, at: r.created_at });
  for (const r of await safe("SELECT name, email, phone, created_at FROM partners")) put("Partner", { ...r, at: r.created_at });
  for (const r of await safe("SELECT name, email, phone, created_at FROM associates")) put("Associate", { ...r, at: r.created_at });
  const saved = await safe("SELECT id, note FROM contacts");
  for (const x of out) if (x.contact_id) { const n = saved.find(r => r.id === x.contact_id); if (n) x.note = n.note || ""; }
  out.sort((a, b) => String(a.name || a.email).localeCompare(String(b.name || b.email), "en", { sensitivity: "base" }));
  return json({ items: out });
}
async function saveContact(env, request, s, id) {
  await ensureContacts(env);
  const b = await body(request);
  const name = cleanText(b.name, 120), email = b.email ? cleanEmail(b.email) : "", phone = cleanText(b.phone, 40);
  if (!name) return bad("Enter the name.");
  if (b.email && !email) return bad("That email does not look right.");
  if (!email && !phone) return bad("Enter an email or a phone number.");
  const now = nowIso();
  if (id) {
    const r = await env.DB.prepare("UPDATE contacts SET name = ?, email = ?, phone = ?, company = ?, note = ?, updated_at = ? WHERE id = ?").bind(name, email || null, phone || null, cleanText(b.company, 150) || null, cleanText(b.note, 500) || null, now, id).run();
    if (!r.meta.changes) return bad("Contact not found.", 404);
  } else {
    const r = await env.DB.prepare("INSERT INTO contacts (name, email, phone, company, note, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(name, email || null, phone || null, cleanText(b.company, 150) || null, cleanText(b.note, 500) || null, s.email, now, now).run();
    id = r.meta.last_row_id;
  }
  await audit(env, request, s.email, "contact_saved", `contact#${id} ${name}`);
  return json({ ok: true, id });
}
async function deleteContact(env, request, s, id) {
  await ensureContacts(env);
  await env.DB.prepare("DELETE FROM contacts WHERE id = ?").bind(id).run();
  await audit(env, request, s.email, "contact_deleted", `contact#${id}`);
  return json({ ok: true });
}

async function listClients(env, request) {
  await ensurePartnerSchema(env); await ensureChat(env);
  await clientsFromPaidEnquiries(env, request);
  await ensureClientNumbers(env);
  const q = cleanText(new URL(request.url).searchParams.get("q"), 100).toLowerCase();
  const like = "%" + q.replace(/[%_]/g, "") + "%";
  const r = await env.DB.prepare(`SELECT c.*,
      (SELECT COUNT(*) FROM services WHERE client_id = c.id) AS n_services,
      (SELECT COUNT(*) FROM documents WHERE client_id = c.id) AS n_docs,
      (SELECT COUNT(*) FROM orders WHERE client_id = c.id AND status IN ('New','Accepted','In progress')) AS n_open,
      (SELECT COUNT(*) FROM client_messages cm WHERE cm.client_id = c.id AND cm.side = 'client' AND cm.read_at IS NULL) AS n_chat,
      (SELECT COALESCE(SUM(amount_pence),0) FROM invoices i WHERE i.client_id = c.id AND i.status = 'paid') AS paid_pence,
      (SELECT service FROM services sv WHERE sv.client_id = c.id ORDER BY sv.id DESC LIMIT 1) AS last_service,
      (SELECT p.name FROM partner_cases pc JOIN partners p ON p.id = pc.partner_id WHERE pc.applicant_email = c.email ORDER BY pc.id DESC LIMIT 1) AS partner_name
    FROM clients c WHERE (? = '%%' OR lower(c.name) LIKE ? OR lower(c.email) LIKE ? OR lower(COALESCE(c.company,'')) LIKE ? OR CAST(c.client_no AS TEXT) = ?)
    ORDER BY c.client_no DESC, c.id DESC LIMIT 500`).bind(like, like, like, like, q.replace(/^#|^no\.?\s*/i, "")).all();
  // the client something happened with last comes first
  try {
    const last = await lastByClient(env);
    for (const c of r.results) c.last_activity = last.get(c.id) || { at: c.created_at, text: "Client added", by: "", side: "staff" };
    r.results.sort((a, b) => String(b.last_activity.at).localeCompare(String(a.last_activity.at)));
  } catch (e) { console.log("client activity failed", e && e.message); }
  return json({ items: r.results });
}

async function createClient(env, request, s) {
  const b = await body(request);
  const email = cleanEmail(b.email);
  const name = cleanText(b.name, 120);
  if (!email) return bad("Enter a valid email.");
  if (!name) return bad("Enter the client's name.");
  const exists = await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(email).first();
  if (exists) return bad("A client with this email already exists.");
  const r = await env.DB.prepare("INSERT INTO clients (email, name, company, phone, active, created_at) VALUES (?, ?, ?, ?, 1, ?)")
    .bind(email, name, cleanText(b.company, 150) || null, cleanText(b.phone, 40) || null, nowIso()).run();
  await audit(env, request, s.email, "client_created", `#${r.meta.last_row_id} ${email}`);
  if (b.invite) {
    await sendEmail(env, email, "Your NextGen client portal is ready",
      `Dear ${name},\n\nYour NextGen Chartered Accountant client portal is ready. You can see the work we have done for you, download your documents, upload records and order new services.\n\nLog in here: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal\nThe first time, enter this email address (${email}) and we will email you a one-time login code. You will then choose a password. After that you just log in with your email and password.\n\nKind regards,\nNextGen Chartered Accountant`);
  }
  return json({ ok: true, id: r.meta.last_row_id });
}

async function getClient(env, id, request) {
  await ensureClientNumbers(env);
  await ensureDocExtras(env);
  try { await backfillKyc(env, request, id); } catch (e) { console.log("kyc backfill failed", e && e.message); }
  await ensureDueSchema(env);
  // Agreements issued before every agreement got its own work line: add the missing line once (any status counts as having one).
  try {
    const miss = await env.DB.prepare("SELECT e.service, e.period, e.fee_pence, e.created_at FROM engagements e WHERE e.client_id = ? AND NOT EXISTS (SELECT 1 FROM services s WHERE s.client_id = e.client_id AND s.service = e.service) GROUP BY e.service").bind(id).all();
    for (const e of miss.results) for (const part of splitYears(e.period, e.fee_pence))
      await env.DB.prepare("INSERT INTO services (client_id, service, period, notes, status, start_date, fee, created_at, updated_at) VALUES (?, ?, ?, NULL, 'Not started', ?, ?, ?, ?)").bind(id, e.service, part.period, e.created_at.slice(0, 10), part.pence ? gbp(part.pence) : null, e.created_at, e.created_at).run();
    // a line made from a several-year agreement before lines were split by year: split it now; and fill in a missing fee from its agreement
    const lines = await env.DB.prepare("SELECT s.id, s.period, s.fee, e.fee_pence, e.period AS e_period FROM services s JOIN engagements e ON e.client_id = s.client_id AND e.service = s.service AND COALESCE(e.period,'') = COALESCE(s.period,'') WHERE s.client_id = ?").bind(id).all();
    for (const l of lines.results) {
      const parts = splitYears(l.e_period, l.fee_pence);
      if (parts.length > 1) {
        await env.DB.prepare("UPDATE services SET period = ?, fee = COALESCE(NULLIF(fee,''), ?) WHERE id = ?").bind(parts[0].period, gbp(parts[0].pence), l.id).run();
        const base = await env.DB.prepare("SELECT * FROM services WHERE id = ?").bind(l.id).first();
        for (const p of parts.slice(1)) await env.DB.prepare("INSERT INTO services (client_id, service, period, notes, status, start_date, fee, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, base.service, p.period, base.notes, base.status, base.start_date, gbp(p.pence), base.created_at, nowIso()).run();
      } else if (!l.fee && l.fee_pence) await env.DB.prepare("UPDATE services SET fee = ? WHERE id = ?").bind(gbp(l.fee_pence), l.id).run();
    }
  } catch (e) { console.log("work backfill", e && e.message); }
  const [c, sv, d, o, en, inv, cl] = await env.DB.batch([
    env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(id),
    env.DB.prepare("SELECT * FROM services WHERE client_id = ? ORDER BY COALESCE(completed_date, start_date, created_at) DESC, id DESC").bind(id),
    env.DB.prepare("SELECT id, service_id, title, category, filename, size, uploaded_by, created_at, ref, needs_approval, approved_at, approved_name, valid_until, note, client_reply, replied_at, change_requested , approval_reminders, approval_reminded_at FROM documents WHERE client_id = ? ORDER BY id DESC").bind(id),
    env.DB.prepare("SELECT * FROM orders WHERE client_id = ? ORDER BY id DESC").bind(id),
    env.DB.prepare("SELECT * FROM engagements WHERE client_id = ? ORDER BY id DESC").bind(id),
    env.DB.prepare("SELECT * FROM invoices WHERE client_id = ? ORDER BY id DESC").bind(id),
    env.DB.prepare("SELECT * FROM checklist WHERE client_id = ? ORDER BY id").bind(id),
  ]);
  if (!c.results[0]) return bad("Client not found.", 404);
  await ensureKycTable(env);
  const kyc = await env.DB.prepare("SELECT provider, status, summary, details, updated_at FROM kyc_checks WHERE client_id = ? ORDER BY id DESC LIMIT 3").bind(id).all();
  const quote = await acceptedQuoteFor(env, id, c.results[0].email);
  const rem = await env.DB.prepare("SELECT r.service_id, r.days, r.days_left, r.sent_at FROM reminders r JOIN services s ON s.id = r.service_id WHERE s.client_id = ? AND r.sent_to IS NOT NULL ORDER BY r.id").bind(id).all();
  for (const x of sv.results) { x.days_left = x.due_date ? daysLeft(x.due_date) : null; x.reminders = rem.results.filter(r => r.service_id === x.id); }
  // clients sent to us by a partner firm: which partner, and which of the partner's cases
  let partnerCases = [];
  try {
    await ensurePartnerSchema(env);
    const pcs = (await env.DB.prepare("SELECT pc.*, p.name AS partner_name FROM partner_cases pc JOIN partners p ON p.id = pc.partner_id WHERE pc.applicant_email = ? ORDER BY pc.id DESC").bind(c.results[0].email).all()).results;
    for (const x of pcs) {
      // everything said on the order: the partner's note when ordering, messages, status changes, files
      const ev = (await env.DB.prepare("SELECT at, status, note, by FROM partner_events WHERE case_id = ? ORDER BY id").bind(x.id).all()).results;
      const docs = (await env.DB.prepare("SELECT id, title, size, uploaded_at, uploaded_by FROM partner_case_docs WHERE case_id = ? ORDER BY id").bind(x.id).all()).results;
      partnerCases.push({ id: x.id, ref: caseRef(x.id), service: (PARTNER_SERVICES[x.service] || {}).label || x.service, status: x.status, status_note: x.status_note, result: x.result,
        note: x.note, fee_pence: x.fee_pence, gov_pence: x.gov_pence, charged: !!x.charged, started: !!x.started_at, created_at: x.created_at, created_by: x.created_by, updated_at: x.updated_at,
        partner_id: x.partner_id, partner_name: x.partner_name, events: ev, docs: docs.map(d => ({ id: d.id, title: d.title, size: d.size, at: d.uploaded_at, from_partner: d.uploaded_by === "partner" })) });
    }
  } catch (e) {}
  // ---- one timeline of everything that happened with this client (newest first)
  const activity = [];
  const add = (at, kind, who, text, detail) => { if (at) activity.push({ at, kind, who, text, detail: detail ? String(detail).slice(0, 1200) : null }); };
  const cl0 = c.results[0];
  add(cl0.created_at, "work", "System", "Client record created", cl0.signup_note);
  try {
    const qs = await env.DB.prepare("SELECT number, kind, service, fee_pence, created_at, viewed_at, accepted_at, no_kyc FROM quotes WHERE client_id = ? OR email = ? ORDER BY id").bind(id, cl0.email).all();
    for (const q of qs.results) {
      const what = q.kind === "invite" ? "Portal invite " + q.number : "Quote " + q.number + " (" + q.service + ", " + gbp(q.fee_pence) + ")";
      add(q.created_at, "money", "NextGen", what + " sent");
      add(q.viewed_at, "money", "Client", "Opened " + (q.kind === "invite" ? "the invite" : "quote " + q.number));
      add(q.accepted_at, "money", "Client", q.kind === "invite" ? "Started the portal set-up" : "Accepted quote " + q.number, q.no_kyc ? "ID check skipped for this quote" : null);
    }
  } catch (e) {}
  for (const k of kyc.results) add(k.updated_at, "work", "System", "ID check: " + k.status, k.summary);
  for (const e of en.results) {
    add(e.created_at, "money", "NextGen", "Engagement letter sent: " + e.service + " (" + gbp(e.fee_pence) + ")");
    add(e.signed_at, "money", "Client", "Signed the engagement letter for " + e.service, e.signed_name ? "Signed as " + e.signed_name : null);
  }
  for (const i of inv.results) {
    add(i.created_at, "money", "NextGen", "Invoice " + i.number + " issued (" + gbp(i.amount_pence) + ")", i.description);
    if (i.status !== "paid") add(i.client_says_paid_at, "money", "Client", "Says invoice " + i.number + " is paid – check the bank");
    add(i.paid_at, "money", "System", "Invoice " + i.number + " paid", i.paid_method);
  }
  for (const x of sv.results) {
    add(x.created_at, "work", "NextGen", "Work added: " + x.service + (x.period ? " · " + x.period : ""));
    if (x.updated_at && x.updated_at !== x.created_at) add(x.updated_at, "work", "NextGen", x.service + ": status is " + x.status, x.notes);
  }
  const DOCKIND = { draft: "Draft for review", final: "Final documents", submitted: "Submission receipt", certificate: "Certificate or letter" };
  for (const x of d.results) {
    if ((x.category || "").startsWith("kyc")) continue;
    if (x.uploaded_by === "client") add(x.created_at, "doc", "Client", (x.category === "payment_proof" ? "Sent proof of payment: " : "Uploaded: ") + x.title);
    else add(x.created_at, "doc", "NextGen", "Sent " + (DOCKIND[x.category] || "document").toLowerCase() + ": " + x.title, x.note ? "Our questions / note: " + x.note : null);
    if (x.client_reply) add(x.replied_at || x.created_at, "message", "Client", (x.change_requested ? "Asked for changes on \"" : "Commented on \"") + x.title + "\"", x.client_reply);
    add(x.approved_at, "doc", "Client", "Approved: " + x.title, x.approved_name ? "Approved by " + x.approved_name : null);
  }
  for (const od of o.results) {
    add(od.created_at, "work", "Client", "Ordered: " + od.service + " (" + od.status + ")", od.details);
    if (od.firm_note && od.updated_at !== od.created_at) add(od.updated_at, "message", "NextGen", "Reply on order: " + od.service, od.firm_note);
  }
  try {
    const ms = await env.DB.prepare("SELECT mailbox, at, side, sender, subject, body FROM enquiry_messages WHERE email = ? ORDER BY at DESC LIMIT 300").bind(cl0.email).all();
    for (const m of ms.results) add(m.at, "message", m.side === "Client" ? "Client" : "NextGen", (m.mailbox === "WhatsApp" ? "WhatsApp" : "Email" + (m.side === "Client" ? " to " : " from ") + m.mailbox) + (m.subject ? ": " + m.subject : ""), m.body);
  } catch (e) {}
  try {
    await ensureChat(env);
    const cm = await env.DB.prepare("SELECT side, author, body, at FROM client_messages WHERE client_id = ? ORDER BY id DESC LIMIT 300").bind(id).all();
    for (const m of cm.results) add(m.at, "message", m.side === "client" ? "Client" : "NextGen", m.side === "client" ? "Portal chat message" : "Portal chat reply (" + m.author + ")", m.body);
  } catch (e) {}
  for (const pc of partnerCases) {
    add(pc.created_at, "work", "Partner", `${pc.partner_name} ordered ${pc.ref}: ${pc.service}`, pc.note);
    for (const e of pc.events) if (e.note) add(e.at, e.note.startsWith("Partner:") ? "message" : "work", e.note.startsWith("Partner:") ? "Partner" : e.by === "system" ? "System" : "NextGen", `${pc.ref}: ${e.status}`, e.note);
  }
  let chatNew = 0;
  try { chatNew = (await env.DB.prepare("SELECT COUNT(*) AS n FROM client_messages WHERE client_id = ? AND side = 'client' AND read_at IS NULL").bind(id).first()).n || 0; } catch (e) {}
  try { await ensureFeedback(env); for (const f of (await env.DB.prepare("SELECT f.stars, f.comment, f.created_at, s.service FROM feedback f JOIN services s ON s.id = f.service_id WHERE f.client_id = ?").bind(id).all()).results) add(f.created_at, "work", "Client", "Rated " + f.service + ": " + "★".repeat(f.stars) + "☆".repeat(5 - f.stars), f.comment); } catch (e) {}
  activity.sort((a, b) => String(b.at).localeCompare(String(a.at)));
  const refC = c.results[0];
  if (refC) { try { await ensureReferralSchema(env); const rr = await env.DB.prepare("SELECT c.referred_by, r.name FROM clients c LEFT JOIN clients r ON r.id = c.referred_by WHERE c.id = ?").bind(id).first(); if (rr && rr.referred_by) { refC.referred_by = rr.referred_by; refC.referrer_name = rr.name; } } catch (e) {} }
  let plans = [], company = null; await ensureChaseSchema(env);
  try { plans = (await plansFor(env, id)).map(p => Object.assign(p, { label: SUB_LABEL[p.status] || p.status })); } catch (e) { console.log("plans", e && e.message); }
  try { company = await companyFor(env, id); } catch (e) { console.log("ch", e && e.message); }
  return json({ plans, company, chTrack: Object.fromEntries(Object.entries(TRACK).map(([k, v]) => [k, v.service])), chOn: !!env.CH_API_KEY, stripeOn: !!env.STRIPE_SECRET_KEY, ddOn: !!env.STRIPE_SECRET_KEY && env.STRIPE_BACS === "1", chatUnread: chatNew, activity, partnerCases, caseStatuses: CASE_STATUSES, quote, kyc: kyc.results, client: c.results[0], services: sv.results, documents: d.results, orders: o.results, engagements: en.results, invoices: inv.results, checklist: cl.results });
}

async function updateClient(env, request, s, id) {
  const b = await body(request);
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(id).first();
  if (!c) return bad("Client not found.", 404);
  const email = b.email !== undefined ? cleanEmail(b.email) : c.email;
  if (!email) return bad("Enter a valid email.");
  if (email !== c.email) {
    const dupe = await env.DB.prepare("SELECT id FROM clients WHERE email = ? AND id != ?").bind(email, id).first();
    if (dupe) return bad("Another client already uses this email.");
  }
  const name = b.name !== undefined ? cleanText(b.name, 120) : c.name;
  if (!name) return bad("Enter the client's name.");
  const active = b.active !== undefined ? (b.active ? 1 : 0) : c.active;
  await env.DB.prepare("UPDATE clients SET email = ?, name = ?, company = ?, phone = ?, active = ? WHERE id = ?")
    .bind(email, name, b.company !== undefined ? cleanText(b.company, 150) || null : c.company,
      b.phone !== undefined ? cleanText(b.phone, 40) || null : c.phone, active, id).run();
  // Changing the email or switching the account off logs the client out everywhere.
  if (email !== c.email || !active) await env.DB.prepare("DELETE FROM sessions WHERE client_id = ?").bind(id).run();
  await audit(env, request, s.email, "client_updated", `#${id} ${email} active=${active}`);
  return json({ ok: true });
}

async function saveService(env, request, s, clientId, serviceId) {
  const b = await body(request);
  let existing = null;
  if (serviceId) {
    existing = await env.DB.prepare("SELECT * FROM services WHERE id = ?").bind(serviceId).first();
    if (!existing) return bad("Service not found.", 404);
    clientId = existing.client_id;
  } else {
    const c = await env.DB.prepare("SELECT id FROM clients WHERE id = ?").bind(clientId).first();
    if (!c) return bad("Client not found.", 404);
  }
  const service = cleanText(b.service, 120);
  const status = cleanText(b.status, 40);
  if (!service) return bad("Choose a service.");
  if (!SERVICE_STATUSES.includes(status)) return bad("Choose a status.");
  await ensureDueSchema(env);
  const due = cleanDate(b.due_date) || null;
  const vals = [service, cleanText(b.period, 80) || null, cleanText(b.notes, 2000) || null, status,
    cleanDate(b.start_date), cleanDate(b.completed_date), cleanText(b.fee, 40) || null, due, due ? (cleanText(b.due_label, 80) || null) : null, nowIso()];
  let id = serviceId;
  if (serviceId) {
    await env.DB.prepare("UPDATE services SET service=?, period=?, notes=?, status=?, start_date=?, completed_date=?, fee=?, due_date=?, due_label=?, updated_at=? WHERE id=?").bind(...vals, serviceId).run();
    // a new due date starts a fresh round of reminders
    if ((existing.due_date || null) !== due) await env.DB.prepare("DELETE FROM reminders WHERE service_id = ?").bind(serviceId).run();
  } else {
    const r = await env.DB.prepare("INSERT INTO services (service, period, notes, status, start_date, completed_date, fee, due_date, due_label, updated_at, client_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").bind(...vals, clientId, nowIso()).run();
    // new work: its checklist comes with it (only items the client does not already have)
    if (!["Completed", "Submitted"].includes(status)) { try { const cl = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(clientId).first(); await addChecklist(env, clientId, smartChecklist(service, cl || {})); } catch (e) { console.log("auto checklist", e && e.message); } }
    id = r.meta.last_row_id;
  }
  await audit(env, request, s.email, serviceId ? "service_updated" : "service_added", `#${id} client#${clientId} ${service} ${status}`);
  return json({ ok: true, id, left: status === "Completed" && (!existing || existing.status !== "Completed") ? await unticked(env, id) : null });
}

async function deleteService(env, request, s, id) {
  const sv = await env.DB.prepare("SELECT * FROM services WHERE id = ?").bind(id).first();
  if (!sv) return bad("Not found.", 404);
  await env.DB.batch([
    env.DB.prepare("UPDATE documents SET service_id = NULL WHERE service_id = ?").bind(id),
    env.DB.prepare("DELETE FROM services WHERE id = ?").bind(id),
  ]);
  await audit(env, request, s.email, "service_deleted", `#${id} client#${sv.client_id} ${sv.service}`);
  return json({ ok: true });
}

// Staff add the client's ID themselves (e.g. it came by email). Photo ID is enough; proof of address is optional.
// With an accepted quote the client goes straight on to the agreement and invoice.
async function staffKyc(env, request, s, clientId) {
  files(env);
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(clientId).first();
  if (!c) return bad("Client not found.", 404);
  const form = await request.formData();
  const saved = [];
  for (const [field, cat, title] of [["id_file", "kyc_id", "Photo ID"], ["address_file", "kyc_address", "Proof of address"]]) {
    const f = form.get(field);
    if (!f || typeof f === "string" || !f.size) continue;
    const chk = await checkIdFile(f);
    if (chk.error) return bad(title + ": " + chk.error);
    await storeUpload(env, request, { clientId, file: f, chk, title: title + " (received by email)", category: cat, by: "staff" });
    saved.push(title);
  }
  const hasId = await env.DB.prepare("SELECT id FROM documents WHERE client_id = ? AND category = 'kyc_id' LIMIT 1").bind(clientId).first();
  if (!hasId) return bad("Add the photo ID (passport or driving licence).");
  await audit(env, request, s.email, "kyc_added_by_staff", `client#${clientId} ${saved.join(", ")}`);
  await approveId(env, clientId, s.email);
  if (c.stage !== "kyc" && c.stage !== "review") return json({ ok: true, saved, moved: false });
  await env.DB.prepare("UPDATE clients SET stage = 'review', id_skipped = 0 WHERE id = ?").bind(clientId).run();
  const q = await acceptedQuoteFor(env, c.id, c.email);
  if (form.get("send") === "1" && q) {
    await quoteEvent(env, q.id, "id_added_by_staff", s.email);
    const fresh = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(clientId).first();
    const r = await invoiceFromQuote(env, request, fresh, q, s.email, true);
    return json({ ok: true, saved, moved: true, sent: true, invoice: r && r.invoice });
  }
  return json({ ok: true, saved, moved: true, sent: false, quote: !!q });
}

async function uploadDoc(env, request, s, clientId) {
  files(env);
  await ensureDocExtras(env);
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(clientId).first();
  if (!c) return bad("Client not found.", 404);
  const form = await request.formData();
  // one or more files: each becomes its own document; one email goes for the whole batch
  const list = form.getAll("file").filter(f => f && typeof f === "object" && f.size > 0);
  if (!list.length) return bad("Choose the file.");
  if (list.length > 10) return bad("Send up to 10 files at a time.");
  if (list.reduce((a, f) => a + f.size, 0) > 80 * 1024 * 1024) return bad("These files are too large together (80 MB at most). Send them in two goes.");
  const checks = [];
  // the client must be able to open and read what they approve, so a ZIP is only for files that need no approval
  const forApproval = form.get("type") === "draft" || form.get("type") === "certificate" || (form.get("type") === "final" && form.get("approval") === "1");
  for (const file of list) {
    const chk = checkUpload(file, { allowZip: true });
    if (chk.error) return bad(list.length > 1 ? `${file.name}: ${chk.error}` : chk.error);
    if (chk.ext === "zip" && forApproval) return bad("Drafts, certificates and files the client must approve cannot go in a ZIP. Choose the files themselves (up to 10 at once).");
    if (chk.ext === "zip" && !(await sniffOk(file, "zip"))) return bad(`${file.name}: a ZIP can only hold documents (PDF, photos, Excel, Word, CSV, TXT).`);
    if (chk.ext !== "zip" && !(await sniffOk(file, chk.ext))) return bad(`${list.length > 1 ? file.name + ": " : ""}This file does not look like a real ${chk.ext.toUpperCase()} file.`);
    checks.push(chk);
  }
  const type = FIRM_DOC_TYPES[form.get("type")] ? form.get("type") : "general";
  if (["draft", "final", "certificate"].includes(type) && await idNeedsApproval(env, clientId)) return bad(HOLD_MSG, 409);
  const title = cleanText(form.get("title"), 120);
  if (title.length < 3) return bad("Give the document a title, e.g. 'Accounts year ended 31 March 2026'.");
  let serviceId = Number(form.get("service_id")) || null;
  if (serviceId) {
    const own = await env.DB.prepare("SELECT id FROM services WHERE id = ? AND client_id = ?").bind(serviceId, clientId).first();
    if (!own) serviceId = null;
  }
  const needsApproval = type === "draft" || (type === "final" && form.get("approval") === "1") ? 1 : 0;
  const validUntil = type === "certificate" ? (cleanDate(form.get("valid_until")) || null) : null;
  const note = cleanText(form.get("note"), 3000) || null;
  const made = [];
  for (let k = 0; k < list.length; k++) {
    const file = list[k], chk = checks[k];
    const t = list.length === 1 ? title : cleanText(`${title} – ${String(file.name || "file " + (k + 1)).replace(/\.[a-z0-9]+$/i, "")}`, 120);
    const ref = type === "certificate" ? await nextCertRef(env) : null;
    const docId = await storeUpload(env, request, { clientId, file, chk, title: t, category: type, serviceId, by: "firm" });
    // the note / questions are kept on the first file only, so the client answers them once
    await env.DB.prepare("UPDATE documents SET ref = ?, needs_approval = ?, valid_until = ?, note = ? WHERE id = ?").bind(ref, needsApproval, validUntil, k === 0 ? note : null, docId).run();
    await audit(env, request, s.email, type === "certificate" ? "certificate_issued" : "firm_upload", `#${docId} client#${clientId} ${FIRM_DOC_TYPES[type]}: ${t}${ref ? " " + ref : ""}${needsApproval ? " (approval asked)" : ""}`);
    made.push({ id: docId, ref, title: t });
  }
  // a new draft replaces earlier drafts that were waiting for the client: only the newest batch asks for approval
  if (type === "draft") await env.DB.prepare(`UPDATE documents SET needs_approval = 0, change_requested = 0 WHERE client_id = ? AND category = 'draft' AND approved_at IS NULL AND id NOT IN (${made.map(() => "?").join(",")})`).bind(clientId, ...made.map(m => m.id)).run();
  if (form.get("notify") === "1" && c.active) {
    const site = env.SITE_URL || "https://nextgenca.co.uk";
    const many = made.length > 1, ref = made[0].ref;
    const names = many ? "\n" + made.map(m => "- " + m.title + (m.ref ? " (" + m.ref + ")" : "")).join("\n") + "\n" : "";
    const subject = type === "draft" ? `Your draft is ready to check: ${title}` : needsApproval ? `Please review and approve: ${title}` : type === "certificate" ? (many ? `Your certificates are ready: ${title}` : `Your certificate is ready (${ref})`) : type === "submitted" ? `Filed: ${title}` : many ? `${made.length} new documents in your portal: ${title}` : `A new document in your portal: ${title}`;
    const lead = type === "draft" ? `Your draft "${title}" is ready${many ? " (" + made.length + " files)" : ""}. Please log in to your portal, read it${note ? ", answer our questions below" : ""} and press Approve, or tell us what needs changing. We will not file anything until you approve it.`
      : needsApproval ? `We have prepared "${title}"${many ? " (" + made.length + " files)" : ""}. Please log in, check ${many ? "each file" : "it"} carefully and press Approve. We will not file anything until you approve it.`
      : type === "certificate" ? (many ? `Your certificates for "${title}" have been issued. You can download them from your portal.` : `Your certificate "${title}" has been issued (reference ${ref}). You can download it from your portal.`)
      : type === "submitted" ? `We have filed "${title}". The submission ${many ? "documents are" : "receipt is"} in your portal for your records.`
      : many ? `${made.length} new documents for "${title}" have been added to your portal.` : `A new document "${title}" has been added to your portal.`;
    await sendEmail(env, c.email, subject, `Dear ${c.name},\n\n${lead}${names}${note ? (type === "draft" ? "\n\nOur questions for you:\n" : "\n\nNote from us: ") + note : ""}\n\n${site}/portal\n\nFor your security we never attach your documents to emails.\n\nKind regards,\nNextGen Chartered Accountant`);
  }
  return json({ ok: true, id: made[0].id, ref: made[0].ref, ids: made.map(m => m.id), refs: made.map(m => m.ref).filter(Boolean) });
}

async function deleteDoc(env, request, s, id) {
  const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(id).first();
  if (!d) return bad("Not found.", 404);
  await files(env).del(d.r2_key);
  await env.DB.prepare("DELETE FROM documents WHERE id = ?").bind(id).run();
  await audit(env, request, s.email, "document_deleted", `#${id} client#${d.client_id} ${d.filename}`);
  return json({ ok: true });
}

async function downloadDoc(env, request, s, id) {
  const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ?").bind(id).first();
  if (!d) return bad("Not found.", 404);
  const obj = await files(env).get(d.r2_key);
  if (!obj) return bad("File missing.", 404);
  await audit(env, request, s.email, "firm_download", `#${id} client#${d.client_id} ${d.filename}`);
  return downloadResponse(obj, d.filename, d.content_type);
}

// ---- Orders: every piece of work placed with us, from quotes/agreements, portal requests and partner firms, with amounts.
// Each order can be marked In progress, Monthly (ongoing client) or Closed; until then it follows its work status.
const ORDER_STATES = ["In progress", "Monthly", "Closed"];
async function ensureOrderTrack(env) {
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS order_track (src TEXT NOT NULL, src_id INTEGER NOT NULL, state TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by TEXT, PRIMARY KEY (src, src_id))").run();
}
async function allOrders(env) {
  await ensureOrderTrack(env); await ensurePartnerSchema(env);
  const track = new Map((await env.DB.prepare("SELECT * FROM order_track").all()).results.map(t => [t.src + ":" + t.src_id, t.state]));
  const out = [];
  const eng = (await env.DB.prepare(`SELECT e.id, e.client_id, e.service, e.period, e.fee_pence, e.status AS letter, e.created_at, c.name, c.company, c.email,
      i.number AS invoice, i.amount_pence, i.status AS inv_status, i.paid_at,
      (SELECT GROUP_CONCAT(s.status, '|') FROM services s WHERE s.client_id = e.client_id AND s.service = e.service) AS work
    FROM engagements e JOIN clients c ON c.id = e.client_id LEFT JOIN invoices i ON i.engagement_id = e.id ORDER BY e.id DESC LIMIT 500`).all()).results;
  for (const e of eng) {
    const work = (e.work || "").split("|").filter(Boolean);
    const done = work.length && work.every(w => w === "Completed");
    out.push({ src: "eng", id: e.id, ref: e.invoice || "Agreement #" + e.id, source: "Quote / agreement", client_id: e.client_id, client: e.name, company: e.company, email: e.email,
      service: e.service, period: e.period, amount: e.amount_pence ?? e.fee_pence, paid: e.inv_status === "paid", pay: e.inv_status === "paid" ? "Paid" : e.inv_status === "cancelled" ? "Cancelled" : e.invoice ? "Unpaid" : "No invoice",
      paid_at: e.paid_at, placed: e.created_at, work: [...new Set(work)].join(", ") || (e.letter === "signed" ? "Letter signed" : "Letter to sign"),
      state: track.get("eng:" + e.id) || (done || e.inv_status === "cancelled" ? "Closed" : e.inv_status === "unpaid" ? "Awaiting payment" : "In progress") });
  }
  const po = (await env.DB.prepare("SELECT o.*, c.name, c.company, c.email FROM orders o JOIN clients c ON c.id = o.client_id ORDER BY o.id DESC LIMIT 300").all()).results;
  for (const o of po) out.push({ src: "order", id: o.id, ref: "Order #" + o.id, source: "Client portal request", client_id: o.client_id, client: o.name, company: o.company, email: o.email,
    service: o.service, period: o.details, amount: null, pay: "Quote needed", placed: o.created_at, work: o.status, order_status: o.status, firm_note: o.firm_note,
    state: track.get("order:" + o.id) || (["Completed", "Cancelled"].includes(o.status) ? "Closed" : "In progress") });
  const pc = (await env.DB.prepare("SELECT pc.*, p.name AS partner FROM partner_cases pc JOIN partners p ON p.id = pc.partner_id ORDER BY pc.id DESC LIMIT 300").all()).results;
  for (const x of pc) {
    const cl = x.applicant_email ? await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(x.applicant_email).first() : null;
    out.push({ src: "partner", id: x.id, ref: caseRef(x.id), source: "Partner: " + x.partner, client_id: cl ? cl.id : null, client: x.applicant_name || x.client_label || "", company: x.client_label && x.applicant_name ? x.client_label : null, email: x.applicant_email,
      service: (PARTNER_SERVICES[x.service] || {}).label || x.service, period: x.period, amount: (x.fee_pence || 0) + (x.gov_pence || 0), paid: !!x.charged && !x.refunded, pay: x.refunded ? "Refunded to partner" : x.charged ? "Charged to partner" : "Not charged yet",
      placed: x.created_at, work: x.status, state: track.get("partner:" + x.id) || (["Completed", "Cancelled"].includes(x.status) ? "Closed" : "In progress") });
  }
  out.sort((a, b) => String(b.placed).localeCompare(String(a.placed)));
  const sum = st => out.filter(o => !st || o.state === st).reduce((t, o) => ({ n: t.n + 1, total: t.total + (o.amount || 0), paid: t.paid + (o.paid ? o.amount || 0 : 0) }), { n: 0, total: 0, paid: 0 });
  return json({ items: out, states: ORDER_STATES, totals: { all: sum(), "Awaiting payment": sum("Awaiting payment"), "In progress": sum("In progress"), Monthly: sum("Monthly"), Closed: sum("Closed") }, orderStatuses: ORDER_STATUSES });
}
async function setOrderState(env, request, s) {
  await ensureOrderTrack(env);
  const b = await body(request);
  if (!["eng", "order", "partner"].includes(b.src) || !Number(b.id)) return bad("Order not found.");
  if (!ORDER_STATES.includes(b.state)) return bad("Choose In progress, Monthly or Closed.");
  await env.DB.prepare("INSERT INTO order_track (src, src_id, state, updated_at, updated_by) VALUES (?, ?, ?, ?, ?) ON CONFLICT(src, src_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at, updated_by = excluded.updated_by")
    .bind(b.src, Number(b.id), b.state, nowIso(), s.email).run();
  await audit(env, request, s.email, "order_state", `${b.src}#${b.id} → ${b.state}`);
  return json({ ok: true });
}
async function listOrders(env, request) {
  const st = new URL(request.url).searchParams.get("status");
  const where = ORDER_STATUSES.includes(st) ? "WHERE o.status = ?" : "";
  const stmt = env.DB.prepare(`SELECT o.*, c.name AS client_name, c.email AS client_email, c.company AS client_company
    FROM orders o JOIN clients c ON c.id = o.client_id ${where} ORDER BY o.id DESC LIMIT 300`);
  const r = await (where ? stmt.bind(st) : stmt).all();
  return json({ items: r.results });
}

async function updateOrder(env, request, s, id) {
  const b = await body(request);
  const o = await env.DB.prepare("SELECT o.*, c.email AS client_email, c.name AS client_name, c.active FROM orders o JOIN clients c ON c.id = o.client_id WHERE o.id = ?").bind(id).first();
  if (!o) return bad("Order not found.", 404);
  const status = cleanText(b.status, 40);
  if (!ORDER_STATUSES.includes(status)) return bad("Choose a status.");
  const note = cleanText(b.firm_note, 1000) || null;
  await env.DB.prepare("UPDATE orders SET status = ?, firm_note = ?, updated_at = ? WHERE id = ?").bind(status, note, nowIso(), id).run();
  await audit(env, request, s.email, "order_updated", `#${id} ${o.status} -> ${status}`);
  if (b.notify && o.active && status !== o.status) {
    await sendEmail(env, o.client_email, `Your NextGen order #${id} is now: ${status}`,
      `Dear ${o.client_name},\n\nYour order #${id} (${o.service}) is now: ${status}.${note ? "\n\nNote from NextGen: " + note : ""}\n\nSee the details in your portal: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
  }
  return json({ ok: true });
}

async function saveSettings(env, request, s) {
  const b = await body(request);
  const keys = { onboarding_v2: 1, letter_condition: 2000, kyc_wait: 1, deadline_rules: 2000, didit_low: 8, bank_name: 80, account_name: 120, sort_code: 12, account_number: 12, pay_link: 300, dd_link: 300, biz_card_fee: 6, letter_template: 20000, referral_percent: 3, bank_transfer_on: 1, chase_on: 1, chase_days: 20, invoice_auto_send: 1, auto_quote: 1, auto_quote_days: 20, auto_checklist: 1, ai_docs: 1, digest_on: 1, google_review_url: 300 };
  const stmts = [];
  for (const [k, max] of Object.entries(keys)) {
    if (b[k] === undefined) continue;
    let v = String(b[k] ?? "").replace(/\r/g, "").slice(0, max);
    if (k !== "letter_template") v = cleanText(v, max);
    if ((k === "pay_link" || k === "dd_link") && v && !/^https:\/\/[^\s<>"']+$/.test(v)) return bad("The payment link must start with https://");
    if (k === "sort_code" && v && !/^\d{2}-?\d{2}-?\d{2}$/.test(v)) return bad("Sort code should look like 12-34-56.");
    if (k === "account_number" && v && !/^\d{8}$/.test(v)) return bad("Account number should be 8 digits.");
    if (k === "biz_card_fee") { v = v.replace(/[%\s]/g, ""); if (v === "") v = "2.5"; if (!/^\d+(\.\d+)?$/.test(v) || Number(v) > 5) return bad("Business card fee should be a percentage from 0 to 5, e.g. 2.5 (0 switches it off)."); }
    if (k === "letter_template" && !v.trim()) v = DEFAULT_LETTER;
    if (["bank_transfer_on", "chase_on", "invoice_auto_send", "auto_quote", "auto_checklist", "ai_docs", "digest_on", "kyc_wait", "onboarding_v2"].includes(k)) v = v === "1" ? "1" : "0";
    if (k === "deadline_rules") { v = cleanRules(b[k]); if (!v) return bad("The deadline rules could not be read."); }
    if (k === "didit_low") { v = String(Math.max(0, Math.min(1000, Number(String(v).replace(/[^0-9.]/g, "")) || 5))); }
    if (k === "auto_quote_days") { const d = v.split(/[^0-9]+/).map(Number).filter(n => n > 0 && n <= 60); if (!d.length) return bad("Quote follow-up days should be numbers like 2, 5, 9."); v = [...new Set(d)].sort((a, b) => a - b).slice(0, 3).join(","); }
    if (k === "google_review_url" && v && !/^https:\/\/[^\s<>"']+$/.test(v)) return bad("The Google review link must start with https://");
    if (k === "chase_days") { const d = v.split(/[^0-9]+/).map(Number).filter(n => n > 0 && n <= 90); if (!d.length) return bad("Chase days should be numbers like 3, 7, 14."); v = [...new Set(d)].sort((a, b) => a - b).join(","); }
    if (k === "referral_percent") { v = v.replace(/[%\s]/g, "") || "20"; if (!/^\d{1,2}$/.test(v) || Number(v) > 50) return bad("Referral cashback should be a whole percentage from 0 to 50, e.g. 20."); }
    stmts.push(env.DB.prepare("INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, v));
  }
  if (stmts.length) await env.DB.batch(stmts);
  await audit(env, request, s.email, "settings_updated", Object.keys(b).join(","));
  return json({ ok: true });
}

// Approve ID (if pending) and send an agreement + invoice. Also used for new work for existing clients.
async function approve(env, request, s, id) {
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(id).first();
  if (!c) return bad("Client not found.", 404);
  if (c.stage === "kyc") return bad("The client has not uploaded ID yet.");
  if (c.stage === "review") { try { await env.DB.prepare("UPDATE clients SET id_skipped = 0 WHERE id = ?").bind(c.id).run(); } catch (e) {} }
  if (c.stage === "review") await approveId(env, c.id, s.email); // approving the client here is the manual ID approval
  const inv = await acceptedQuoteFor(env, c.id, c.email);
  if (inv && inv.kind === "invite") { await activateFromInvite(env, request, c, inv, s.email, true); return json({ ok: true, invite: true }); }
  const b = await body(request);
  const service = cleanText(b.service, 120);
  const pence = parsePence(b.fee);
  if (!service) return bad("Choose the service.");
  if (!pence) return bad("Enter the fee, e.g. 150.");
  const st = await getSettings(env);
  if (!st.account_number && !st.pay_link && !st.dd_link) return bad("Add your bank details or payment link in Settings first.");
  const period = cleanText(b.period, 80) || null;
  const scope = cleanText(b.scope, 3000);
  const items = (Array.isArray(b.checklist) ? b.checklist : []).map(x => cleanText(x, 150)).filter(Boolean).slice(0, 30);
  const q = await acceptedQuoteFor(env, c.id, c.email);
  // letter already signed with the quote: use it, unless staff changed the terms here (then the client signs the new letter in the portal)
  const same = q && q.with_letter && q.letter_signed_at && q.letter_text && service === q.service && pence === q.fee_pence && (period || null) === (q.period || null) && (scope || "") === (q.scope || "");
  const signed = same ? { text: q.letter_text, name: q.letter_name, at: q.letter_signed_at, ip: q.letter_ip, ua: q.letter_ua } : null;
  const r = await sendAgreementAndInvoice(env, request, c, { service, period, scope, pence, checklist: items, actor: s.email, idChecked: c.stage === "review", prepaid: !!(q && q.prepaid), signed });
  if (q) await closeQuote(env, q.id, r.invoice, s.email);
  return json({ ok: true, engagement_id: r.engagement_id, invoice: r.invoice });
}

async function reject(env, request, s, id) {
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(id).first();
  if (!c) return bad("Client not found.", 404);
  const reason = cleanText((await body(request)).reason, 500);
  await env.DB.batch([
    env.DB.prepare("UPDATE clients SET stage = 'rejected', active = 0, reject_reason = ? WHERE id = ?").bind(reason || null, id),
    env.DB.prepare("DELETE FROM sessions WHERE client_id = ?").bind(id),
  ]);
  await audit(env, request, s.email, "client_rejected", `client#${id} ${reason}`);
  await sendEmail(env, c.email, "Your NextGen sign-up",
    `Dear ${c.name},\n\nThank you for your interest in NextGen Chartered Accountant. Unfortunately we are not able to take this work on at the moment.${reason ? "\n\n" + reason : ""}\n\nKind regards,\nNextGen Chartered Accountant`);
  return json({ ok: true });
}

async function updateInvoice(env, request, s, id) {
  const inv = await env.DB.prepare("SELECT i.*, c.email, c.name FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.id = ?").bind(id).first();
  if (!inv) return bad("Invoice not found.", 404);
  const b = await body(request);
  const status = cleanText(b.status, 20);
  if (!["paid", "unpaid", "cancelled"].includes(status)) return bad("Bad status.");
  const method = status === "paid" ? (cleanText(b.method, 40) || "Bank transfer") : null;
  if (inv.status === "paid" || inv.paid_at) await keepInvoice(env, inv, "set to " + status, s.email); // the old payment details stay on record
  await env.DB.prepare("UPDATE invoices SET status = ?, paid_at = ?, paid_method = ? WHERE id = ?").bind(status, status === "paid" ? nowIso() : null, method, id).run();
  if (status !== "unpaid") await (await import("../../_shared/pay-sessions.js")).closeAll(env, id, null); // no card page may stay open for a settled invoice
  await audit(env, request, s.email, "invoice_" + status, `${inv.number} ${gbp(inv.amount_pence)} ${method || ""}`);
  if (status === "paid" && inv.status !== "paid") {
    try { await autoChecklistOnPaid(env, inv); } catch (e) { console.log("auto checklist on payment", e && e.message); }
    const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM checklist WHERE client_id = ? AND done_at IS NULL AND (engagement_id = ? OR invoice_id = ?)").bind(inv.client_id, inv.engagement_id, inv.id).first();
    await sendEmail(env, inv.email, `Payment received: ${inv.number}`,
      `Dear ${inv.name},\n\nThank you, we have received your payment of ${gbp(inv.amount_pence)} for invoice ${inv.number}.${n && n.n ? "\n\nNext step: please upload the documents on your checklist so we can start: " : "\n\nWe will now start the work and keep you updated in your portal: "}${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
    await syncReferrals(env, request);
    if (b.send_invoice) await sendInvoiceEmail(env, request, id, s.email); else await autoSendPaidInvoice(env, request, id);
  }
  return json({ ok: true });
}

// ---------- quotes ----------
async function sendQuoteEmail(env, q, token) {
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  const until = new Date(q.valid_until).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const sign = "Kind regards,\nSheryar Ahmed ACA FCCA\nNextGen Chartered Accountant";
  const idStep = "ID check: a quick photo of your ID and a selfie (UK law requires accountants to check who their clients are)";
  const list = a => a.map((x, i) => `${i + 1}. ${x}`).join("\n");
  if (q.kind === "invite" && q.no_kyc) {
    await sendEmail(env, q.email, "Set up your NextGen client portal",
      `Dear ${q.name},\n\nThank you for choosing NextGen Chartered Accountant. We have set up your secure client portal for ${q.service}${q.period ? " (" + q.period + ")" : ""}.\n${q.scope ? "\n" + q.scope + "\n" : ""}\nTo open it, use this link:\n${site}/portal?quote=${token}\n\nThis link works until ${until}.\n\n${sign}`);
    return;
  }
  if (q.kind === "invite") {
    await sendEmail(env, q.email, "Set up your NextGen client portal",
      `Dear ${q.name},\n\nThank you for choosing NextGen Chartered Accountant. We have set up your secure client portal for ${q.service}${q.period ? " (" + q.period + ")" : ""}.\n${q.scope ? "\n" + q.scope + "\n" : ""}\nTo get started, open this link:\n${site}/portal?quote=${token}\n\nIt takes a few minutes on your phone, in two steps:\n${list([idStep, "Documents: upload your documents securely in the portal"])}\n\nThis link works until ${until}.\n\n${sign}`);
    return;
  }
  const steps = q.with_letter
    ? ["Quote and engagement letter: read both on the same page, then accept and sign in one go", idStep]
    : ["Form: confirm your details and accept the quote", idStep, "Engagement letter: read and sign it online"];
  if (q.no_kyc) steps.splice(1, 1);
  if (!q.prepaid) steps.push("Payment: pay securely by card, Apple Pay or Google Pay" + (bankOn(env, await getSettings(env)) ? ", or by bank transfer with 0 charges" : ""));
  await sendEmail(env, q.email, `Your quote from NextGen Chartered Accountant (${q.number})`,
    `Dear ${q.name},\n\nThank you for speaking with us. Here is your quote:\n\nService: ${q.service}${q.period ? " (" + q.period + ")" : ""}\nFee: ${gbp(q.fee_pence)} (NextGen is not VAT registered, so no VAT is added)${q.prepaid ? "\nPayment: already received, thank you" : ""}\n${q.scope ? "\nWhat is included:\n" + q.scope + "\n" : ""}\nValid until: ${until}\n${q.with_letter ? "\nYour engagement letter comes with this quote: you can read the terms on the same page before you accept, and sign both at once.\n" : ""}\nTo get started, open this link:\n${site}/portal?quote=${token}\n\nIt takes a few minutes on your phone, in ${["", "one", "two", "three", "four"][steps.length]} steps:\n${list(steps)}\n\nAfter that you can upload your documents securely in the portal.\n\n${sign}`);
}

async function listQuotes(env, request) {
  await ensureQuoteTables(env); await expireQuotes(env);
  // one reminder to staff for quotes waiting 7+ days
  const week = new Date(Date.now() - 7 * 864e5).toISOString();
  const stale = await env.DB.prepare("SELECT * FROM quotes WHERE status IN ('sent','viewed') AND created_at < ? AND reminded_at IS NULL").bind(week).all();
  for (const q of stale.results) {
    await env.DB.prepare("UPDATE quotes SET reminded_at = ? WHERE id = ?").bind(nowIso(), q.id).run();
    await quoteEvent(env, q.id, "reminder_to_staff");
    if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Quote not accepted yet: ${q.number}`, `${q.name} <${q.email}> has not accepted quote ${q.number} (${q.service}, ${gbp(q.fee_pence)}) sent on ${q.created_at.slice(0, 10)}. You may want to follow up.`);
  }
  for (const col of ["pay_reminders INTEGER NOT NULL DEFAULT 0", "pay_reminded_at TEXT"]) { try { await env.DB.prepare("ALTER TABLE invoices ADD COLUMN " + col).run(); } catch (e) { /* already there */ } }
  const st = new URL(request.url).searchParams.get("status") || "";
  const groups = { open: "('sent','viewed')", accepted: "('accepted')", closed: "('invoiced')", ended: "('expired','withdrawn','replaced','declined')" };
  const where = groups[st] ? `WHERE status IN ${groups[st]}` : "";
  const r = await env.DB.prepare(`SELECT id, number, email, name, company, service, fee_pence, kind, prepaid, no_kyc, with_letter, letter_signed_at, status, valid_until, created_at, viewed_at, accepted_at, invoice_number, closed_at,
      (SELECT i.status FROM invoices i WHERE i.number = quotes.invoice_number) AS inv_status, (SELECT i.paid_at FROM invoices i WHERE i.number = quotes.invoice_number) AS paid_at,
      (SELECT i.id FROM invoices i WHERE i.number = quotes.invoice_number) AS inv_id, (SELECT i.pay_reminders FROM invoices i WHERE i.number = quotes.invoice_number) AS pay_reminders,
      (SELECT i.pay_reminded_at FROM invoices i WHERE i.number = quotes.invoice_number) AS pay_reminded_at, (SELECT i.client_says_paid_at FROM invoices i WHERE i.number = quotes.invoice_number) AS says_paid,
      (SELECT COUNT(*) FROM quote_events e WHERE e.quote_id = quotes.id AND e.event = 'reminder') AS reminders, (SELECT MAX(at) FROM quote_events e WHERE e.quote_id = quotes.id AND e.event = 'reminder') AS reminded_last
    FROM quotes ${where} ORDER BY id DESC LIMIT 300`).all();
  // Funnel: quotes issued -> accepted -> paid. Portal invites (no fee), cancelled quotes and quotes replaced by a newer one are not counted.
  const since = { month: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString(), d30: new Date(Date.now() - 30 * 864e5).toISOString(), all: "" };
  const funnel = {};
  for (const [k, from] of Object.entries(since)) {
    const f = await env.DB.prepare(`SELECT COUNT(*) AS issued, COALESCE(SUM(q.fee_pence),0) AS issued_p,
        SUM(CASE WHEN q.status IN ('accepted','invoiced') THEN 1 ELSE 0 END) AS accepted, COALESCE(SUM(CASE WHEN q.status IN ('accepted','invoiced') THEN q.fee_pence END),0) AS accepted_p,
        SUM(CASE WHEN i.status = 'paid' THEN 1 ELSE 0 END) AS paid, COALESCE(SUM(CASE WHEN i.status = 'paid' THEN i.amount_pence END),0) AS paid_p,
        SUM(CASE WHEN q.status IN ('sent','viewed') THEN 1 ELSE 0 END) AS waiting
      FROM quotes q LEFT JOIN invoices i ON i.number = q.invoice_number
      WHERE COALESCE(q.kind,'quote') = 'quote' AND q.status NOT IN ('replaced','withdrawn') AND q.created_at >= ?`).bind(from).first();
    funnel[k] = f;
  }
  return json({ items: r.results, funnel });
}

async function createQuote(env, request, s) {
  await ensureQuoteTables(env);
  const b = await body(request);
  const email = cleanEmail(b.email);
  const name = cleanText(b.name, 120);
  const service = cleanText(b.service, 120);
  const invite = b.kind === "invite";
  // optional line items: [{ label, amount }] – the fee is their total, and they are listed in the scope, letter and invoice
  const lines = invite ? [] : (Array.isArray(b.lines) ? b.lines : []).map(l => ({ label: cleanText(l && l.label, 160), pence: parsePence(l && l.amount) })).filter(l => l.label && l.pence > 0).slice(0, 12);
  let pence = invite ? 0 : parsePence(b.fee);
  if (lines.length) {
    const sum = lines.reduce((t, l) => t + l.pence, 0);
    if (pence && pence !== sum) return bad(`The line items add up to ${gbp(sum)}, not ${gbp(pence)}. Please check.`);
    pence = sum;
  }
  if (!name) return bad("Enter the client's name.");
  if (!email) return bad("Enter a valid email.");
  if (!service) return bad("Choose the service.");
  if (!invite && !pence) return bad("Enter the fee, e.g. 150.");
  const prepaid = b.paid === true || b.paid === "on" || b.paid === "1" ? 1 : 0;
  const noKyc = b.no_kyc === true || b.no_kyc === "on" || b.no_kyc === "1" ? 1 : 0;
  const withLetter = !invite && (b.with_letter === true || b.with_letter === "on" || b.with_letter === "1") ? 1 : 0;
  const days = Math.min(90, Math.max(1, Number(b.valid_days) || 30));
  const checklist = (Array.isArray(b.checklist) ? b.checklist : []).map(x => cleanText(x, 150)).filter(Boolean).slice(0, 30);
  // an open quote for the same email AND the same service is replaced by the new one; a quote for a different
  // service (e.g. an annual return plus a separate review) stays open alongside it
  const old = await env.DB.prepare("SELECT id, number FROM quotes WHERE email = ? AND lower(service) = lower(?) AND status IN ('sent','viewed','accepted')").bind(email, service).all();
  const token = randomToken(32);
  const number = await nextQuoteNumber(env, invite ? "NGCA-INVITE" : "NGCA-Q");
  const now = nowIso();
  const c = await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(email).first();
  const r = await env.DB.prepare(`INSERT INTO quotes (number, token_hash, email, name, company, phone, service, period, scope, checklist, fee_pence, status, valid_until, created_by, created_at, client_id, prepaid, kind, due_date, due_label, no_kyc, with_letter) VALUES (?,?,?,?,?,?,?,?,?,?,?, 'sent', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(number, await hmac(env, "q:" + token), email, name, cleanText(b.company, 150) || null, cleanText(b.phone, 40) || null, service,
      cleanText(b.period, 80) || null, (lines.length ? lines.map(l => l.label + " — " + gbp(l.pence)).join("\n") + "\nTotal payable: " + gbp(pence) + " (no VAT)" + (cleanText(b.scope, 3000) ? "\n\n" + cleanText(b.scope, 3000) : "") : cleanText(b.scope, 3000)) || null, JSON.stringify(checklist), pence,
      new Date(Date.now() + days * 864e5).toISOString(), s.email, now, c ? c.id : null, prepaid, invite ? "invite" : "quote", cleanDate(b.due_date) || null, cleanDate(b.due_date) ? (cleanText(b.due_label, 80) || null) : null, noKyc, withLetter).run();
  { const dd = Math.round(Number(b.deliver_days)); if (dd > 0 && dd <= 365) await env.DB.prepare("UPDATE quotes SET deliver_days = ? WHERE id = ?").bind(dd, r.meta.last_row_id).run(); }
  const id = r.meta.last_row_id;
  if (lines.length) await env.DB.prepare("UPDATE quotes SET lines = ? WHERE id = ?").bind(JSON.stringify(lines), id).run();
  for (const o of old.results) {
    await env.DB.prepare("UPDATE quotes SET status = 'replaced', closed_at = ? WHERE id = ?").bind(now, o.id).run();
    await quoteEvent(env, o.id, "replaced", `by ${number}`);
  }
  await quoteEvent(env, id, "created", `${service} ${invite ? "invite (no fee)" : gbp(pence) + (prepaid ? " (already paid)" : "")}${noKyc ? " · no ID check" : ""}${withLetter ? " · with engagement letter" : ""} by ${s.email}`);
  const q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(id).first();
  const link = (env.SITE_URL || "https://nextgenca.co.uk") + "/portal?quote=" + token;
  const noEmail = b.no_email === true || b.no_email === "on" || b.no_email === "1";
  if (noEmail) await quoteEvent(env, id, "not emailed", "link to be shared by staff");
  else { await sendQuoteEmail(env, q, token); await quoteEvent(env, id, "emailed", email); }
  await audit(env, request, s.email, invite ? "invite_created" : "quote_created", `${number} ${email} ${service}${invite ? "" : " " + gbp(pence)}`);
  return json({ ok: true, id, number, fee: gbp(pence), lines: lines.map(l => ({ label: l.label, amount: gbp(l.pence) })), emailed: !noEmail, link, replaced: old.results.map(o => o.number) });
}

async function getQuote(env, id) {
  await ensureQuoteTables(env); await expireQuotes(env);
  const q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(id).first();
  if (!q) return bad("Quote not found.", 404);
  delete q.token_hash;
  const ev = await env.DB.prepare("SELECT at, event, detail FROM quote_events WHERE quote_id = ? ORDER BY id").bind(id).all();
  let invoice = null;
  if (q.invoice_number) invoice = await env.DB.prepare("SELECT number, amount_pence, status, paid_at, paid_method FROM invoices WHERE number = ?").bind(q.invoice_number).first();
  return json({ quote: q, events: ev.results, invoice });
}

// Removes a quote for good. Its number is not reused. An agreement or invoice already made from it stays with the client.
async function deleteQuote(env, request, s, id) {
  await ensureQuoteTables(env);
  const q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(id).first();
  if (!q) return bad("Quote not found.", 404);
  await env.DB.batch([env.DB.prepare("DELETE FROM quote_events WHERE quote_id = ?").bind(id), env.DB.prepare("DELETE FROM quotes WHERE id = ?").bind(id)]);
  await audit(env, request, s.email, "quote_deleted", `${q.number} ${q.name} <${q.email}> ${q.service} ${gbp(q.fee_pence)} (${q.status})${q.invoice_number ? " invoice " + q.invoice_number + " kept" : ""}`);
  return json({ ok: true });
}
async function withdrawQuote(env, request, s, id) {
  const q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(id).first();
  if (!q) return bad("Quote not found.", 404);
  if (!["sent", "viewed", "accepted"].includes(q.status)) return bad("This quote is already closed.");
  await env.DB.prepare("UPDATE quotes SET status = 'withdrawn', closed_at = ? WHERE id = ?").bind(nowIso(), id).run();
  await quoteEvent(env, id, "withdrawn", s.email);
  await audit(env, request, s.email, "quote_withdrawn", q.number);
  return json({ ok: true });
}

// Sends the quote email again with a fresh link (the old link stops working).
// A polite reminder to the client about a quote they have not accepted yet. At most QUOTE_REMINDERS per quote.
// It carries a new link; the link sent before keeps working too.
const QUOTE_REMINDERS = 3;
async function remindQuote(env, request, s, id) {
  await ensureQuoteTables(env); await expireQuotes(env);
  const q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(id).first();
  if (!q) return bad("Quote not found.", 404);
  const r = await quoteReminder(env, request, q, s.email);
  return r.error ? bad(r.error) : json(r);
}
// Automation: quotes nobody accepted are followed up by themselves after the set days (Settings → Automation), same 3-reminder limit.
async function autoQuoteFollowUps(env, request) {
  const st = await getSettings(env);
  if (st.auto_quote !== "1") return 0;
  const days = String(st.auto_quote_days || "2,5,9").split(/[^0-9]+/).map(Number).filter(n => n > 0 && n <= 60).sort((a, b) => a - b).slice(0, QUOTE_REMINDERS);
  await ensureQuoteTables(env); await expireQuotes(env);
  let sent = 0;
  for (const q of (await env.DB.prepare("SELECT * FROM quotes WHERE status IN ('sent', 'viewed') AND COALESCE(kind, 'quote') <> 'invite'").all()).results) {
    const ev = (await env.DB.prepare("SELECT at FROM quote_events WHERE quote_id = ? AND event = 'reminder' ORDER BY id").bind(q.id).all()).results;
    if (ev.length >= days.length) continue;
    if (Date.now() - Date.parse(q.created_at) < days[ev.length] * 864e5) continue;
    if (ev.length && Date.now() - Date.parse(ev[ev.length - 1].at) < 20 * 3600000) continue; // never two on the same day
    const r = await quoteReminder(env, request, q, "automatic");
    if (r.ok) sent++;
  }
  return sent;
}
daily.push(autoQuoteFollowUps);
async function quoteReminder(env, request, q, actor) {
  const id = q.id, s = { email: actor };
  const bad = msg => ({ error: msg }), json = x => x;
  if (!["sent", "viewed"].includes(q.status)) return bad("Only a quote the client has not accepted yet can be reminded.");
  const n = (await env.DB.prepare("SELECT COUNT(*) AS n FROM quote_events WHERE quote_id = ? AND event = 'reminder'").bind(id).first()).n;
  if (n >= QUOTE_REMINDERS) return bad(`${QUOTE_REMINDERS} reminders have already been sent for this quote. Please call or WhatsApp the client instead.`);
  const token = randomToken(32);
  await env.DB.prepare("INSERT INTO quote_tokens (token_hash, quote_id, created_at) VALUES (?, ?, ?)").bind(await hmac(env, "q:" + token), id, nowIso()).run();
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  const until = new Date(q.valid_until).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  let lines = []; try { lines = JSON.parse(q.lines || "[]"); } catch (e) {}
  const what = lines.length ? lines.map(l => "  - " + l.label + ": " + gbp(l.pence)).join("\n") + "\n  Total: " + gbp(q.fee_pence) + " (no VAT)" : "  - " + q.service + (q.period ? " (" + q.period + ")" : "") + ": " + gbp(q.fee_pence) + " (no VAT)";
  const nth = ["A quick reminder", "A friendly reminder", "A final reminder"][n] || "A reminder";
  const ok = await sendEmail(env, q.email, `Reminder: your quote ${q.number} from NextGen Chartered Accountant`,
    `Dear ${q.name},\n\n${nth} about the quote we sent you on ${new Date(q.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}:\n\n${what}\n\nYou can read it${q.with_letter ? " with the engagement letter" : ""} and accept online here:\n${site}/portal?quote=${token}\n\nThe quote is valid until ${until}. If you have any questions, or would like something changed, just reply to this email.\n\nKind regards,\nNextGen Chartered Accountant`);
  if (!ok) return bad("The email could not be sent. Please try again.");
  await quoteEvent(env, id, "reminder", s.email + " (" + (n + 1) + " of " + QUOTE_REMINDERS + ")");
  await audit(env, request, s.email, "quote_reminder", `${q.number} to ${q.email} (${n + 1}/${QUOTE_REMINDERS})`);
  return json({ ok: true, sent: n + 1, max: QUOTE_REMINDERS });
}

async function resendQuote(env, request, s, id) {
  const q = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(id).first();
  if (!q) return bad("Quote not found.", 404);
  if (!["sent", "viewed"].includes(q.status)) return bad("Only quotes that are not yet accepted can be re-sent.");
  const token = randomToken(32);
  await env.DB.prepare("UPDATE quotes SET token_hash = ? WHERE id = ?").bind(await hmac(env, "q:" + token), id).run();
  await sendQuoteEmail(env, q, token);
  await quoteEvent(env, id, "emailed_again", s.email);
  return json({ ok: true });
}

// Permanently deletes a client, their files and records. The staff member must type the client's email to confirm.
// The activity log keeps a line saying who deleted whom (no documents).
async function deleteClient(env, request, s, id) {
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(id).first();
  if (!c) return bad("Client not found.", 404);
  const b = await body(request);
  if (cleanEmail(b.confirm) !== c.email) return bad("Type the client's email exactly to confirm.");
  for (const i of (await env.DB.prepare("SELECT * FROM invoices WHERE client_id = ?").bind(id).all()).results) if (!(await keepInvoice(env, i, "client deleted", s.email))) return bad("The client was not deleted, because the payment history could not be saved. Please try again.", 500);
  const docs = await env.DB.prepare("SELECT r2_key FROM documents WHERE client_id = ?").bind(id).all();
  const store = files(env);
  for (const d of docs.results) { try { await store.del(d.r2_key); } catch (e) {} }
  const paid = await env.DB.prepare("SELECT COUNT(*) AS n FROM invoices WHERE client_id = ? AND status = 'paid'").bind(id).first();
  const opt = sql => env.DB.prepare(sql).bind(id);
  const stmts = [
    opt("DELETE FROM checklist WHERE client_id = ?"), opt("DELETE FROM documents WHERE client_id = ?"), opt("DELETE FROM services WHERE client_id = ?"),
    opt("DELETE FROM orders WHERE client_id = ?"), opt("DELETE FROM invoices WHERE client_id = ?"), opt("DELETE FROM engagements WHERE client_id = ?"),
    opt("DELETE FROM sessions WHERE client_id = ?"), env.DB.prepare("DELETE FROM otps WHERE email = ? OR email = ?").bind(c.email, "reset:" + c.email),
    opt("DELETE FROM clients WHERE id = ?"),
  ];
  try { await env.DB.prepare("DELETE FROM reminders WHERE service_id IN (SELECT id FROM services WHERE client_id = ?)").bind(id).run(); } catch (e) {}
  await env.DB.batch(stmts);
  for (const t of ["client_auth", "kyc_checks", "client_messages"]) { try { await env.DB.prepare(`DELETE FROM ${t} WHERE client_id = ?`).bind(id).run(); } catch (e) {} }
  try { await env.DB.prepare("UPDATE quotes SET client_id = NULL WHERE client_id = ?").bind(id).run(); } catch (e) {}
  await audit(env, request, s.email, "client_deleted", `#${id} ${c.name} <${c.email}> · ${docs.results.length} files${paid.n ? " · had " + paid.n + " paid invoice(s)" : ""}`);
  return json({ ok: true });
}

// ---------- Today: everything that needs a person, in one list ----------
async function today(env, request) {
  await ensureDueSchema(env); await ensureReferralSchema(env); await syncReferrals(env, request);
  const q = async (sql, ...v) => { try { return (await env.DB.prepare(sql).bind(...v).all()).results; } catch (e) { return []; } };
  // every open deadline of each client that has one in the next 30 days: shown as one line per client
  const deadlines = await q(`SELECT s.id, s.client_id, s.service, s.period, s.due_date, s.due_label, s.status, s.ch_key, c.name FROM services s JOIN clients c ON c.id = s.client_id
    WHERE s.due_date IS NOT NULL AND s.status NOT IN ('Submitted','Completed') AND c.active = 1
      AND s.client_id IN (SELECT client_id FROM services WHERE due_date IS NOT NULL AND status NOT IN ('Submitted','Completed') AND due_date <= date('now','+30 days'))
    ORDER BY s.due_date LIMIT 120`);
  const saysPaid = await q(`SELECT i.id, i.number, i.amount_pence, i.client_id, c.name FROM invoices i JOIN clients c ON c.id = i.client_id WHERE i.status = 'unpaid' AND i.client_says_paid_at IS NOT NULL ORDER BY i.client_says_paid_at`);
  const overdue = await q(`SELECT i.id, i.number, i.amount_pence, i.client_id, i.created_at, c.name, c.phone FROM invoices i JOIN clients c ON c.id = i.client_id
    WHERE i.status = 'unpaid' AND i.client_says_paid_at IS NULL AND i.created_at < datetime('now','-3 days') ORDER BY i.created_at LIMIT 30`);
  const idCheck = await q(`SELECT id AS client_id, name, created_at FROM clients WHERE stage = 'review' AND active = 1 ORDER BY created_at`);
  const stuckKyc = await q(`SELECT id AS client_id, name, phone, created_at FROM clients WHERE stage = 'kyc' AND active = 1 AND created_at < datetime('now','-2 days') ORDER BY created_at LIMIT 30`);
  const toStart = await q(`SELECT s.client_id, s.service, s.updated_at, c.name FROM services s JOIN clients c ON c.id = s.client_id WHERE s.status = 'Under review' ORDER BY s.updated_at LIMIT 30`);
  const changes = await q(`SELECT d.client_id, d.title, c.name FROM documents d JOIN clients c ON c.id = d.client_id WHERE d.change_requested = 1 AND d.approved_at IS NULL`);
  const orders = await q(`SELECT o.id, o.client_id, o.service, o.created_at, c.name FROM orders o JOIN clients c ON c.id = o.client_id WHERE o.status = 'New' ORDER BY o.created_at`);
  const chats = await q(`SELECT m.client_id, COUNT(*) AS n, c.name FROM client_messages m JOIN clients c ON c.id = m.client_id WHERE m.side = 'client' AND m.read_at IS NULL GROUP BY m.client_id`);
  const leads = await q(`SELECT id, name, email, phone, service, status, COALESCE(updated_at, created_at) AS since FROM enquiries
    WHERE status IN ('New','Call booked','Quote sent','Engagement sent') AND COALESCE(updated_at, created_at) < datetime('now','-2 days') ORDER BY since LIMIT 30`);
  const payouts = await q(`SELECT r.referrer_id AS client_id, c.name, SUM(r.reward_pence) AS pence, COUNT(*) AS n, k.payout_name, k.payout_sort, k.payout_account
    FROM referral_rewards r JOIN clients c ON c.id = r.referrer_id LEFT JOIN referral_codes k ON k.client_id = r.referrer_id WHERE r.status = 'earned' GROUP BY r.referrer_id`);
  return json({ deadlines, saysPaid, overdue, idCheck, stuckKyc, toStart, changes, orders, chats, leads, payouts });
}

async function listReferrals(env, request) {
  await ensureReferralSchema(env); await syncReferrals(env, request);
  const items = (await env.DB.prepare(`SELECT r.*, a.name AS referrer_name, a.email AS referrer_email, b.name AS referred_name, k.payout_name, k.payout_sort, k.payout_account
    FROM referral_rewards r JOIN clients a ON a.id = r.referrer_id JOIN clients b ON b.id = r.referred_id LEFT JOIN referral_codes k ON k.client_id = r.referrer_id ORDER BY r.id DESC LIMIT 300`).all()).results;
  const waiting = (await env.DB.prepare(`SELECT b.id, b.name, b.referred_at, a.name AS referrer_name FROM clients b JOIN clients a ON a.id = b.referred_by
    WHERE NOT EXISTS (SELECT 1 FROM referral_rewards r WHERE r.referred_id = b.id) ORDER BY b.referred_at DESC LIMIT 300`).all()).results;
  return json({ items, waiting, percent: await referralPercent(env) });
}

// Staff paid the cashback (all earned cashback of this referrer) by bank transfer
async function payReferral(env, request, s, referrerId) {
  await ensureReferralSchema(env);
  const b = await body(request);
  const method = cleanText(b.method, 40) || "Bank transfer";
  const owed = await env.DB.prepare("SELECT COALESCE(SUM(reward_pence),0) AS p, COUNT(*) AS n FROM referral_rewards WHERE referrer_id = ? AND status = 'earned'").bind(referrerId).first();
  if (!owed.n) return bad("Nothing to pay for this client.");
  await env.DB.prepare("UPDATE referral_rewards SET status = 'paid', paid_at = ?, paid_method = ?, paid_by = ? WHERE referrer_id = ? AND status = 'earned'").bind(nowIso(), method, s.email, referrerId).run();
  await audit(env, request, s.email, "referral_paid", `client#${referrerId} ${gbp(owed.p)} ${method}`);
  const c = await env.DB.prepare("SELECT email, name FROM clients WHERE id = ?").bind(referrerId).first();
  if (c) await sendEmail(env, c.email, `Your ${gbp(owed.p)} cashback is on its way`, `Dear ${c.name},\n\nWe have paid your referral cashback of ${gbp(owed.p)} (${method}). It should reach your account shortly.\n\nThank you for recommending NextGen. Your referral link stays active, so you can keep earning.\n\nKind regards,\nTeam NextGen Chartered Accountant`);
  return json({ ok: true, pence: owed.p });
}

// Staff link a client to the client who recommended them (e.g. they came by phone, not by the link)
async function setReferrer(env, request, s, id) {
  await ensureReferralSchema(env);
  const b = await body(request);
  const email = cleanEmail(b.email);
  if (!email) return bad("Enter the email of the client who recommended them.");
  const ref = await env.DB.prepare("SELECT id, name FROM clients WHERE email = ?").bind(email).first();
  if (!ref) return bad("No client with that email.");
  const k = await env.DB.prepare("SELECT code FROM referral_codes WHERE client_id = ?").bind(ref.id).first();
  const { codeFor } = await import("../../_shared/referrals.js");
  const code = k ? k.code : await codeFor(env, { id: ref.id, name: ref.name });
  const ok = await linkReferral(env, request, id, code, "set by " + s.email);
  if (!ok) return bad("Could not link: this client already has a referrer, or it is the same person.");
  await syncReferrals(env, request);
  return json({ ok: true });
}

// ---------- signed letters register (QR-verified letters) ----------
async function letters(env, request, s, route, m) {
  await ensureLetters(env);
  const b = m === "GET" ? {} : await body(request);
  if (route === "letters" && m === "GET") {
    const r = await env.DB.prepare("SELECT * FROM letters ORDER BY ref DESC").all();
    const st = await env.DB.prepare("SELECT v FROM settings WHERE k = 'letters_imported'").first();
    return json({ items: r.results.map(letterRow), imported: !!st });
  }
  if (route === "letters" && m === "POST") {
    const d = cleanLetter(b);
    if (!d.issuedTo || !d.type || !d.purpose || !d.issueDate) return bad("Fill in who it is issued to, the type, the purpose and the date issued.");
    if (!d.signedBy) d.signedBy = "Sheryar Ahmed ACA, ICAEW Chartered Accountant";
    const id = newLetterId(), key = newLetterKey(), ref = await nextLetterRef(env, d.issueDate.slice(0, 4)), now = nowIso();
    await env.DB.prepare("INSERT INTO letters (id, key, ref, data, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'active', ?, ?, ?)")
      .bind(id, key, ref, JSON.stringify(d), s.email, now, now).run();
    await audit(env, request, s.email, "letter_issued", `${ref} to ${d.issuedTo} (${d.type})`);
    return json({ ok: true, item: letterRow(await env.DB.prepare("SELECT * FROM letters WHERE id = ?").bind(id).first()) });
  }
  // move letters issued with the old GitHub register into the portal (the browser decrypts them with the old register password)
  if (route === "letters/import" && m === "POST") {
    let n = 0;
    for (const x of (Array.isArray(b.items) ? b.items : []).slice(0, 500)) {
      const id = String(x.id || ""), key = String(x.key || ""), ref = cleanText(x.data && x.data.ref, 30);
      if (!/^[a-z2-7]{12}$/.test(id) || !/^[A-Za-z0-9_-]{16,64}$/.test(key) || !/^NGCA-\d{4}-\d{4}$/.test(ref)) continue;
      const d = cleanLetter(x.data || {});
      const r = await env.DB.prepare("INSERT OR IGNORE INTO letters (id, key, ref, data, status, withdrawn_on, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(id, key, ref, JSON.stringify(d), x.status === "withdrawn" ? "withdrawn" : "active", cleanDate(x.withdrawn_on), "imported", (d.issueDate || nowIso().slice(0, 10)) + "T12:00:00.000Z", nowIso()).run();
      n += r.meta.changes;
    }
    // skipped: keep new numbers after the old letters so no reference is used twice
    const reserve = Math.min(500, Math.max(0, Number(b.reserve) || 0));
    if (reserve) { const k = "seq:NGCA-2026-"; const cur = await env.DB.prepare("SELECT v FROM settings WHERE k = ?").bind(k).first(); if (!cur || Number(cur.v) < reserve) await env.DB.prepare("INSERT INTO settings (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(k, String(reserve)).run(); }
    await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('letters_imported', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(nowIso()).run();
    await audit(env, request, s.email, "letters_imported", n + " letter(s) from the old register");
    return json({ ok: true, imported: n });
  }
  const x = route.match(/^letters\/([a-z2-7]{12})$/);
  if (x && m === "PUT") {
    const row = await env.DB.prepare("SELECT * FROM letters WHERE id = ?").bind(x[1]).first();
    if (!row) return bad("Letter not found.", 404);
    if (b.action === "withdraw") {
      await env.DB.prepare("UPDATE letters SET status = 'withdrawn', withdrawn_on = ?, updated_at = ? WHERE id = ?").bind(nowIso().slice(0, 10), nowIso(), row.id).run();
      await audit(env, request, s.email, "letter_withdrawn", row.ref);
      return json({ ok: true });
    }
    const old = JSON.parse(row.data);
    const d = { ...old, ...cleanLetter({ ...old, ...b }) };
    if (!d.issuedTo || !d.type || !d.purpose || !d.issueDate) return bad("Fill in who it is issued to, the type, the purpose and the date issued.");
    await env.DB.prepare("UPDATE letters SET data = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(d), nowIso(), row.id).run();
    await audit(env, request, s.email, b.docHash ? "letter_pdf_linked" : "letter_edited", row.ref + (b.docName ? " " + cleanText(b.docName, 80) : ""));
    return json({ ok: true });
  }
  return bad("Not found.", 404);
}
