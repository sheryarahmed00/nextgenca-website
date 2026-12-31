// Client portal API: /api/portal/*
// Login is by a one-time 6-digit code emailed to an address NextGen has registered. No passwords are stored.
import { invoiceData, invoicePageResponse } from "../../_shared/invoice-doc.js";
import { ensureDueSchema } from "../../_shared/reminders.js";
import { billsFor, readDoc } from "../../_shared/practice.js";
import { clientTracker } from "../../_shared/tracking.js";
import {
  json, bad, ensureSchema, sameOrigin, cleanEmail, cleanText, clientIp, isAdminEmail, rateLimit, audit,
  randomCode, randomToken, hmac, safeEqual, createSession, getSession, destroySession, sessionCookie, sendEmail,
  checkUpload, sniffOk, downloadResponse, nowIso, getSettings, bankOn, storeUpload, gbp,
  SERVICES, OTP_TTL_MS, OTP_MAX_ATTEMPTS, SESSION_MAX_MS, files, ensureDocExtras,
} from "../../_shared/portal.js";
import { plansFor, planCheckout, SUB_LABEL } from "../../_shared/monthly.js";
import { checkIdFile, ensureKycRule, diditAlert } from "../../_shared/kyc.js";
import { onboardingV2, withCondition, ensureOnboarding, readyAsk, confirmReady } from "../../_shared/onboarding.js";
import { reuseOrClose, keepSession } from "../../_shared/pay-sessions.js";
import { stripePost, stripePing, bizCardRate, bizCardFee, ddFee } from "../../_shared/stripe.js";
import { letterFor, diditPing, diditState, diditOn, diditStart, diditDecision, diditApply, ensureKycTable, acceptedQuoteFor, ensureQuoteTables, quoteEvent, expireQuotes, invoiceFromQuote } from "../../_shared/autoflow.js";

const GENERIC_SENT = { ok: true, message: "If this email is registered with NextGen and has no password set yet, an email is on its way: tap the sign-in link in it, or type the 6-digit code here (both expire in 10 minutes). If you have already set a password, log in with your password and authenticator code instead." };

import { partnerOfEmail } from "../../_shared/partners.js";
import { associateOfEmail } from "../../_shared/associates.js";
import { pushToStaff } from "../../_shared/push.js";
import { chatList, chatPost, chatUnreadForClient, chatTopics, cleanTopic, chatMeta, touchPresence, maybeRunChatEmails, chatAttach, chatFile } from "../../_shared/chat.js";
import { ensurePushSchema, vapid, pushToClient } from "../../_shared/push.js";
import { linkReferral, referralSummary, savePayout, syncReferrals } from "../../_shared/referrals.js";
export async function onRequest(context) {
  const { request, env, params } = context;
  try {
    await ensureSchema(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const route = (params.route || []).join("/");
    const m = request.method;

    if (route === "login/request" && m === "POST") return await loginRequest(env, request);
    if (route === "login/verify" && m === "POST") return await loginVerify(env, request);
    if (route === "login/link" && m === "POST") return await loginLink(env, request);
    if (route === "logout" && m === "POST") {
      await destroySession(env, request);
      return json({ ok: true }, 200, { "set-cookie": sessionCookie("", 0) });
    }
    if (route === "services-list" && m === "GET") return json({ services: SERVICES });
    if (route === "config" && m === "GET" && new URL(request.url).searchParams.get("check") === "1")
      { const okNow = await rateLimit(env, "didit-ping", 10, 60 * 60 * 1000);
      return json({ idCheck: okNow ? await diditPing(env) : "try_later", payCheck: okNow ? await stripePing(env) : "try_later" }); }
    if (route === "config" && m === "GET") return json({ turnstileSiteKey: env.TURNSTILE_SITE_KEY || "", idCheck: diditState(env) });
    if (route === "signup" && m === "POST") return await signup(env, request);
    let qm;
    if ((qm = route.match(/^quote\/([a-f0-9]{64})$/)) && m === "GET") return await viewQuote(env, request, qm[1]);
    if ((qm = route.match(/^quote\/([a-f0-9]{64})\/accept$/)) && m === "POST") return await acceptQuote(env, request, qm[1]);

    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);
    if (route === "me" && m === "GET") return json({ email: s.email, role: s.role });
    if (s.role !== "client") return bad("This page is for clients. Use the admin page.", 403);

    if (route === "dashboard" && m === "GET") return await dashboard(env, s);
    if ((qm = route.match(/^tax-bills\/(\d+)\/paid$/)) && m === "POST") {
      const u = await env.DB.prepare("UPDATE tax_bills SET client_paid_at = ? WHERE id = ? AND client_id = ? AND client_paid_at IS NULL").bind(nowIso(), Number(qm[1]), s.client_id).run();
      if (u.meta.changes) await audit(env, request, s.email, "tax_bill_client_paid", "#" + qm[1]);
      return json({ ok: true });
    }
    // chat with NextGen: open at every stage, so a client who is stuck can ask
    if (route === "chat/topics" && m === "GET") return json({ items: await chatTopics(env, s.client_id, "client") });
    if (route === "chat" && m === "GET") { const tp = cleanTopic(new URL(request.url).searchParams.get("topic")); const messages = await chatList(env, s.client_id, new URL(request.url).searchParams.get("after"), "client", tp); return json({ messages, ...(await chatMeta(env, s.client_id, "client", tp)) }); }
    if (route === "chat/unread" && m === "GET") { await touchPresence(env, "client:" + s.client_id); await maybeRunChatEmails(env, request); return json({ unread: await chatUnreadForClient(env, s.client_id) }); }
    // rating after finished work
    if (route === "feedback" && m === "GET") { const { feedbackFor } = await import("../../_shared/extras.js"); return json(await feedbackFor(env, s.client_id)); }
    if (route === "feedback" && m === "POST") { const { saveFeedback } = await import("../../_shared/extras.js"); const r = await saveFeedback(env, request, s, (await body(request)) || {}); return r.error ? bad(r.error) : json(r); }
    if (route === "chat/attach" && m === "POST") {
      if (!(await rateLimit(env, "chatf:" + s.client_id, 40, 60 * 60 * 1000))) return bad("Too many files. Please wait a little.", 429);
      const form = await request.formData();
      const r = await chatAttach(env, s.client_id, "client", s.email, form.get("file"), form.get("text"), cleanTopic(new URL(request.url).searchParams.get("topic")));
      if (r.error) return bad(r.error);
      await audit(env, request, s.email, "chat_file", `client#${s.client_id}`);
      return json(r);
    }
    const cf = route.match(/^chat\/file\/(\d+)$/);
    if (cf && m === "GET") return (await chatFile(env, s.client_id, Number(cf[1]), request)) || bad("File not found.", 404);
    if (route === "chat" && m === "POST") {
      if (!(await rateLimit(env, "chat:" + s.client_id, 60, 60 * 60 * 1000))) return bad("Too many messages. Please wait a little.", 429);
      const r = await chatPost(env, s.client_id, "client", s.email, (await body(request)).text, cleanTopic(new URL(request.url).searchParams.get("topic")));
      if (r.error) return bad(r.error);
      await audit(env, request, s.email, "chat_message", `client#${s.client_id}`);
      return json(r);
    }
    // phone notifications (free web push)
    if (route === "push/key" && m === "GET") { await ensurePushSchema(env); return json({ key: (await vapid(env)).pub }); }
    if (route === "push/subscribe" && m === "POST") return await pushSubscribe(env, request, s);
    if (route === "push/unsubscribe" && m === "POST") {
      await ensurePushSchema(env);
      const ep = cleanText((await body(request)).endpoint, 1000);
      await env.DB.prepare("DELETE FROM push_subs WHERE endpoint = ? AND client_id = ?").bind(ep, s.client_id).run();
      return json({ ok: true });
    }
    if (route === "push/test" && m === "POST") {
      if (!(await rateLimit(env, "pushtest:" + s.client_id, 5, 60 * 60 * 1000))) return bad("Please wait a little before testing again.", 429);
      const n = await pushToClient(env, s.client_id, { title: "Notifications are on", body: "You will get a message here when there is news about your work.", url: "/portal" });
      return n ? json({ ok: true, sent: n }) : bad("The test did not arrive. Please switch notifications off and on again.");
    }
    // refer a friend
    if (route === "referral" && m === "GET") {
      await syncReferrals(env, request);
      const c = await env.DB.prepare("SELECT id, name, stage FROM clients WHERE id = ?").bind(s.client_id).first();
      return json(await referralSummary(env, c, new URL(request.url).origin));
    }
    if (route === "referral/payout" && m === "POST") {
      if (!(await rateLimit(env, "payout:" + s.client_id, 5, 24 * 60 * 60 * 1000))) return bad("Too many changes today. Please message us.", 429);
      const r = await savePayout(env, request, s, await body(request));
      return r.error ? bad(r.error) : json(r);
    }
    if (route === "kyc" && m === "POST") return await kyc(env, request, s);
    if (route === "kyc/start" && m === "POST") return await kycStart(env, request, s);
    if (route === "kyc/sync" && m === "POST") return await kycSync(env, request, s);
    if (route === "agreement/sign" && m === "POST") return await signAgreement(env, request, s);
    const pn = route.match(/^invoices\/(\d+)\/paid-notice$/);
    if (pn && m === "POST") return await paidNotice(env, request, s, Number(pn[1]));
    const pp = route.match(/^invoices\/(\d+)\/proof$/);
    if (pp && m === "POST") return await paymentProof(env, request, s, Number(pp[1]));
    const co = route.match(/^invoices\/(\d+)\/checkout$/);
    if (co && m === "POST") return await checkout(env, request, s, Number(co[1]));
    const iv = route.match(/^invoices\/(\d+)\/view$/);
    if (iv && m === "GET") { const d = await invoiceData(env, Number(iv[1]), s.client_id); return d ? invoicePageResponse(d, env.SITE_URL || "https://nextgenca.co.uk") : bad("Invoice not found.", 404); }
    const pc = route.match(/^plans\/(\d+)\/checkout$/);
    if (pc && m === "POST") {
      if (!env.STRIPE_SECRET_KEY) return bad("Online payments are not switched on yet. Please contact us.");
      if (!(await rateLimit(env, "checkout:" + s.client_id, 20, 60 * 60 * 1000))) return bad("Too many attempts. Please try again later.", 429);
      const kind = (await body(request)).kind === "dd" ? "dd" : "card";
      try { const r = await planCheckout(env, request, s, Number(pc[1]), kind); return r.error ? bad(r.error, r.status || 400) : json(r); }
      catch (e) { console.log("plan checkout", e && e.message); return bad("The payment page could not be opened. Please try again or contact us."); }
    }
    const st = await env.DB.prepare("SELECT stage FROM clients WHERE id = ?").bind(s.client_id).first();
    if (!st || st.stage !== "active") return bad("Please finish the steps above first.", 403);
    if (route === "orders" && m === "POST") return await placeOrder(env, request, s);
    if (route === "upload" && m === "POST") return await upload(env, request, s, context);
    // answer a checklist item in writing (e.g. National Insurance number, start date)
    const ckA = route.match(/^checklist\/(\d+)\/answer$/);
    if (ckA && m === "POST") {
      const it = await env.DB.prepare("SELECT * FROM checklist WHERE id = ? AND client_id = ?").bind(Number(ckA[1]), s.client_id).first();
      if (!it) return bad("Item not found.", 404);
      if (!(await rateLimit(env, "ckans:" + s.client_id, 60, 60 * 60 * 1000))) return bad("Too many answers. Please wait a little.", 429);
      const text = cleanText((await body(request)).text, 1000);
      if (!text) return bad("Please write your answer first.");
      await env.DB.prepare("UPDATE checklist SET answer = ?, done_at = ? WHERE id = ?").bind(text, nowIso(), it.id).run();
      await audit(env, request, s.email, "checklist_answered", `${it.label}`.slice(0, 200));
      const c = await env.DB.prepare("SELECT name, email FROM clients WHERE id = ?").bind(s.client_id).first();
      const left = (await env.DB.prepare("SELECT COUNT(*) AS n FROM checklist WHERE client_id = ? AND done_at IS NULL").bind(s.client_id).first()).n;
      // answers: phone/app notification only, no email
      await pushToStaff(env, { title: `${c.name} answered: ${it.label}`.slice(0, 80), body: (text.length > 120 ? text.slice(0, 117) + "…" : text) + (left ? ` · ${left} still missing` : " · everything is in"), url: "/portal-admin" });
      return json({ ok: true, left });
    }
    if (route === "documents/submit" && m === "POST") return await submitDocuments(env, request, s);
    const ap = route.match(/^documents\/(\d+)\/approve$/);
    if (ap && m === "POST") return await approveDocument(env, request, s, Number(ap[1]));
    const ch = route.match(/^documents\/(\d+)\/changes$/);
    if (ch && m === "POST") return await requestChanges(env, request, s, Number(ch[1]));
    // the client removes a file they uploaded by mistake (never one from NextGen, an ID photo or a payment proof)
    const rm = route.match(/^documents\/(\d+)$/);
    if (rm && m === "DELETE") {
      const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ? AND client_id = ?").bind(Number(rm[1]), s.client_id).first();
      if (!d) return bad("Not found.", 404);
      if (d.uploaded_by === "firm" || /^kyc/.test(d.category || "") || d.category === "payment_proof") return bad("This file cannot be removed here. Please message us.", 403);
      try { await files(env).del(d.r2_key); } catch (e) { console.log("delete file", e && e.message); }
      await env.DB.batch([
        env.DB.prepare("DELETE FROM documents WHERE id = ?").bind(d.id),
        env.DB.prepare("UPDATE checklist SET document_id = NULL, done_at = CASE WHEN answer IS NULL THEN NULL ELSE done_at END WHERE document_id = ? AND client_id = ?").bind(d.id, s.client_id),
      ]);
      await audit(env, request, s.email, "client_deleted_upload", `#${d.id} ${d.filename}`);
      return json({ ok: true });
    }
    const dl = route.match(/^documents\/(\d+)\/download$/);
    if (dl && m === "GET") return await download(env, request, s, Number(dl[1]));
    return bad("Not found.", 404);
  } catch (e) {
    console.log("portal error", e && e.stack || e);
    return bad("Something went wrong. Please try again.", 500);
  }
}

