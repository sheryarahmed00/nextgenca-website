// Staff side of the partner portal.
//   GET    /api/admin/partners                     list with balance and case counts (+ meta)
//   POST   /api/admin/partners                     { name, email }  create and email the registration link
//   GET    /api/admin/partners/:id                 everything about one partner
//   POST   /api/admin/partners/:id/activate | suspend | resend
//   POST   /api/admin/partners/:id/users           { email }   another person at the partner who may log in
//   PUT    /api/admin/partners/:id/prices          { prices: { sole_trader: { fee: "35", gov: "0", on: true }, ... } }
//   POST   /api/admin/partners/:id/topup           { amount, note }   money received (bank transfer); starts waiting cases
//   GET    /api/admin/partners/docs/:docId         download a partner's verification document
//   PUT    /api/admin/partners/cases/:id           { status, note, result }
//   POST   /api/admin/partners/cases/:id/docs      multipart { title, file }  a document for the partner (they are emailed)
//   DELETE /api/admin/partners/cases/docs/:docId   remove a document sent by mistake
//   POST   /api/admin/partners/cases/:id/refund    fee back to the balance (once)
import { json, bad, ensureSchema, sameOrigin, getSession, audit, cleanEmail, cleanText, nowIso, gbp, parsePence, sendEmail, files, downloadResponse, isAdminEmail, checkUpload, sniffOk, randomToken } from "../../../_shared/portal.js";
import {
  ensurePartnerSchema, pricesOf, balanceOf, creditTopup, syncCases, publicCase, caseRef, caseEvent, tellPartner, partnerEmails, planOf, billingOf, chargeAt, postCharge, postFixedFee, startWaiting, PLANS, BILLING,
  PARTNER_SERVICES, CASE_STATUSES,
} from "../../../_shared/partners.js";