async function body(request) {
  try { return await request.json(); } catch { return {}; }
}

async function loginRequest(env, request, knownEmail) {
  const email = knownEmail || cleanEmail((await body(request)).email);
  if (!email) return bad("Please enter a valid email address.");
  const ip = clientIp(request);
  if (!(await rateLimit(env, "ip-req:" + ip, 10, 60 * 60 * 1000))) return bad("Too many attempts. Please try again in an hour.", 429);
  if (!(await rateLimit(env, "em-req:" + email, 3, 15 * 60 * 1000))) return bad("Too many codes requested. Please wait 15 minutes.", 429);

  let allowed = isAdminEmail(env, email);
  // Staff who have set a username and password log in at /staff-login, so no email code is sent
  if (allowed) {
    let hasPassword = null;
    try { hasPassword = await env.DB.prepare("SELECT username FROM staff_logins WHERE email = ?").bind(email).first(); } catch (e) {}
    if (hasPassword) return bad("Staff log in with username and password at nextgenca.co.uk/staff-login (no email code needed).", 400);
  }
  if (!allowed) {
    const c = await env.DB.prepare("SELECT id FROM clients WHERE email = ? AND active = 1").bind(email).first();
    allowed = !!c;
  }
  if (allowed && !isAdminEmail(env, email)) {
    // clients who set a password + authenticator log in with those; no email code is sent
    let secured = null;
    try { secured = await env.DB.prepare("SELECT a.enabled FROM client_auth a JOIN clients c ON c.id = a.client_id WHERE c.email = ? AND a.enabled = 1").bind(email).first(); } catch (e) {}
    if (secured) { await audit(env, request, email, "login_code_skipped_has_password"); return json(GENERIC_SENT); }
  }
  // partner firms (white-label partners) log in with an email code and land on /partner
  if (!allowed) { try { allowed = !!(await partnerOfEmail(env, email)); } catch (e) {} }
  // associates (accountants NextGen outsources work to) log in the same way and land on /associate
  if (!allowed) { try { allowed = !!(await associateOfEmail(env, email)); } catch (e) {} }
  if (!allowed) {
    await audit(env, request, email, "login_code_unknown_email");
    return json(GENERIC_SENT); // same answer so nobody can test which emails are clients
  }
  const code = randomCode();
  const now = Date.now();
  // A one-tap sign-in link goes with the code: phones open email links inside the mail app, and switching apps to
  // copy a code loses that page. The link works once, for the same 10 minutes, and only from this email.
  const linkToken = randomToken(24);
  try { await env.DB.prepare("ALTER TABLE otps ADD COLUMN link_hash TEXT").run(); } catch (e) {}
  await env.DB.batch([
    env.DB.prepare("UPDATE otps SET used = 1 WHERE email = ? AND used = 0").bind(email),
    env.DB.prepare("INSERT INTO otps (email, code_hash, expires_at, created_at, link_hash) VALUES (?, ?, ?, ?, ?)")
      .bind(email, await hmac(env, `o:${email}:${code}`), now + OTP_TTL_MS, now, await hmac(env, `l:${linkToken}`)),
  ]);
  const link = `${env.SITE_URL || "https://nextgenca.co.uk"}/portal?signin=${linkToken}`;
  await sendEmail(env, email, `Your NextGen login code: ${code}`,
    `Tap this link to sign in to your NextGen client portal straight away:\n\n${link}\n\nOr enter this code on the login page:\n\n${code}\n\nThe link and the code work once and expire in 10 minutes.\n\nIf you did not ask to sign in, you can ignore this email. Nobody can log in without it.\n\nNextGen Chartered Accountant\nhttps://nextgenca.co.uk`, { noCc: true });
  await audit(env, request, email, "login_code_sent");
  return json(GENERIC_SENT);
}