const site = env => env.SITE_URL || "https://nextgenca.co.uk";
// plan + payment terms from a form
function terms(b) {
  const plan = PLANS[b.plan] ? b.plan : "whitelabel", billing = BILLING[b.billing] ? b.billing : "prepaid";
  const money = v => (v === "" || v == null || Number(v) === 0 ? 0 : parsePence(v));
  const fixed = money(b.fixed_fee), limit = money(b.credit_limit);
  if (fixed == null || limit == null) return { error: "Check the amounts." };
  if (billing === "fixed" && !fixed) return { error: "Enter the fixed monthly fee." };
  return { plan, billing, fixed: billing === "fixed" ? fixed : 0, limit: ["weekly", "monthly"].includes(billing) ? limit : 0 };
}
async function invite(env, p, to) {
  await sendEmail(env, to, "Register your firm on the NextGen partner portal",
    `Hello,\n\nThank you for partnering with NextGen Chartered Accountant. Your partner account for ${p.name} is ready to set up.\n\nOpen the partner portal:\n${site(env)}/partner\n\nThe first time, press \"First time here? Email me a code\", enter this email address and type the 6-digit code we send you. You then choose a password and use that from then on.\n\nIt takes about 10 minutes, in three steps:\n1. Company details: your registered company information\n2. Verification: upload your company registration certificate and a director's photo ID\n3. Agreement: read and sign the partnership agreement online\n\nWe then check the details and activate your account. After that you can top up your balance, submit applicants and follow every case in the portal.\n\nKind regards,\nSheryar Ahmed ACA FCCA\nNextGen Chartered Accountant`);
}

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env); await ensurePartnerSchema(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);
    if (s.role !== "admin") return bad("Not allowed.", 403);
    const sub = params.sub || [];
    const route = sub.join("/");
    const m = request.method;
    let b = {};
    if ((m === "POST" || m === "PUT") && !/^cases\/\d+\/docs$/.test(route)) { try { b = await request.json(); } catch {} }
    let x;

    if (route === "" && m === "GET") {
      await syncCases(env);
      const r = await env.DB.prepare(`SELECT p.*, (SELECT COALESCE(SUM(amount_pence), 0) FROM partner_ledger l WHERE l.partner_id = p.id) AS balance,
        (SELECT COUNT(*) FROM partner_cases c WHERE c.partner_id = p.id) AS cases,
        (SELECT COUNT(*) FROM partner_cases c WHERE c.partner_id = p.id AND c.status = 'Completed') AS completed,
        (SELECT COUNT(*) FROM partner_cases c WHERE c.partner_id = p.id AND c.status NOT IN ('Completed', 'Cancelled', 'Waiting for payment')) AS open_cases
        FROM partners p ORDER BY p.id DESC`).all();
      const todo = await env.DB.prepare(`SELECT c.*, p.name AS partner_name FROM partner_cases c JOIN partners p ON p.id = c.partner_id
        WHERE c.status NOT IN ('Completed', 'Cancelled') ORDER BY CASE WHEN c.status = 'ID verified' OR (c.status = 'Submitted' AND c.applicant_email = '') THEN 0 WHEN c.status IN ('In progress', 'Ready for review', 'Registration submitted') THEN 1 WHEN c.status IN ('On hold', 'Query') THEN 2 ELSE 3 END, COALESCE(c.due_date, '9999'), c.id`).all();
      // documents already sent on the open cases, so the case window lists them
      const qids = todo.results.map(c => c.id);
      const qdocs = qids.length ? (await env.DB.prepare(`SELECT id, case_id, title, filename, size, uploaded_at, uploaded_by FROM partner_case_docs WHERE case_id IN (${qids.map(() => "?").join(",")}) ORDER BY id`).bind(...qids).all()).results : [];
      return json({
        items: r.results.map(p => ({ plan: planOf(p), billing: billingOf(p), id: p.id, name: p.name, email: p.email, status: p.status, legal_name: p.legal_name, country: p.country, signed_at: p.signed_at, balance: p.balance, cases: p.cases, completed: p.completed, open_cases: p.open_cases, created_at: p.created_at })),
        queue: todo.results.map(c => ({ ...publicCase(c), partner_id: c.partner_id, partner_name: c.partner_name, docs: qdocs.filter(d => d.case_id === c.id) })),
        services: PARTNER_SERVICES, caseStatuses: CASE_STATUSES, plans: PLANS, billings: BILLING,
      });
    }

    if (route === "" && m === "POST") {
      const name = cleanText(b.name, 120), email = cleanEmail(b.email);
      if (!name) return bad("Enter the partner's name.");
      if (!email) return bad("Enter a valid email address.");
      if (isAdminEmail(env, email)) return bad("That is a staff email.");
      if (await env.DB.prepare("SELECT 1 FROM partner_users WHERE email = ?").bind(email).first()) return bad("This email already belongs to a partner.");
      if (await env.DB.prepare("SELECT 1 FROM clients WHERE email = ?").bind(email).first()) return bad("This email is already a client login. Use a different email for the partner account.");
      const t = terms(b); if (t.error) return bad(t.error);
      const now = nowIso();
      const r = await env.DB.prepare("INSERT INTO partners (name, email, status, created_by, created_at, updated_at, plan, billing, fixed_fee_pence, credit_limit_pence) VALUES (?, ?, 'invited', ?, ?, ?, ?, ?, ?, ?)").bind(name, email, s.email, now, now, t.plan, t.billing, t.fixed, t.limit).run();
      const id = r.meta.last_row_id;
      await env.DB.prepare("INSERT INTO partner_users (email, partner_id, created_at) VALUES (?, ?, ?)").bind(email, id, now).run();
      await invite(env, { name }, email);
      await audit(env, request, s.email, "partner_created", `partner#${id} ${name} ${email}`);
      return json({ ok: true, id });
    }

    if ((x = route.match(/^docs\/(\d+)$/)) && m === "GET") {
      const d = await env.DB.prepare("SELECT * FROM partner_docs WHERE id = ?").bind(Number(x[1])).first();
      if (!d) return bad("Not found.", 404);
      const body = await files(env).get(d.storage_key);
      if (!body) return bad("File not found.", 404);
      await audit(env, request, s.email, "partner_doc_downloaded", `partner#${d.partner_id} ${d.filename}`);
      return downloadResponse(body, d.filename, d.content_type);
    }

    if ((x = route.match(/^cases\/(\d+)$/)) && m === "PUT") {
      const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ?").bind(Number(x[1])).first();
      if (!c) return bad("Not found.", 404);
      const status = CASE_STATUSES.includes(b.status) ? b.status : null;
      if (!status) return bad("Choose a status.");
      if (!c.started_at && !["Waiting for payment", "Cancelled"].includes(status)) return bad("This job has not started yet. It starts by itself when the partner's balance (or credit limit) covers it.");
      const pp = await env.DB.prepare("SELECT * FROM partners WHERE id = ?").bind(c.partner_id).first();
      // the fee can be set or corrected until it has been put on the account (e.g. "Other work", priced per job)
      if (b.fee !== undefined && b.fee !== "" && !c.charged) {
        const fee = Number(b.fee) === 0 ? 0 : parsePence(b.fee);
        if (fee == null) return bad("Check the fee.");
        if (fee !== c.fee_pence) { await env.DB.prepare("UPDATE partner_cases SET fee_pence = ? WHERE id = ?").bind(fee, c.id).run(); await caseEvent(env, c.id, c.status, "Fee set to " + gbp(fee), s.email); c.fee_pence = fee; }
      }
      if (status === "Completed" && !c.charged && chargeAt(pp) === "completion") await postCharge(env, pp, c, s.email);
      const note = cleanText(b.note, 500) || null, result = cleanText(b.result, 300) || null;
      if (status === "On hold" && !note) return bad("Write the reason for the hold (the partner sees it).");
      const now = nowIso();
      await env.DB.prepare("UPDATE partner_cases SET status = ?, status_note = ?, result = COALESCE(?, result), completed_at = CASE WHEN ? = 'Completed' THEN ? ELSE completed_at END, updated_at = ? WHERE id = ?")
        .bind(status, note, result, status, now, now, c.id).run();
      if (status !== c.status || note) {
        await caseEvent(env, c.id, status, note, s.email);
        if (status !== c.status) await tellPartner(env, c.partner_id, `${caseRef(c.id)}: ${status}`,
          `${c.applicant_email ? "Case" : "Job"} ${caseRef(c.id)} (${PARTNER_SERVICES[c.service].label}, ${c.applicant_name}) is now: ${status}.${note ? "\n\nNote: " + note : ""}${result ? "\n\nResult: " + result : ""}\n\nSee all your cases: ${site(env)}/partner\n\nNextGen Chartered Accountant`);
      }
      await audit(env, request, s.email, "partner_case_updated", `${caseRef(c.id)} ${status}`);
      return json({ ok: true });
    }

    // a document for the partner on one case (certificate of incorporation, HMRC confirmation, ...)
    // the applicant's checklist (what we still need from them), from their client record
    if ((x = route.match(/^cases\/(\d+)\/checklist$/)) && m === "GET") {
      const c = await env.DB.prepare("SELECT applicant_email, applicant_name FROM partner_cases WHERE id = ?").bind(Number(x[1])).first();
      if (!c) return bad("Case not found.", 404);
      const cl = c.applicant_email ? await env.DB.prepare("SELECT id, name, email FROM clients WHERE LOWER(email) = LOWER(?)").bind(c.applicant_email).first() : null;
      if (!cl) return json({ client_id: null, items: [] });
      const items = (await env.DB.prepare("SELECT id, label, done_at, created_at, answer, document_id FROM checklist WHERE client_id = ? ORDER BY id").bind(cl.id).all()).results;
      return json({ client_id: cl.id, client_name: cl.name, items });
    }
    if ((x = route.match(/^cases\/(\d+)\/docs$/)) && m === "POST") {
      const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ?").bind(Number(x[1])).first();
      if (!c) return bad("Not found.", 404);
      const form = await request.formData();
      const file = form.get("file");
      const chk = checkUpload(file);
      if (chk.error) return bad(chk.error);
      if (!(await sniffOk(file, chk.ext))) return bad("This file does not look like a real " + chk.ext.toUpperCase() + " file.");
      const title = cleanText(form.get("title"), 120) || chk.name;
      const key = `partner/${c.partner_id}/cases/${c.id}/${randomToken(16)}.${chk.ext}`;
      await files(env).put(key, file, chk.type);
      await env.DB.prepare("INSERT INTO partner_case_docs (case_id, partner_id, title, filename, content_type, size, storage_key, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(c.id, c.partner_id, title, chk.name, chk.type, file.size, key, s.email, nowIso()).run();
      await caseEvent(env, c.id, c.status, "Document added: " + title, s.email);
      await tellPartner(env, c.partner_id, `${caseRef(c.id)}: new document`, `A document has been added to case ${caseRef(c.id)} (${c.applicant_name}): ${title}.\n\nDownload it in the partner portal: ${site(env)}/partner\n\nNextGen Chartered Accountant`);
      await audit(env, request, s.email, "partner_case_doc_uploaded", `${caseRef(c.id)} ${title}`);
      return json({ ok: true });
    }
    if ((x = route.match(/^cases\/docs\/(\d+)$/)) && m === "DELETE") {
      const d = await env.DB.prepare("SELECT * FROM partner_case_docs WHERE id = ?").bind(Number(x[1])).first();
      if (!d) return bad("Not found.", 404);
      await env.DB.prepare("DELETE FROM partner_case_docs WHERE id = ?").bind(d.id).run();
      try { await files(env).del(d.storage_key); } catch {}
      await audit(env, request, s.email, "partner_case_doc_deleted", `${caseRef(d.case_id)} ${d.title}`);
      return json({ ok: true });
    }
    if ((x = route.match(/^cases\/docs\/(\d+)$/)) && m === "GET") {
      const d = await env.DB.prepare("SELECT * FROM partner_case_docs WHERE id = ?").bind(Number(x[1])).first();
      if (!d) return bad("Not found.", 404);
      const body = await files(env).get(d.storage_key);
      if (!body) return bad("File not found.", 404);
      return downloadResponse(body, d.filename, d.content_type);
    }

    if ((x = route.match(/^cases\/(\d+)\/refund$/)) && m === "POST") {
      const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ?").bind(Number(x[1])).first();
      if (!c) return bad("Not found.", 404);
      if (!c.charged) return bad("Nothing was charged for this case.");
      const u = await env.DB.prepare("UPDATE partner_cases SET refunded = 1, status = 'Cancelled', updated_at = ? WHERE id = ? AND refunded = 0").bind(nowIso(), c.id).run();
      if (!u.meta.changes) return bad("This case was already refunded.");
      const total = c.fee_pence + c.gov_pence;
      await env.DB.prepare("INSERT INTO partner_ledger (partner_id, at, kind, amount_pence, case_id, note, by) VALUES (?, ?, 'refund', ?, ?, ?, ?)")
        .bind(c.partner_id, nowIso(), total, c.id, `${caseRef(c.id)} refunded${b.note ? ": " + cleanText(b.note, 200) : ""}`, s.email).run();
      if (c.quote_id) await env.DB.prepare("UPDATE quotes SET status = 'withdrawn', closed_at = ? WHERE id = ? AND status IN ('sent','viewed')").bind(nowIso(), c.quote_id).run(); // the applicant's ID link stops working
      await caseEvent(env, c.id, "Cancelled", "Fee returned to the balance" + (b.note ? ": " + cleanText(b.note, 200) : ""), s.email);
      await tellPartner(env, c.partner_id, `${caseRef(c.id)}: cancelled, ${gbp(total)} returned to your balance`, `Case ${caseRef(c.id)} (${c.applicant_name}) was cancelled and ${gbp(total)} has been returned to your prepaid balance.\n\n${site(env)}/partner\n\nNextGen Chartered Accountant`);
      await audit(env, request, s.email, "partner_case_refunded", `${caseRef(c.id)} ${gbp(total)}`);
      return json({ ok: true });
    }

    if (!(x = route.match(/^(\d+)(?:\/(\w+(?:\/\d+)?))?$/))) return bad("Not found.", 404);
    const p = await env.DB.prepare("SELECT * FROM partners WHERE id = ?").bind(Number(x[1])).first();
    if (!p) return bad("Partner not found.", 404);
    const act = x[2] || "";

    if (act === "" && m === "GET") {
      await syncCases(env, p.id);
      const [docs, cases, ledger, users] = await Promise.all([
        env.DB.prepare("SELECT id, kind, filename, size, uploaded_at, uploaded_by FROM partner_docs WHERE partner_id = ? ORDER BY id").bind(p.id).all(),
        env.DB.prepare("SELECT * FROM partner_cases WHERE partner_id = ? ORDER BY id DESC LIMIT 500").bind(p.id).all(),
        env.DB.prepare("SELECT id, at, kind, amount_pence, case_id, note, by, ext_ref FROM partner_ledger WHERE partner_id = ? ORDER BY id DESC LIMIT 300").bind(p.id).all(),
        partnerEmails(env, p.id),
      ]);
      const kyc = await env.DB.prepare("SELECT status, summary, updated_at FROM partner_kyc WHERE partner_id = ? ORDER BY CASE status WHEN 'Approved' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1").bind(p.id).first();
      const cd = await env.DB.prepare("SELECT id, case_id, title, filename, size, uploaded_at, uploaded_by FROM partner_case_docs WHERE partner_id = ? ORDER BY id").bind(p.id).all();
      for (const d of cd.results) d.from_partner = d.uploaded_by === "partner";
      const key = await env.DB.prepare("SELECT hint, created_at, last_used FROM partner_keys WHERE partner_id = ? AND revoked_at IS NULL").bind(p.id).first();
      return json({ plan: planOf(p), billing: billingOf(p), plans: PLANS, billings: BILLING, chargeAt: chargeAt(p), partner: p, prices: pricesOf(p), balance: await balanceOf(env, p.id), docs: docs.results, users, kyc: kyc || null, apiKey: key || null,
        cases: cases.results.map(c => ({ ...publicCase(c), docs: cd.results.filter(d => d.case_id === c.id) })), ledger: ledger.results.map(l => ({ ...l, ref: l.case_id ? caseRef(l.case_id) : null })), caseStatuses: CASE_STATUSES });
    }

    if (act === "" && m === "DELETE") {
      // money on record stays: a partner who has paid us (top-ups) or owes / holds a balance is paused, not deleted
      const bal = await balanceOf(env, p.id);
      if (bal !== 0) return bad("This partner has a balance of " + gbp(Math.abs(bal)) + (bal < 0 ? " owed to us" : " held for them") + ". Settle or refund it first, or use Pause instead.");
      const paid = await env.DB.prepare("SELECT COUNT(*) AS n FROM partner_ledger WHERE partner_id = ? AND kind = 'topup'").bind(p.id).first();
      if (paid && paid.n) return bad("This partner has payments on record, so it is kept for the accounts. Use Pause instead.");
      const emails = await partnerEmails(env, p.id);
      const keys = [
        ...(await env.DB.prepare("SELECT storage_key FROM partner_docs WHERE partner_id = ?").bind(p.id).all()).results,
        ...(await env.DB.prepare("SELECT storage_key FROM partner_case_docs WHERE partner_id = ?").bind(p.id).all()).results,
      ].map(r => r.storage_key);
      const st = files(env);
      for (const k of keys) { try { if (st.del) await st.del(k); } catch (e) {} }
      const q = (sql, ...v) => env.DB.prepare(sql).bind(...v);
      const batch = [
        q("DELETE FROM partner_events WHERE case_id IN (SELECT id FROM partner_cases WHERE partner_id = ?)", p.id),
        q("DELETE FROM partner_case_docs WHERE partner_id = ?", p.id),
        q("DELETE FROM partner_cases WHERE partner_id = ?", p.id),
        q("DELETE FROM partner_ledger WHERE partner_id = ?", p.id),
        q("DELETE FROM partner_docs WHERE partner_id = ?", p.id),
        q("DELETE FROM partner_kyc WHERE partner_id = ?", p.id),
        q("DELETE FROM partner_keys WHERE partner_id = ?", p.id),
        q("DELETE FROM partner_users WHERE partner_id = ?", p.id),
        q("DELETE FROM partners WHERE id = ?", p.id),
      ];
      for (const e of emails) {
        batch.push(q("DELETE FROM sessions WHERE email = ? AND role = 'partner'", e));
        batch.push(q("DELETE FROM partner_logins WHERE email = ? AND NOT EXISTS (SELECT 1 FROM associates WHERE email = ?)", e, e));
      }
      try { await env.DB.batch(batch); }
      catch (e) { // associates table may not exist yet
        await env.DB.batch(batch.slice(0, 9).concat(emails.map(x => q("DELETE FROM sessions WHERE email = ? AND role = 'partner'", x))));
        for (const x of emails) { try { await q("DELETE FROM partner_logins WHERE email = ?", x).run(); } catch (er) {} }
      }
      await audit(env, request, s.email, "partner_deleted", `partner#${p.id} ${p.name} ${p.email}`);
      return json({ ok: true });
    }

    if (act === "resend" && m === "POST") { await invite(env, p, p.email); await audit(env, request, s.email, "partner_invite_resent", `partner#${p.id}`); return json({ ok: true }); }

    if (act === "users" && m === "POST") {
      const email = cleanEmail(b.email);
      if (!email) return bad("Enter a valid email address.");
      if (isAdminEmail(env, email)) return bad("That is a staff email.");
      if (await env.DB.prepare("SELECT 1 FROM partner_users WHERE email = ?").bind(email).first()) return bad("This email already belongs to a partner.");
      if (await env.DB.prepare("SELECT 1 FROM clients WHERE email = ?").bind(email).first()) return bad("This email is already a client login.");
      await env.DB.prepare("INSERT INTO partner_users (email, partner_id, created_at) VALUES (?, ?, ?)").bind(email, p.id, nowIso()).run();
      await sendEmail(env, email, `You can now log in to the NextGen partner portal for ${p.name}`, `Hello,\n\nYou have been added to the NextGen partner portal for ${p.name}.\n\nOpen ${site(env)}/partner, press \"First time here? Email me a code\" and enter this email address. You then choose a password and use that from then on.\n\nNextGen Chartered Accountant`);
      await audit(env, request, s.email, "partner_user_added", `partner#${p.id} ${email}`);
      return json({ ok: true });
    }

    if (act === "activate" && m === "POST") {
      if (!p.signed_at) return bad("The partner has not signed the agreement yet.");
      const now = nowIso();
      if (!(await env.DB.prepare("SELECT 1 FROM partner_docs WHERE partner_id = ? AND kind = 'certificate'").bind(p.id).first())) return bad("The company certificate has not been uploaded.");
      await env.DB.prepare("UPDATE partners SET status = 'active', activated_at = COALESCE(activated_at, ?), activated_by = COALESCE(activated_by, ?), updated_at = ? WHERE id = ?").bind(now, s.email, now, p.id).run();
      await postFixedFee(env, { ...p, status: "active" }, now.slice(0, 7));
      await tellPartner(env, p.id, "Your NextGen partner account is active",
        planOf(p) === "outsourcing"
          ? `Good news: ${p.legal_name || p.name} is now active on the NextGen partner portal.\n\nWhat to do next:\n1. Send a job: choose the service, enter your client's name or your reference, the period and the deadline, and add your instructions.\n2. Upload the records for that job.\n3. Follow each job: every job has a reference (for example P-0001) and a live status. We raise any queries there, and you download the finished work there.\n\nPayment: ${BILLING[billingOf(p)]}.\n\n${site(env)}/partner\n\nKind regards,\nSheryar Ahmed ACA FCCA\nNextGen Chartered Accountant`
          : `Good news: ${p.legal_name || p.name} is now active on the NextGen partner portal.\n\nWhat to do next:\n1. ${billingOf(p) === "prepaid" ? "Top up your balance: the bank details and your payment reference are in the portal. You can pay any amount." : "Payment: " + BILLING[billingOf(p)] + "."}\n2. Submit an applicant: choose the service and enter their name, email and mobile. We email the applicant their ID check link.\n3. Follow each case: every case has a reference (for example P-0001) and a live status.\n\n${site(env)}/partner\n\nKind regards,\nSheryar Ahmed ACA FCCA\nNextGen Chartered Accountant`);
      await audit(env, request, s.email, "partner_activated", `partner#${p.id} ${p.name}`);
      return json({ ok: true });
    }

    if (act === "suspend" && m === "POST") {
      await env.DB.prepare("UPDATE partners SET status = 'suspended', updated_at = ? WHERE id = ?").bind(nowIso(), p.id).run();
      await audit(env, request, s.email, "partner_suspended", `partner#${p.id} ${p.name}`);
      return json({ ok: true });
    }

    if (act === "terms" && m === "PUT") {
      const t = terms(b); if (t.error) return bad(t.error);
      if (p.signed_at && t.plan !== planOf(p)) return bad("The agreement is already signed for the other plan. Create a new partner account for a different plan.");
      const planChanged = t.plan !== planOf(p);
      await env.DB.prepare("UPDATE partners SET plan = ?, billing = ?, fixed_fee_pence = ?, credit_limit_pence = ?, prices = CASE WHEN ? THEN NULL ELSE prices END, updated_at = ? WHERE id = ?").bind(t.plan, t.billing, t.fixed, t.limit, planChanged ? 1 : 0, nowIso(), p.id).run();
      const fresh = await env.DB.prepare("SELECT * FROM partners WHERE id = ?").bind(p.id).first();
      if (fresh.status === "active") { await postFixedFee(env, fresh, nowIso().slice(0, 7)); await startWaiting(env, fresh, s.email); }
      await audit(env, request, s.email, "partner_terms_set", `partner#${p.id} ${t.plan} ${t.billing}${t.fixed ? " fixed " + gbp(t.fixed) : ""}${t.limit ? " limit " + gbp(t.limit) : ""}`);
      return json({ ok: true, signed: !!p.signed_at });
    }

    if (act === "prices" && m === "PUT") {
      const out = {};
      for (const k of Object.keys(pricesOf(p))) {
        const v = (b.prices || {})[k] || {};
        const fee = Number(v.fee) === 0 && (k === "o_other" || billingOf(p) === "fixed" || v.on === false) ? 0 : parsePence(v.fee), gov = v.gov === "" || v.gov == null || Number(v.gov) === 0 ? 0 : parsePence(v.gov);
        if (fee == null) return bad("Enter a fee for " + PARTNER_SERVICES[k].label + ".");
        if (gov == null || gov < 0) return bad("Check the government fee for " + PARTNER_SERVICES[k].label + ".");
        out[k] = { fee, gov: gov || 0, on: v.on !== false };
      }
      let bp = p.card_fee_bp;
      if (b.card_fee !== undefined) {
        const pct = Number(String(b.card_fee).replace(/[%\s]/g, ""));
        if (!Number.isFinite(pct) || pct < 0 || pct > 5) return bad("Card fee: enter a percentage between 0 and 5, e.g. 2.5 (0 = we pay the card fee).");
        bp = Math.round(pct * 100);
      }
      await env.DB.prepare("UPDATE partners SET prices = ?, card_fee_bp = ?, updated_at = ? WHERE id = ?").bind(JSON.stringify(out), bp, nowIso(), p.id).run();
      await audit(env, request, s.email, "partner_prices_set", `partner#${p.id} ` + Object.entries(out).map(([k, v]) => `${k}=${gbp(v.fee)}`).join(" "));
      return json({ ok: true, signed: !!p.signed_at });
    }

    // take money off (or put back on) a partner's balance by hand: amount in £, "all" clears the balance to £0
    if (act === "adjust" && m === "POST") {
      const bal = await balanceOf(env, p.id);
      const note = cleanText(b.note, 200);
      if (!note) return bad("Write the reason (it shows on the statement).");
      let pence = b.all ? -bal : parsePence(b.amount) * (b.add ? 1 : -1);
      if (!pence) return bad(b.all ? "The balance is already £0." : "Enter the amount.");
      await env.DB.prepare("INSERT INTO partner_ledger (partner_id, at, kind, amount_pence, note, by) VALUES (?, ?, 'adjust', ?, ?, ?)").bind(p.id, nowIso(), pence, note, s.email).run();
      await audit(env, request, s.email, "partner_balance_adjusted", `partner#${p.id} ${pence < 0 ? "-" : "+"}${gbp(Math.abs(pence))} ${note}`);
      return json({ ok: true, balance: await balanceOf(env, p.id) });
    }
    if ((x = act.match(/^ledger\/(\d+)$/)) && m === "DELETE") {
      const l = await env.DB.prepare("SELECT * FROM partner_ledger WHERE id = ? AND partner_id = ?").bind(Number(x[1]), p.id).first();
      if (!l) return bad("Not found.", 404);
      if (!["topup", "adjust"].includes(l.kind) || l.ext_ref || l.by === "system") return bad("Only a top-up or adjustment you made by hand can be deleted. Card payments and case fees stay on the statement.");
      await env.DB.prepare("DELETE FROM partner_ledger WHERE id = ?").bind(l.id).run();
      await audit(env, request, s.email, "partner_" + l.kind + "_deleted", `partner#${p.id} ledger#${l.id} ${gbp(l.amount_pence)}`);
      return json({ ok: true, balance: await balanceOf(env, p.id) });
    }
    if (act === "topup" && m === "POST") {
      const pence = parsePence(b.amount);
      if (!pence || pence < 100) return bad("Enter the amount received, e.g. 250.");
      if (pence > 5000000) return bad("That amount looks too large. Please check it.");
      const note = cleanText(b.note, 200) || "Top-up received";
      const dup = await env.DB.prepare("SELECT id FROM partner_ledger WHERE partner_id = ? AND kind = 'topup' AND amount_pence = ? AND at > ?").bind(p.id, pence, new Date(Date.now() - 60000).toISOString()).first();
      if (dup) return bad("The same top-up was recorded a moment ago.");
      const r = await creditTopup(env, request, p.id, pence, note, s.email, null);
      return json({ ok: true, balance: r.balance, started: r.started });
    }

    return bad("Not found.", 404);
  } catch (e) {
    console.log("admin partners error", e && e.message);
    return bad("Server error.", 500);
  }
}