async function loginVerify(env, request) {
  const { email: raw, code: rawCode } = await body(request);
  const email = cleanEmail(raw);
  const code = String(rawCode || "").replace(/\D/g, "");
  if (!email || code.length !== 6) return bad("Enter the 6-digit code from your email.");
  const ip = clientIp(request);
  if (!(await rateLimit(env, "ip-ver:" + ip, 20, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes.", 429);

  const otp = await env.DB.prepare("SELECT * FROM otps WHERE email = ? AND used = 0 ORDER BY id DESC LIMIT 1").bind(email).first();
  const fail = async (msg) => { await audit(env, request, email, "login_failed", msg); return bad(msg, 401); };
  if (!otp || otp.expires_at < Date.now()) return fail("This code has expired. Please request a new one.");
  if (otp.attempts >= OTP_MAX_ATTEMPTS) {
    await env.DB.prepare("UPDATE otps SET used = 1 WHERE id = ?").bind(otp.id).run();
    return fail("Too many wrong codes. Please request a new one.");
  }
  await env.DB.prepare("UPDATE otps SET attempts = attempts + 1 WHERE id = ?").bind(otp.id).run();
  if (!safeEqual(await hmac(env, `o:${email}:${code}`), otp.code_hash)) return fail("That code is not right. Please check and try again.");
  await env.DB.prepare("UPDATE otps SET used = 1 WHERE id = ?").bind(otp.id).run();
  return finishLogin(env, request, email, fail);
}

// One-tap sign-in from the login email (see loginRequest).
async function loginLink(env, request) {
  const { token } = await body(request);
  const t = String(token || "").trim();
  if (!/^[a-f0-9]{48}$/.test(t)) return bad("This sign-in link is not valid. Please ask for a new one.", 400);
  if (!(await rateLimit(env, "ip-link:" + clientIp(request), 20, 15 * 60 * 1000))) return bad("Too many attempts. Please wait 15 minutes.", 429);
  let otp = null;
  try { otp = await env.DB.prepare("SELECT * FROM otps WHERE link_hash = ? ORDER BY id DESC LIMIT 1").bind(await hmac(env, `l:${t}`)).first(); } catch (e) {}
  if (!otp || otp.used || otp.expires_at < Date.now()) return bad("This sign-in link has expired or was already used. Please ask for a new one.", 401);
  await env.DB.prepare("UPDATE otps SET used = 1 WHERE id = ?").bind(otp.id).run();
  const fail = async (msg) => { await audit(env, request, otp.email, "login_failed", msg); return bad(msg, 401); };
  await audit(env, request, otp.email, "login_link_used");
  return finishLogin(env, request, otp.email, fail);
}

async function finishLogin(env, request, email, fail) {
  let role = "client", clientId = null;
  if (isAdminEmail(env, email)) role = "admin";
  else {
    const c = await env.DB.prepare("SELECT id FROM clients WHERE email = ? AND active = 1").bind(email).first();
    let partner = null;
    if (!c) { try { partner = await partnerOfEmail(env, email); } catch (e) {} }
    let assoc = null;
    if (!c && !partner) { try { assoc = await associateOfEmail(env, email); } catch (e) {} }
    if (partner) role = "partner";
    else if (assoc) role = "associate";
    else if (!c) return fail("This account is not active.");
    else clientId = c.id;
  }
  const token = await createSession(env, request, email, role, clientId);
  await audit(env, request, email, "login_ok", role);
  return json({ ok: true, role }, 200, { "set-cookie": sessionCookie(token, Math.floor(SESSION_MAX_MS / 1000)) });
}

async function dashboard(env, s) {
  const id = s.client_id;
  await ensureDocExtras(env);
  await ensureDueSchema(env);
  const [client, services, documents, orders, engagements, invoices, checklist] = await env.DB.batch([
    env.DB.prepare("SELECT name, company, email, phone, stage, wanted_service, reject_reason FROM clients WHERE id = ?").bind(id),
    env.DB.prepare("SELECT id, service, period, notes, status, start_date, completed_date, fee, updated_at, due_date, due_label FROM services WHERE client_id = ? ORDER BY COALESCE(completed_date, start_date, created_at) DESC, id DESC").bind(id),
    env.DB.prepare("SELECT id, service_id, title, category, filename, size, uploaded_by, created_at, ref, needs_approval, approved_at, approved_name, valid_until, note, client_reply, replied_at, change_requested FROM documents WHERE client_id = ? ORDER BY id DESC").bind(id),
    env.DB.prepare("SELECT id, service, details, status, firm_note, created_at, updated_at FROM orders WHERE client_id = ? ORDER BY id DESC").bind(id),
    env.DB.prepare("SELECT * FROM engagements WHERE client_id = ? ORDER BY id DESC").bind(id),
    env.DB.prepare("SELECT id, number, engagement_id, description, amount_pence, status, client_says_paid_at, paid_at, created_at FROM invoices WHERE client_id = ? ORDER BY id DESC").bind(id),
    env.DB.prepare("SELECT id, engagement_id, label, document_id, answer, done_at FROM checklist WHERE client_id = ? ORDER BY id").bind(id),
  ]);
  const inv = invoices.results;
  // A client who uploaded proof of payment can carry on to the documents step while we check the bank.
  const proofTitles = new Set(documents.results.filter(d => d.category === "payment_proof").map(d => d.title));
  for (const i of inv) i.proof = proofTitles.has("Proof of payment " + i.number);
  const paidEng = new Set(inv.filter(i => i.status === "paid" || (i.status === "unpaid" && i.proof)).map(i => i.engagement_id));
  let bank = null;
  // the ways to pay are also needed when a monthly plan waits to be set up, with every invoice paid
  if (inv.some(i => i.status === "unpaid") || (await plansFor(env, s.client_id).catch(() => [])).some(p => p.status === "pending")) {
    const st = await getSettings(env);
    const showBank = bankOn(env, st);
    bank = { ...(showBank ? { bank_name: st.bank_name, account_name: st.account_name, sort_code: st.sort_code, account_number: st.account_number } : {}), pay_link: st.pay_link, dd_link: st.dd_link, stripe_card: !!env.STRIPE_SECRET_KEY, stripe_dd: !!env.STRIPE_SECRET_KEY && env.STRIPE_BACS === "1", biz_card_rate: bizCardRate(st) };
    if (bank.biz_card_rate) inv.forEach(i => { if (i.status === "unpaid") { i.card_fee_pence = bizCardFee(st, i.amount_pence); i.dd_fee_pence = ddFee(st, i.amount_pence); } });
  }
  return json({
    client: client.results[0], services: services.results, documents: documents.results.filter(d => !d.category.startsWith("kyc")),
    idAgain: await env.DB.prepare("SELECT id_again FROM clients WHERE id = ? AND id_checked_at IS NULL").bind(id).first().then(x => (x && x.id_again) || "").catch(() => ""), // why the last ID was not accepted
    kycCount: documents.results.filter(d => d.category.startsWith("kyc")).length,
    kycHave: { id: documents.results.some(d => d.category === "kyc_id"), address: documents.results.some(d => d.category === "kyc_address") },
    orders: orders.results, engagements: engagements.results.map(e => ({ id: e.id, service: e.service, period: e.period, fee_pence: e.fee_pence, letter_text: e.letter_text, letter_hash: e.letter_hash, status: e.status, signed_name: e.signed_name, signed_at: e.signed_at, created_at: e.created_at, revised_at: e.revised_at || null })), invoices: inv,
    checklist: checklist.results.filter(c => !c.engagement_id || paidEng.has(c.engagement_id)),
    bank, serviceList: SERVICES, kycAuto: await kycAutoOn(env), readyAsk: await askFor(env, s, client.results[0]), shortFlow: onboardingV2(await getSettings(env)),
    taxBills: (await billsFor(env, id).catch(() => [])).filter(b => !b.client_paid_at || Date.now() - Date.parse(b.client_paid_at) < 14 * 864e5),
    tracker: await clientTracker(env, id).catch(e => { console.log("tracker failed", e && e.message); return []; }),
    plans: await (async () => { try { const st = await getSettings(env); return (await plansFor(env, s.client_id)).filter(p => p.status !== "cancelled" || p.months_paid).map(p => ({ id: p.id, service: p.service, amount_pence: p.amount_pence, status: p.status, label: SUB_LABEL[p.status], method: p.method, months_paid: p.months_paid, last_paid_at: p.last_paid_at, note: p.note, start_on: p.start_on || null, dd_fee_pence: ddFee(st, p.amount_pence), card_fee_pence: bizCardFee(st, p.amount_pence) })); } catch (e) { return []; } })(),
  });
}

// "I am ready to pay" on the ID step (only while the client is at that step)
async function askFor(env, s, c) {
  if (!c || c.stage !== "kyc") return null;
  try { await ensureQuoteTables(env); await ensureOnboarding(env); return readyAsk(await getSettings(env), await acceptedQuoteFor(env, s.client_id, s.email)); } catch (e) { console.log("ready ask", e && e.message); return null; }
}
async function signup(env, request) {
  const b = await body(request);
  const email = cleanEmail(b.email);
  const name = cleanText(b.name, 120);
  const phone = cleanText(b.phone, 40);
  const service = cleanText(b.service, 120);
  if (!name || name.length < 2) return bad("Please enter your full name.");
  if (!email) return bad("Please enter a valid email address.");
  if (!/^[+\d][\d\s()-]{7,}$/.test(phone)) return bad("Please enter your mobile number.");
  if (!SERVICES.includes(service)) return bad("Please choose the service you need.");
  if (!b.consent) return bad("Please tick the box to agree to our privacy notice.");
  const ip = clientIp(request);
  if (!(await rateLimit(env, "ip-signup:" + ip, 5, 60 * 60 * 1000))) return bad("Too many sign-ups from this connection. Please try later.", 429);
  if (env.TURNSTILE_SECRET) {
    const fd = new FormData(); fd.append("secret", env.TURNSTILE_SECRET); fd.append("response", String(b.turnstile || "")); fd.append("remoteip", ip);
    const v = await (await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", { method: "POST", body: fd })).json();
    if (!v.success) return bad("Please complete the security check.");
  }
  const existing = await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(email).first();
  // No open self sign-up: a new person gets a portal only by accepting a quote we sent, or when staff add them.
  if (!existing && !isAdminEmail(env, email)) {
    let openQuote = null;
    try { openQuote = await env.DB.prepare("SELECT id FROM quotes WHERE lower(email) = ? AND status IN ('sent','viewed')").bind(email).first(); } catch (e) {}
    await audit(env, request, email, "signup_blocked", openQuote ? "has open quote" : "no quote");
    return bad(openQuote
      ? "Please accept the quote we emailed you first, using the link in that email. Your portal opens straight after that."
      : "Our client portal is by invitation. Please contact us for a fixed quote first: info@nextgenca.co.uk or WhatsApp +44 7591 246395.", 403);
  }
  if (false) {
    await env.DB.prepare("INSERT INTO clients (email, name, company, phone, active, stage, wanted_service, signup_note, created_at) VALUES (?, ?, ?, ?, 1, 'kyc', ?, ?, ?)")
      .bind(email, name, cleanText(b.company, 150) || null, phone, service, cleanText(b.note, 1000) || null, nowIso()).run();
    await audit(env, request, email, "signup", service);
    if (b.ref) {
      const nc = await env.DB.prepare("SELECT id FROM clients WHERE email = ?").bind(email).first();
      if (nc) await linkReferral(env, request, nc.id, b.ref, "portal sign-up");
    }
    if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `New portal sign-up: ${name}`, `${name} <${email}>, ${phone}\nService: ${service}\n\nThey will now upload ID. Review at ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  }
  // Same next step for new and existing emails: a login code (only sent to active accounts)
  return loginRequest(env, request, email);
}

async function kyc(env, request, s) {
  files(env);
  await ensureKycRule(env); // before the first file is stored, so the approval rule covers it
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(s.client_id).first();
  const again = c.stage === "active" && !!c.id_again; // an existing client whose first ID was not accepted: only a new photo, nothing else changes
  if (c.stage !== "kyc" && !again) return bad("Your ID has already been received.");
  if (!(await rateLimit(env, "kyc:" + s.client_id, 20, 24 * 60 * 60 * 1000))) return bad("Too many uploads today.", 429);
  const form = await request.formData();
  // The two files can come together or one at a time (each is saved as soon as it is picked).
  const kycFiles = [["id_file", "kyc_id", "Photo ID"], ["address_file", "kyc_address", "Proof of address"]];
  const checked = [];
  for (const [field, cat, title] of kycFiles) {
    const f = form.get(field);
    if (!f || typeof f === "string" || !f.size) continue;
    const chk = await checkIdFile(f, { address: cat === "kyc_address" }); // looks inside the file, not at its name
    if (chk.error) return bad(title + ": " + chk.error);
    checked.push({ f, chk, cat, title });
  }
  // finish=1: photo ID is in and the client carries on without a proof of address (they can send it later)
  const finish = form.get("finish") === "1";
  if (!checked.length && !finish) return bad("Please choose a photo or PDF.");
  if (again) {
    if (!checked.some(x => x.cat === "kyc_id")) return bad("Please add your passport or driving licence.");
    for (const x of checked) await storeUpload(env, request, { clientId: s.client_id, file: x.f, chk: x.chk, title: x.title, category: x.cat, by: "client" });
    await env.DB.prepare("UPDATE clients SET id_again = NULL WHERE id = ?").bind(c.id).run();
    await audit(env, request, s.email, "kyc_submitted", "new ID");
    if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `New ID to check: ${c.name}`, `${c.name} <${c.email}> sent a new ID.\n\nCheck and approve: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
    return json({ ok: true, have: { id: true, address: true }, done: true });
  }
  await ensureQuoteTables(env); await ensureOnboarding(env);
  const notReady = await confirmReady(env, request, s.email, await acceptedQuoteFor(env, c.id, c.email), form.get("ready") === "1");
  if (notReady) return bad(notReady);
  for (const x of checked) await storeUpload(env, request, { clientId: s.client_id, file: x.f, chk: x.chk, title: x.title, category: x.cat, by: "client" });
  const have = await kycHave(env, s.client_id);
  if (checked.some(x => x.cat === "kyc_id")) await env.DB.prepare("UPDATE clients SET id_again = NULL WHERE id = ?").bind(c.id).run();
  if (checked.length) await audit(env, request, s.email, "kyc_file", checked.map(x => x.cat).join(","));
  if (finish && !have.id) return bad("Please add your passport or driving licence first.");
  if (!have.id || (!have.address && !finish)) return json({ ok: true, have, done: false });
  const noAddr = !have.address, got = noAddr ? "photo ID (no proof of address yet)" : "photo ID and proof of address";
  await env.DB.prepare("UPDATE clients SET stage = 'review' WHERE id = ?").bind(s.client_id).run();
  await audit(env, request, s.email, "kyc_submitted", noAddr ? "photo ID only, proof of address to follow" : "");
  // No waiting for staff: with an accepted quote the client goes straight on to sign the letter and pay.
  // A person at NextGen must still approve the photos (To do) before any work can be sent out or finished: see kyc.js.
  // Settings can also make the client wait here until that is done (kyc_wait).
  // The shorter onboarding always waits: compliance approval comes before the invoice.
  const set = await getSettings(env);
  if (set.kyc_wait !== "1" && !onboardingV2(set)) try {
    const q = await acceptedQuoteFor(env, c.id, c.email);
    if (q) {
      await quoteEvent(env, q.id, "id_uploaded", "photos, moved on without waiting");
      const fresh = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(c.id).first();
      const r = await invoiceFromQuote(env, request, fresh, q, s.email, false);
      if (noAddr) await askAddressLater(env, c.id);
      if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `ID uploaded: ${c.name} – please check the photos`, `${c.name} <${c.email}> uploaded ${got} for ${q.number} (${q.service}).\n\nThey have moved straight on to ${q.kind === "invite" ? "their portal" : "sign the engagement letter and pay the invoice"}${r && r.invoice ? " (" + r.invoice + ")" : ""}. Please approve the ID photos in To do. Until then no draft or final work can be sent to this client: client file → Documents.\n\n${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
      return json({ ok: true, have, done: true });
    }
  } catch (e) { console.log("auto next step after ID failed", e && e.message); await env.DB.prepare("UPDATE clients SET stage = 'review' WHERE id = ?").bind(s.client_id).run(); }
  if (noAddr) await askAddressLater(env, c.id);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `ID ready to check: ${c.name}`, `${c.name} <${c.email}> uploaded ${got} for "${c.wanted_service}".\n\nCheck and approve: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  return json({ ok: true, have, done: true });
}
// Puts the proof of address on the client's documents list, unless the list already asks for one.
async function askAddressLater(env, clientId) {
  try {
    const has = await env.DB.prepare("SELECT 1 FROM checklist WHERE client_id = ? AND LOWER(label) LIKE '%proof of%address%' LIMIT 1").bind(clientId).first();
    if (!has) await env.DB.prepare("INSERT INTO checklist (client_id, engagement_id, label, created_at) VALUES (?, NULL, ?, ?)").bind(clientId, "Proof of address from the last 3 months (utility bill, council tax, bank statement or residence certificate)", nowIso()).run();
  } catch (e) { console.log("address checklist", e && e.message); }
}
async function kycHave(env, clientId) {
  const r = (await env.DB.prepare("SELECT DISTINCT category FROM documents WHERE client_id = ? AND category IN ('kyc_id','kyc_address')").bind(clientId).all()).results.map(x => x.category);
  return { id: r.includes("kyc_id"), address: r.includes("kyc_address") };
}
// Automatic ID check switched off for a day when Didit refuses (e.g. out of credits): clients get the photo upload instead.
async function kycAutoOn(env) {
  if (!diditOn(env)) return false;
  try { return !(env.DOCS_KV && await env.DOCS_KV.get("didit_off")); } catch (e) { return true; }
}

async function signAgreement(env, request, s) {
  const b = await body(request);
  const e = await env.DB.prepare("SELECT * FROM engagements WHERE id = ? AND client_id = ?").bind(Number(b.engagement_id), s.client_id).first();
  if (!e) return bad("Agreement not found.", 404);
  if (e.status !== "sent") return bad("This agreement is already signed.");
  if (b.letter_hash && e.letter_hash && b.letter_hash !== e.letter_hash) return bad("This letter has just been updated by NextGen. Please reload the page, read the revised letter and sign again.");
  const name = cleanText(b.name, 120);
  if (name.length < 3) return bad("Type your full name to sign.");
  if (!b.agree) return bad("Please tick to confirm you agree.");
  await env.DB.prepare("UPDATE engagements SET status = 'signed', signed_name = ?, signed_at = ?, signed_ip = ?, signed_ua = ? WHERE id = ?")
    .bind(name, nowIso(), clientIp(request), cleanText(request.headers.get("user-agent"), 200), e.id).run();
  await audit(env, request, s.email, "agreement_signed", `#${e.id} ${e.service} by "${name}" hash=${e.letter_hash.slice(0, 16)}`);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Agreement signed: ${e.service}`, `${s.email} signed engagement #${e.id} (${e.service}) as "${name}".`);
  return json({ ok: true });
}

async function paidNotice(env, request, s, id) {
  const inv = await env.DB.prepare("SELECT * FROM invoices WHERE id = ? AND client_id = ?").bind(id, s.client_id).first();
  if (!inv || inv.status !== "unpaid") return bad("Invoice not found.", 404);
  const e = inv.engagement_id ? await env.DB.prepare("SELECT status FROM engagements WHERE id = ?").bind(inv.engagement_id).first() : null;
  if (e && e.status !== "signed") return bad("Please sign the agreement first.");
  await env.DB.prepare("UPDATE invoices SET client_says_paid_at = ? WHERE id = ?").bind(nowIso(), id).run();
  await audit(env, request, s.email, "client_says_paid", inv.number);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Client says paid: ${inv.number} (${gbp(inv.amount_pence)})`, `${s.email} says they have paid invoice ${inv.number} for ${gbp(inv.amount_pence)}. Check the bank and mark it paid: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  return json({ ok: true });
}

async function placeOrder(env, request, s) {
  if (!(await rateLimit(env, "order:" + s.client_id, 10, 24 * 60 * 60 * 1000))) return bad("You have placed a lot of orders today. Please message us instead.", 429);
  const b = await body(request);
  const service = cleanText(b.service, 120);
  const details = cleanText(b.details, 3000);
  if (!SERVICES.includes(service)) return bad("Please choose a service.");
  if (details.length < 5) return bad("Please tell us a little about what you need.");
  const now = nowIso();
  const r = await env.DB.prepare("INSERT INTO orders (client_id, service, details, status, created_at, updated_at) VALUES (?, ?, ?, 'New', ?, ?)")
    .bind(s.client_id, service, details, now, now).run();
  await audit(env, request, s.email, "order_placed", `#${r.meta.last_row_id} ${service}`);
  if (env.NOTIFY_EMAIL) {
    const c = await env.DB.prepare("SELECT name, company FROM clients WHERE id = ?").bind(s.client_id).first();
    await sendEmail(env, env.NOTIFY_EMAIL, `New portal order #${r.meta.last_row_id}: ${service}`,
      `Client: ${c.name}${c.company ? " (" + c.company + ")" : ""} <${s.email}>\nService: ${service}\n\n${details}\n\nOpen the admin page: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  }
  return json({ ok: true, id: r.meta.last_row_id });
}

// Client says "I have sent my documents": the work appears in their portal as "Under review" and staff are told.
async function submitDocuments(env, request, s) {
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(s.client_id).first();
  const eng = await env.DB.prepare("SELECT service, period, fee_pence FROM engagements WHERE client_id = ? AND status = 'signed' ORDER BY id DESC LIMIT 1").bind(c.id).first();
  const service = (eng && eng.service) || c.wanted_service || "Accountancy work";
  const period = (eng && eng.period) || null;
  const docs = await env.DB.prepare("SELECT COUNT(*) AS n FROM documents WHERE client_id = ? AND uploaded_by = 'client' AND category NOT LIKE 'kyc%' AND category != 'payment_proof'").bind(c.id).first();
  if (!docs.n) return bad("Please upload at least one document first.");
  const missing = await env.DB.prepare("SELECT label FROM checklist WHERE client_id = ? AND done_at IS NULL").bind(c.id).all();
  const now = nowIso(); const today = now.slice(0, 10);
  const open = await env.DB.prepare("SELECT id FROM services WHERE client_id = ? AND service = ? AND status NOT IN ('Completed','Submitted') ORDER BY id DESC LIMIT 1").bind(c.id, service).first();
  if (open) await env.DB.prepare("UPDATE services SET status = 'Under review', updated_at = ? WHERE id = ?").bind(now, open.id).run();
  else await env.DB.prepare("INSERT INTO services (client_id, service, period, notes, status, start_date, fee, created_at, updated_at) VALUES (?, ?, ?, ?, 'Under review', ?, ?, ?, ?)")
    .bind(c.id, service, period, "We are checking the documents you sent.", today, eng && eng.fee_pence ? gbp(eng.fee_pence) : null, now, now).run();
  await audit(env, request, s.email, "documents_submitted", `${service} ${docs.n} docs${missing.results.length ? ", missing: " + missing.results.map(x => x.label).join(", ") : ""}`.slice(0, 500));
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Documents submitted: ${c.name}`,
    `${c.name} <${c.email}> has submitted ${docs.n} document(s) for ${service}${period ? " (" + period + ")" : ""}.${missing.results.length ? "\n\nStill missing from the checklist: " + missing.results.map(x => x.label).join(", ") : "\n\nEverything on the checklist was uploaded."}\n\nThe work now shows to the client as "Under review". Update the status as you go: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  await sendEmail(env, c.email, "We have your documents", `Dear ${c.name},\n\nThank you, we have received your documents for ${service}. We are now reviewing them and will keep the status updated in your portal (Under review, In progress, Completed).\n\n${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nKind regards,\nNextGen Chartered Accountant`);
  return json({ ok: true });
}

// Client approves final documents (e.g. accounts or a tax return) before NextGen files them.
async function approveDocument(env, request, s, id) {
  await ensureDocExtras(env);
  const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ? AND client_id = ?").bind(id, s.client_id).first();
  if (!d || !d.needs_approval) return bad("Document not found.", 404);
  if (d.approved_at) return bad("You have already approved this document.");
  const b = await body(request);
  const name = cleanText(b.name, 120);
  if (name.length < 3) return bad("Type your full name to approve.");
  if (!b.agree) return bad("Please tick to confirm you have checked it.");
  const reply = cleanText(b.reply, 3000) || null;
  if (d.note && d.category === "draft" && !reply) return bad("Please answer our questions in the box before you approve.");
  await env.DB.prepare("UPDATE documents SET approved_at = ?, approved_name = ?, client_reply = COALESCE(?, client_reply), replied_at = ?, change_requested = 0 WHERE id = ?").bind(nowIso(), name, reply, nowIso(), id).run();
  await audit(env, request, s.email, "document_approved", `#${id} ${d.title} by "${name}" ${clientIp(request)}`);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Approved by client: ${d.title}`, `${s.email} approved "${d.title}" as "${name}". You can now file it.${reply ? "\n\nTheir answers / comments:\n" + reply : ""}\n\n${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  return json({ ok: true });
}

// Client is not ready to approve a draft: they say what needs changing (or answer questions first).
async function requestChanges(env, request, s, id) {
  await ensureDocExtras(env);
  const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ? AND client_id = ?").bind(id, s.client_id).first();
  if (!d || !d.needs_approval) return bad("Document not found.", 404);
  if (d.approved_at) return bad("You have already approved this document.");
  const reply = cleanText((await body(request)).reply, 3000);
  if (reply.length < 5) return bad("Please tell us what needs changing.");
  if (!(await rateLimit(env, "chg:" + s.client_id, 10, 60 * 60 * 1000))) return bad("Too many messages. Please try again later.", 429);
  await env.DB.prepare("UPDATE documents SET client_reply = ?, replied_at = ?, change_requested = 1 WHERE id = ?").bind(reply, nowIso(), id).run();
  await audit(env, request, s.email, "document_changes_requested", `#${id} ${d.title}`);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Changes requested: ${d.title}`, `${s.email} has NOT approved "${d.title}" and wrote:\n\n${reply}\n\nUpload a new draft when ready: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  return json({ ok: true });
}

async function upload(env, request, s, context) {
  files(env);
  // no practical limit for clients; the cap only stops a runaway script
  if (!(await rateLimit(env, "up:" + s.client_id, 1000, 24 * 60 * 60 * 1000))) return bad("Too many uploads in one day. Please message us.", 429);
  const len = Number(request.headers.get("content-length") || 0);
  if (len > 21 * 1024 * 1024) return bad("Files must be 20 MB or smaller.", 413);
  const form = await request.formData();
  const file = form.get("file");
  const chk = checkUpload(file, { allowZip: true });
  if (chk.error) return bad(chk.error);
  if (!(await sniffOk(file, chk.ext))) return bad(chk.ext === "zip" ? "This ZIP can only hold documents (PDF, photos, Excel, Word, CSV, TXT). Please take out any other files and try again." : "This file does not look like a real " + chk.ext.toUpperCase() + " file.");
  const other = form.get("other") === "1", letter = form.get("hmrc_letter") === "1";
  const what = letter ? ("HMRC letter: " + cleanText(form.get("title"), 100)).replace(/: $/, "") : cleanText(form.get("title"), 120);
  if (!form.get("checklist_id") && what.length < 3) return bad("Please write what this document is, e.g. 'Mortgage statement 2025'.");
  const title = other ? "Other: " + what : (what || chk.name);
  let serviceId = Number(form.get("service_id")) || null;
  if (serviceId) {
    const own = await env.DB.prepare("SELECT id FROM services WHERE id = ? AND client_id = ?").bind(serviceId, s.client_id).first();
    if (!own) serviceId = null;
  }
  const itemId = Number(form.get("checklist_id")) || null;
  // the same file twice (even renamed) is refused; for a checklist item the copy we already have is used instead
  await ensureSchema(env);
  const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map(b => b.toString(16).padStart(2, "0")).join("");
  const dup = await env.DB.prepare("SELECT id, title, filename, created_at FROM documents WHERE client_id = ? AND uploaded_by <> 'firm' AND (sha256 = ? OR (sha256 IS NULL AND size = ? AND filename = ?)) ORDER BY id LIMIT 1")
    .bind(s.client_id, hash, file.size, chk.name).first();
  if (dup) {
    if (itemId) {
      const r = await env.DB.prepare("UPDATE checklist SET document_id = ?, done_at = ? WHERE id = ? AND client_id = ? AND done_at IS NULL").bind(dup.id, nowIso(), itemId, s.client_id).run();
      if (r.meta && r.meta.changes) return json({ ok: true, duplicate: true });
    }
    const when = new Date(dup.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
    return bad(`"${chk.name}" is already in your documents (sent ${when}${dup.title && dup.title !== dup.filename ? " as \u201c" + dup.title.replace(/^Other: /, "") + "\u201d" : ""}), so we have not saved it twice.`, 409);
  }
  const docId = await storeUpload(env, request, { clientId: s.client_id, file, chk, title, serviceId, category: letter ? "hmrc_letter" : undefined, by: "client" });
  await env.DB.prepare("UPDATE documents SET sha256 = ? WHERE id = ?").bind(hash, docId).run();
  if (itemId) await env.DB.prepare("UPDATE checklist SET document_id = ?, done_at = ? WHERE id = ? AND client_id = ?").bind(docId, nowIso(), itemId, s.client_id).run();
  await audit(env, request, s.email, "client_upload", `#${docId} ${chk.name}`);
  // uploads: phone/app notification only, no email (one email per file was too many)
  const who = await env.DB.prepare("SELECT name FROM clients WHERE id = ?").bind(s.client_id).first();
  await pushToStaff(env, { title: `${(who && who.name) || s.email} ${letter ? "sent an HMRC letter" : "uploaded a file"}`, body: `${title}${chk.name && chk.name !== title ? " – " + chk.name : ""}`.slice(0, 150), url: "/portal-admin" });
  // AI suggests what the file is, for staff only; runs after the reply so the client never waits
  if (!itemId && context && context.waitUntil) context.waitUntil(readDoc(env, docId, { auto: true }).catch(e => console.log("auto read", e && e.message)));
  return json({ ok: true });
}

async function download(env, request, s, id) {
  // The client_id check is what stops one client opening another client's file.
  const d = await env.DB.prepare("SELECT * FROM documents WHERE id = ? AND client_id = ?").bind(id, s.client_id).first();
  if (!d) return bad("Not found.", 404);
  const obj = await files(env).get(d.r2_key);
  if (!obj) return bad("File missing. Please contact us.", 404);
  await audit(env, request, s.email, "client_download", `#${id} ${d.filename}`);
  return downloadResponse(obj, d.filename, d.content_type);
}

// Starts a Stripe Checkout payment for one invoice. Amount comes from our database, never from the browser.
async function checkout(env, request, s, id) {
  if (!env.STRIPE_SECRET_KEY) return bad("Card payments are not switched on yet. Please message us.");
  if (!(await rateLimit(env, "checkout:" + s.client_id, 20, 60 * 60 * 1000))) return bad("Too many attempts. Please try again later.", 429);
  const inv = await env.DB.prepare("SELECT * FROM invoices WHERE id = ? AND client_id = ?").bind(id, s.client_id).first();
  if (!inv || inv.status !== "unpaid") return bad("This invoice is not open for payment.", 404);
  const e = inv.engagement_id ? await env.DB.prepare("SELECT status FROM engagements WHERE id = ?").bind(inv.engagement_id).first() : null;
  if (e && e.status !== "signed") return bad("Please sign the agreement first.");
  const asked = (await body(request)).kind;
  const kind = asked === "dd" ? "dd" : "card";
  // Stripe's processing cost is added as its own line on every Stripe payment (0% in Settings switches it off). Bank transfer is free.
  const st = await getSettings(env);
  const fee = kind === "dd" ? ddFee(st, inv.amount_pence) : bizCardFee(st, inv.amount_pence);
  if (kind === "dd" && env.STRIPE_BACS !== "1") return bad("Direct Debit is not available yet.");
  const origin = new URL(request.url).origin;
  const params = {
    mode: "payment",
    customer_email: s.email,
    client_reference_id: String(inv.id),
    // Stripe replaced payment_method_types with allowed_payment_method_types on Checkout Sessions.
    allowed_payment_method_types: kind === "dd" ? ["bacs_debit"] : ["card"],
    line_items: [{ quantity: 1, price_data: { currency: "gbp", unit_amount: inv.amount_pence, product_data: { name: `${inv.number}: ${inv.description}`.slice(0, 250) } } }],
    metadata: { invoice_id: String(inv.id), invoice_number: inv.number, surcharge_pence: String(fee) },
    payment_intent_data: { description: `NextGen invoice ${inv.number}`, metadata: { invoice_id: String(inv.id), invoice_number: inv.number, surcharge_pence: String(fee) } },
    success_url: `${origin}/portal?paid=${inv.id}`,
    cancel_url: `${origin}/portal?unpaid=${inv.id}`, // back without paying: the portal says so and offers to try again
    expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
  };
  if (fee) params.line_items.push({ quantity: 1, price_data: { currency: "gbp", unit_amount: fee, product_data: { name: kind === "dd" ? "Direct Debit processing fee" : "Card processing fee" } } });
  if (kind === "card") params.payment_method_options = { card: { request_three_d_secure: "automatic" } };
  // the page this client already has open is used again; a second one could be paid too
  const again = await reuseOrClose(env, inv.id, kind, inv.amount_pence + fee);
  if (again) return json({ url: again });
  let session;
  try { session = await stripePost(env, "checkout/sessions", params); await keepSession(env, inv.id, kind, inv.amount_pence + fee, session); }
  catch (e) {
    await audit(env, request, s.email, "stripe_checkout_failed", `${inv.number} ${kind} ${String(e && e.message || e).replace(/[sr]k_[A-Za-z0-9_*.]+/g, "[key]").slice(0, 300)}`);
    return bad("The payment page could not open just now. Please try again in a few minutes, or email info@nextgenca.co.uk.", 400);
  }
  await audit(env, request, s.email, "stripe_checkout_started", `${inv.number} ${kind}${fee ? " fee " + gbp(fee) : ""} ${session.id}`);
  return json({ url: session.url });
}

// ---------- automatic ID check (Didit) ----------
async function kycStart(env, request, s) {
  if (!(await kycAutoOn(env))) return json({ error: "Please upload a photo of your ID below instead.", fallback: true }, 400);
  if (!(await rateLimit(env, "kycstart:" + s.client_id, 6, 24 * 60 * 60 * 1000))) return bad("Too many attempts today. Please upload photos instead.", 429);
  const c = await env.DB.prepare("SELECT * FROM clients WHERE id = ?").bind(s.client_id).first();
  if (c.stage !== "kyc") return bad("Your ID has already been received.");
  await ensureQuoteTables(env); await ensureKycTable(env); await ensureOnboarding(env);
  const notReady = await confirmReady(env, request, s.email, await acceptedQuoteFor(env, c.id, c.email), !!(await body(request)).ready);
  if (notReady) return bad(notReady);
  // Never pay for the same check twice: one that already passed is used again, and one the client has not finished is opened again.
  const last = await env.DB.prepare("SELECT * FROM kyc_checks WHERE client_id = ? AND provider = 'didit' ORDER BY id DESC LIMIT 1").bind(c.id).first();
  if (last && last.status === "Approved") {
    await diditApply(env, request, last.session_id, "Approved", null, "earlier-check");
    return json({ done: true });
  }
  if (last && last.url && ["Not Started", "In Progress"].includes(last.status) && Date.now() - Date.parse(last.created_at) < 24 * 3600 * 1000) return json({ url: last.url });
  let url;
  try { url = await diditStart(env, c, new URL(request.url).origin); try { await env.DB.prepare("UPDATE kyc_checks SET url = ? WHERE id = (SELECT MAX(id) FROM kyc_checks WHERE client_id = ?)").bind(url, c.id).run(); } catch (e) {} }
  catch (e) {
    const why = String(e && e.message || e);
    await audit(env, request, s.email, "kyc_auto_failed", why.slice(0, 400));
    // Didit out of credits or the key refused: stop offering it for a day and tell the firm once.
    // Anything else (Didit down, no answer): photo upload for an hour, then try again. The firm is told either way.
    if (env.DOCS_KV) {
      try {
        if (!(await env.DOCS_KV.get("didit_off"))) {
          await env.DOCS_KV.put("didit_off", /credit|top up/i.test(why) ? "credit" : "1", { expirationTtl: /credit|top up|40[123]/i.test(why) ? 24 * 3600 : 3600 });
          await diditAlert(env, "down", true, why.slice(0, 300));
        }
      } catch (x) {}
    }
    return json({ error: "Please upload a photo of your ID below instead.", fallback: true }, 400);
  }
  await audit(env, request, s.email, "kyc_auto_started", "didit");
  try { await diditAlert(env, "down", false, ""); } catch (e) { /* only a notice */ }
  return json({ url });
}
// Called when the client returns from Didit: asks Didit for the result in case the webhook has not arrived yet.
async function kycSync(env, request, s) {
  if (!diditOn(env)) return json({ stage: null });
  await ensureKycTable(env);
  const k = await env.DB.prepare("SELECT * FROM kyc_checks WHERE client_id = ? ORDER BY id DESC LIMIT 1").bind(s.client_id).first();
  if (k) {
    const d = await diditDecision(env, k.session_id);
    if (d && d.status) await diditApply(env, request, k.session_id, d.status, d, "didit-sync");
  }
  const c = await env.DB.prepare("SELECT stage FROM clients WHERE id = ?").bind(s.client_id).first();
  return json({ stage: c.stage, check: k ? (await env.DB.prepare("SELECT status FROM kyc_checks WHERE id = ?").bind(k.id).first()).status : null });
}

// ---------- quotes (link from the quote email; no login needed to view) ----------
async function findQuote(env, token) {
  await ensureQuoteTables(env); await expireQuotes(env);
  const h = await hmac(env, "q:" + token);
  return (await env.DB.prepare("SELECT * FROM quotes WHERE token_hash = ?").bind(h).first())
    || (await env.DB.prepare("SELECT q.* FROM quote_tokens t JOIN quotes q ON q.id = t.quote_id WHERE t.token_hash = ?").bind(h).first());
}
function publicQuote(q) {
  return { number: q.number, name: q.name, email: q.email, service: q.service, period: q.period, scope: q.scope,
    fee: gbp(q.fee_pence), status: q.status, valid_until: q.valid_until, paid: !!q.prepaid, invite: q.kind === "invite", noId: !!q.no_kyc, withLetter: !!q.with_letter, deliverDays: q.deliver_days || null,
    lines: (() => { try { return JSON.parse(q.lines || "[]").map(l => ({ label: l.label, amount: gbp(l.pence) })); } catch (e) { return []; } })() };
}
async function viewQuote(env, request, token) {
  if (!(await rateLimit(env, "qview:" + clientIp(request), 60, 60 * 60 * 1000))) return bad("Too many requests.", 429);
  const q = await findQuote(env, token);
  if (!q) return bad("This quote link is not valid. Please ask us for a new one.", 404);
  if (q.status === "sent") {
    await env.DB.prepare("UPDATE quotes SET status = 'viewed', viewed_at = ? WHERE id = ? AND status = 'sent'").bind(nowIso(), q.id).run();
    await quoteEvent(env, q.id, "viewed", clientIp(request));
    q.status = "viewed";
  }
  await letterAlways(env, q);
  const out = { quote: publicQuote(q) };
  // came back to an accepted quote without having chosen a password: the page offers an email code instead of the password box
  if (["accepted", "invoiced"].includes(q.status)) {
    let has = null; try { has = await env.DB.prepare("SELECT 1 FROM client_auth a JOIN clients c ON c.id = a.client_id WHERE c.email = ? AND a.enabled = 1").bind(q.email).first(); } catch (e) {}
    out.quote.needsPassword = !has;
  }
  if (q.with_letter && ["sent", "viewed"].includes(q.status)) out.letter = await quoteLetter(env, q);
  return json(out);
}
// the letter shown with a quote is dated the day the quote was sent, so the text the client reads is the text they sign
// shorter onboarding: every quote with a fee is accepted and signed on one screen
async function letterAlways(env, q) {
  if (!q.with_letter && q.kind !== "invite" && ["sent", "viewed"].includes(q.status) && onboardingV2(await getSettings(env))) {
    await env.DB.prepare("UPDATE quotes SET with_letter = 1 WHERE id = ?").bind(q.id).run(); q.with_letter = 1;
  }
}
async function quoteLetter(env, q) {
  // conditional until the checks are done; a client who has already passed them, or needs none, gets the plain letter
  const c = await env.DB.prepare("SELECT stage, id_skipped FROM clients WHERE email = ?").bind(q.email).first();
  const checked = q.no_kyc || (c && c.stage === "active" && !c.id_skipped);
  const text = await letterText(env, q);
  return checked ? text : withCondition(text, await getSettings(env));
}
async function letterText(env, q) {
  return letterFor(env, { name: q.name, company: q.company, service: q.service, period: q.period, scope: q.scope, pence: q.fee_pence, date: q.created_at });
}
async function acceptQuote(env, request, token) {
  if (!(await rateLimit(env, "qaccept:" + clientIp(request), 10, 60 * 60 * 1000))) return bad("Too many attempts. Please try later.", 429);
  const b = await body(request);
  if (!b.consent) return bad("Please tick the box to agree to our privacy notice.");
  const q = await findQuote(env, token);
  if (!q) return bad("This quote link is not valid. Please ask us for a new one.", 404);
  const wasOpen = q.status === "sent" || q.status === "viewed";
  if (!["sent", "viewed", "accepted"].includes(q.status)) {
    const why = { expired: "This quote has expired.", withdrawn: "This quote was withdrawn.", replaced: "A newer quote has been sent to you. Please use the latest email.", invoiced: "This quote has already been accepted. Please log in to your portal." };
    return bad((why[q.status] || "This quote is no longer open.") + " Contact us if you need help.", 410);
  }
  await letterAlways(env, q);
  const ip = clientIp(request);
  let signedLetter = null;
  if (q.with_letter && q.status !== "accepted") {
    const name = cleanText(b.letter_name, 120);
    if (!b.letter_agree) return bad("Please tick to confirm you have read and agree to the engagement letter.");
    if (name.length < 3) return bad("Type your full name to sign the engagement letter.");
    signedLetter = { text: await quoteLetter(env, q), name };
  }
  let c = await env.DB.prepare("SELECT * FROM clients WHERE email = ?").bind(q.email).first();
  if (c && (!c.active || c.stage === "rejected")) return bad("Please contact us to continue.", 403);
  if (!c) {
    await env.DB.prepare("INSERT INTO clients (email, name, company, phone, active, stage, wanted_service, signup_note, created_at) VALUES (?, ?, ?, ?, 1, 'kyc', ?, ?, ?)")
      .bind(q.email, q.name, q.company, q.phone, q.service, `Accepted quote ${q.number}`, nowIso()).run();
    c = await env.DB.prepare("SELECT * FROM clients WHERE email = ?").bind(q.email).first();
    await audit(env, request, q.email, "signup_from_quote", q.number);
    if (b.ref) await linkReferral(env, request, c.id, b.ref, "quote " + q.number);
  } else if (b.ref && /^Client file opened for documents/.test(c.signup_note || "")) {
    // the client file was opened early for an upload link: still credit whoever referred them
    try { await linkReferral(env, request, c.id, b.ref, "quote " + q.number); } catch (e) {}
  }
  if (q.status !== "accepted") {
    await env.DB.prepare("UPDATE quotes SET status = 'accepted', accepted_at = ?, accepted_ip = ?, client_id = ? WHERE id = ?").bind(nowIso(), ip, c.id, q.id).run();
    // documents someone else already sent for this quote through an upload link join the client's documents
    try { const { moveLinkUploads } = await import("../../_shared/upload-links.js"); await moveLinkUploads(env, q.id, c.id); } catch (e) { console.log("link uploads", e && e.message); }
    if (signedLetter) {
      await env.DB.prepare("UPDATE quotes SET letter_text = ?, letter_name = ?, letter_signed_at = ?, letter_ip = ?, letter_ua = ? WHERE id = ?").bind(signedLetter.text, signedLetter.name, nowIso(), ip, cleanText(request.headers.get("user-agent"), 200), q.id).run();
      await quoteEvent(env, q.id, "letter_signed", `"${signedLetter.name}" ${ip}`);
      await audit(env, request, q.email, "agreement_signed_with_quote", `${q.number} ${q.service} by "${signedLetter.name}"`);
    }
    await quoteEvent(env, q.id, "accepted", `${ip} ${cleanText(request.headers.get("user-agent"), 120)}`);
    await audit(env, request, q.email, "quote_accepted", q.number);
    // A client who was let in without an ID check must do it before any work that needs one.
    if (c.stage === "active" && c.id_skipped && !q.no_kyc) {
      await env.DB.prepare("UPDATE clients SET stage = 'kyc' WHERE id = ?").bind(c.id).run(); c.stage = "kyc";
      await audit(env, request, q.email, "id_check_now_required", q.number);
    }
    // Staff chose "no ID check" for this quote: skip that step and issue the agreement + invoice now.
    if (q.no_kyc && c.stage === "kyc") {
      await env.DB.prepare("UPDATE clients SET id_skipped = 1 WHERE id = ?").bind(c.id).run();
      await quoteEvent(env, q.id, "id_check_skipped", `chosen by ${q.created_by}`);
      await audit(env, request, q.created_by, "id_check_skipped", `client#${c.id} ${q.number} ${q.service}`);
      const fresh = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(q.id).first();
      await invoiceFromQuote(env, request, c, fresh, "client-accepted-quote", false);
    } else
    // Existing, already verified client: no ID check needed, issue the agreement + invoice straight away
    if (c.stage === "active") {
      const fresh = await env.DB.prepare("SELECT * FROM quotes WHERE id = ?").bind(q.id).first();
      await invoiceFromQuote(env, request, c, fresh, "client-accepted-quote", false);
    } else if (env.NOTIFY_EMAIL) {
      await sendEmail(env, env.NOTIFY_EMAIL, q.kind === "invite" ? `Invite opened: ${q.number}` : `Quote accepted: ${q.number}`, q.kind === "invite" ? `${q.name} <${q.email}> started their portal set-up (${q.number}, ${q.service}). Their portal opens automatically once the ID check passes.` : `${q.name} <${q.email}> accepted quote ${q.number} (${q.service}, ${gbp(q.fee_pence)}). The agreement and invoice will be sent automatically once their ID check passes.`);
    }
  }
  // Next: log in. Clients with a password + authenticator use those; others get a one-time code by email.
  let secured = null;
  try { secured = await env.DB.prepare("SELECT enabled FROM client_auth WHERE client_id = ? AND enabled = 1").bind(c.id).first(); } catch (e) {}
  if (secured) return json({ ok: true, email: q.email, next: "password", message: (q.kind === "invite" ? "Thank you." : "Thank you, your quote is accepted.") + " Log in with your password to continue." });
  // The quote link was emailed to this address, so on accepting it the client goes straight into the portal
  // (no code to fetch from the mail app). Only at acceptance or within 24 hours of it; after that, normal login.
  const acceptedAt = q.accepted_at ? Date.parse(q.accepted_at) : 0;
  if (!isAdminEmail(env, q.email) && c.active !== 0 && (wasOpen || (acceptedAt && Date.now() - acceptedAt < 24 * 3600 * 1000))) {
    const token = await createSession(env, request, q.email, "client", c.id);
    await audit(env, request, q.email, "login_from_quote", q.number);
    return json({ ok: true, email: q.email, signedIn: true }, 200, { "set-cookie": sessionCookie(token, Math.floor(SESSION_MAX_MS / 1000)) });
  }
  const res = await loginRequest(env, request, q.email);
  if (res.status !== 200) return res;
  return json({ ok: true, email: q.email, message: "Thank you. We have emailed a 6-digit code to " + q.email + " to open your portal. If you already set a password, log in with it instead." });
}

// Client says they already paid and attaches a screenshot or PDF of the payment.
async function paymentProof(env, request, s, id) {
  files(env);
  if (!(await rateLimit(env, "proof:" + s.client_id, 10, 24 * 60 * 60 * 1000))) return bad("Too many uploads today.", 429);
  const inv = await env.DB.prepare("SELECT * FROM invoices WHERE id = ? AND client_id = ?").bind(id, s.client_id).first();
  if (!inv || inv.status !== "unpaid") return bad("This invoice is not open.", 404);
  const e = inv.engagement_id ? await env.DB.prepare("SELECT status FROM engagements WHERE id = ?").bind(inv.engagement_id).first() : null;
  if (e && e.status !== "signed") return bad("Please sign the agreement first.");
  const form = await request.formData();
  const file = form.get("file");
  const chk = checkUpload(file);
  if (chk.error) return bad(chk.error);
  if (!(await sniffOk(file, chk.ext))) return bad("This file does not look like a real photo or PDF.");
  const docId = await storeUpload(env, request, { clientId: s.client_id, file, chk, title: "Proof of payment " + inv.number, category: "payment_proof", by: "client" });
  await env.DB.prepare("UPDATE invoices SET client_says_paid_at = COALESCE(client_says_paid_at, ?) WHERE id = ?").bind(nowIso(), id).run();
  await audit(env, request, s.email, "payment_proof_uploaded", `${inv.number} doc#${docId}`);
  if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Proof of payment: ${inv.number} (${gbp(inv.amount_pence)})`,
    `${s.email} uploaded proof of payment for ${inv.number} (${gbp(inv.amount_pence)}) and has moved on to uploading documents.\n\nCheck your bank and mark the invoice paid: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  return json({ ok: true });
}


async function pushSubscribe(env, request, s) {
  await ensurePushSchema(env);
  const b = await body(request);
  const sub = b.subscription || {};
  const endpoint = cleanText(sub.endpoint, 1000), p256dh = cleanText(sub.keys && sub.keys.p256dh, 200), auth = cleanText(sub.keys && sub.keys.auth, 100);
  // only the real push services of the browser makers
  let host = "";
  try { host = new URL(endpoint).hostname; } catch (e) {}
  if (!/^https:/.test(endpoint) || !/(\.push\.apple\.com|fcm\.googleapis\.com|\.mozilla\.com|\.notify\.windows\.com|push\.services\.mozilla\.com|android\.googleapis\.com)$/.test(host)) return bad("This browser's notifications are not supported.");
  if (!p256dh || !auth) return bad("Notifications could not be turned on. Please try again.");
  if (!(await rateLimit(env, "pushsub:" + s.client_id, 20, 24 * 60 * 60 * 1000))) return bad("Too many attempts today.", 429);
  await env.DB.prepare(`INSERT INTO push_subs (client_id, endpoint, p256dh, auth, ua, created_at) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint) DO UPDATE SET client_id = excluded.client_id, p256dh = excluded.p256dh, auth = excluded.auth, fails = 0`)
    .bind(s.client_id, endpoint, p256dh, auth, cleanText(request.headers.get("user-agent"), 200), nowIso()).run();
  await audit(env, request, s.email, "push_on", host);
  return json({ ok: true });
}
