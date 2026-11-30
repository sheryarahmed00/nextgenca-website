// Partner portal API (role "partner": a person at a partner firm, logged in with an email code).
//   GET  me                          everything the page needs: partner, step, balance, prices, cases, ledger, documents
//   POST company                     the partner's company details
//   POST documents  (multipart)      company certificate / director ID   kind = certificate | director_id | other
//   GET  documents/:id               download own document
//   POST agreement                   { name, title, agree:true }  sign the partnership agreement
//   POST cases                       { service, applicant_name, applicant_email, applicant_phone, note }  (active partners only)
//   GET  cases/:id                   one case with its history
import {
  json, bad, ensureSchema, sameOrigin, getSession, audit, cleanEmail, cleanText, clientIp, nowIso, gbp,
  checkUpload, sniffOk, files, downloadResponse, randomToken, getSettings, sendEmail, rateLimit,
} from "../../_shared/portal.js";
import {
  ensurePartnerSchema, partnerOfEmail, pricesOf, agreementFor, balanceOf, syncCases, publicCase, caseRef, createCase, statementFor, statementCsv, newPartnerKey, cardFee, CARD_FIXED_PENCE, planOf, billingOf, chargeAt, caseEvent, PLANS, BILLING,
  PARTNER_SERVICES, REFUND_DAYS,
} from "../../_shared/partners.js";
import { diditOn, diditSession } from "../../_shared/autoflow.js";
import { stripePost } from "../../_shared/stripe.js";

const DOC_KINDS = { certificate: "Company registration certificate", director_id: "Director's photo ID", other: "Other document" };

// Which step the partner is on: details -> documents -> agreement -> review (waiting for NextGen) -> active
function stepOf(p, docs, kycOk) {
  if (p.status === "suspended") return "suspended";
  if (p.status === "active") return "active";
  if (!p.details_at) return "details";
  if (!docs.some(d => d.kind === "certificate") || !(kycOk || docs.some(d => d.kind === "director_id"))) return "documents";
  if (!p.signed_at) return "agreement";
  return "review";
}

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env); await ensurePartnerSchema(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);
    if (s.role !== "partner") return bad("This page is for partner firms.", 403);
    const p = await partnerOfEmail(env, s.email);
    if (!p) return bad("This partner account is no longer available.", 403);
    const route = (params.route || []).join("/");
    const m = request.method;
    const docsOf = async () => (await env.DB.prepare("SELECT id, kind, filename, size, uploaded_at FROM partner_docs WHERE partner_id = ? ORDER BY id").bind(p.id).all()).results;
    let b = {};
    if (m === "POST" && !/^(documents|cases\/\d+\/docs)$/.test(route)) { try { b = await request.json(); } catch {} }
    const kycOf = async () => env.DB.prepare("SELECT status, updated_at FROM partner_kyc WHERE partner_id = ? ORDER BY CASE status WHEN 'Approved' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1").bind(p.id).first();

    if (route === "me" && m === "GET") {
      await syncCases(env, p.id);
      const docs = await docsOf();
      const kyc = await kycOf();
      const step = stepOf(p, docs, kyc && kyc.status === "Approved");
      let hasPassword = false;
      try { hasPassword = !!(await env.DB.prepare("SELECT 1 FROM partner_logins WHERE email = ?").bind(s.email).first()); } catch (e) {}
      const out = {
        email: s.email, step, hasPassword, docKinds: DOC_KINDS, refundDays: REFUND_DAYS, idCheck: diditOn(env), kyc: kyc ? kyc.status : null,
        plan: planOf(p), billing: billingOf(p), planLabel: PLANS[planOf(p)], billingLabel: BILLING[billingOf(p)], chargeAt: chargeAt(p), creditLimit: p.credit_limit_pence || 0, fixedFee: p.fixed_fee_pence || 0,
        partner: { aml_supervisor: p.aml_supervisor, name: p.name, legal_name: p.legal_name, company_no: p.company_no, country: p.country, address: p.address, website: p.website, director_name: p.director_name, phone: p.phone,
          signed_at: p.signed_at, signed_name: p.signed_name, status: p.status },
        docs, prices: pricesOf(p), agreement: p.signed_at ? p.agreement_text : agreementFor(p),
      };
      if (step === "active") {
        const st = await getSettings(env);
        out.balance = await balanceOf(env, p.id);
        out.bank = { bank_name: st.bank_name, account_name: st.account_name, sort_code: st.sort_code, account_number: st.account_number, reference: "PARTNER-" + p.id };
        out.cases = (await env.DB.prepare("SELECT * FROM partner_cases WHERE partner_id = ? ORDER BY id DESC LIMIT 500").bind(p.id).all()).results.map(publicCase);
        out.ledger = (await env.DB.prepare("SELECT at, kind, amount_pence, case_id, note FROM partner_ledger WHERE partner_id = ? ORDER BY id DESC LIMIT 300").bind(p.id).all()).results
          .map(l => ({ ...l, ref: l.case_id ? caseRef(l.case_id) : null }));
        out.completed = out.cases.filter(c => c.status === "Completed").length;
        out.card = !!env.STRIPE_SECRET_KEY;
        out.cardFee = { bp: Number.isInteger(p.card_fee_bp) ? p.card_fee_bp : 250, fixed: CARD_FIXED_PENCE };
        const cd = await env.DB.prepare("SELECT id, case_id, title, filename, size, uploaded_at, uploaded_by FROM partner_case_docs WHERE partner_id = ? ORDER BY id").bind(p.id).all();
        for (const d of cd.results) { d.from_us = d.uploaded_by !== "partner"; delete d.uploaded_by; }
        for (const c of out.cases) c.docs = cd.results.filter(d => d.case_id === c.id);
        const k = await env.DB.prepare("SELECT hint, created_at, last_used FROM partner_keys WHERE partner_id = ? AND revoked_at IS NULL").bind(p.id).first();
        out.apiKey = k || null;
        const first = await env.DB.prepare("SELECT MIN(at) AS a FROM partner_ledger WHERE partner_id = ?").bind(p.id).first();
        out.months = [];
        if (first && first.a) { const d = new Date(); for (let i = 0; i < 24; i++) { const mth = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - i, 1)).toISOString().slice(0, 7); if (mth < first.a.slice(0, 7)) break; out.months.push(mth); } }
      }
      return json(out);
    }

    if (route === "company" && m === "POST") {
      if (p.signed_at) return bad("The agreement is already signed. Please ask NextGen to change your company details.");
      const legal = cleanText(b.legal_name, 150), addr = cleanText(b.address, 300), country = cleanText(b.country, 60), director = cleanText(b.director_name, 120);
      if (!legal) return bad("Enter the legal name of your company.");
      if (!country) return bad("Enter the country where the company is registered.");
      if (!addr) return bad("Enter the registered address.");
      if (!director) return bad("Enter the full name of a director.");
      const now = nowIso();
      const aml = cleanText(b.aml_supervisor, 200) || null;
      if (planOf(p) === "outsourcing" && !aml) return bad("Enter your professional body or anti-money-laundering supervisor (and membership number if you have one).");
      await env.DB.prepare("UPDATE partners SET legal_name = ?, company_no = ?, country = ?, address = ?, website = ?, director_name = ?, phone = ?, aml_supervisor = ?, details_at = ?, status = CASE WHEN status = 'invited' THEN 'registering' ELSE status END, updated_at = ? WHERE id = ?")
        .bind(legal, cleanText(b.company_no, 40) || null, country, addr, cleanText(b.website, 150) || null, director, cleanText(b.phone, 40) || null, aml, now, now, p.id).run();
      await audit(env, request, s.email, "partner_details_saved", `partner#${p.id} ${legal}`);
      return json({ ok: true });
    }

    if (route === "documents" && m === "POST") {
      if (!(await rateLimit(env, "pdoc:" + p.id, 30, 60 * 60 * 1000))) return bad("Too many uploads. Please try again later.", 429);
      const form = await request.formData();
      const kind = DOC_KINDS[form.get("kind")] ? form.get("kind") : null;
      if (!kind) return bad("Choose what this document is.");
      const file = form.get("file");
      const chk = checkUpload(file);
      if (chk.error) return bad(chk.error);
      if (!(await sniffOk(file, chk.ext))) return bad("This file does not look like a real " + chk.ext.toUpperCase() + " file.");
      const key = `partner/${p.id}/${randomToken(16)}.${chk.ext}`;
      await files(env).put(key, file, chk.type);
      await env.DB.prepare("INSERT INTO partner_docs (partner_id, kind, filename, content_type, size, storage_key, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .bind(p.id, kind, chk.name, chk.type, file.size, key, s.email, nowIso()).run();
      await audit(env, request, s.email, "partner_doc_uploaded", `partner#${p.id} ${kind} ${chk.name}`);
      return json({ ok: true });
    }

    let x;
    if ((x = route.match(/^documents\/(\d+)$/)) && m === "GET") {
      const d = await env.DB.prepare("SELECT * FROM partner_docs WHERE id = ? AND partner_id = ?").bind(Number(x[1]), p.id).first();
      if (!d) return bad("Not found.", 404);
      const body = await files(env).get(d.storage_key);
      if (!body) return bad("File not found.", 404);
      return downloadResponse(body, d.filename, d.content_type);
    }

    if (route === "agreement" && m === "POST") {
      const docs = await docsOf();
      const kyc = await kycOf();
      if (stepOf(p, docs, kyc && kyc.status === "Approved") !== "agreement") return bad(p.signed_at ? "The agreement is already signed." : "Please complete your company details and documents first.");
      const name = cleanText(b.name, 120), title = cleanText(b.title, 80);
      if (!name || name.split(/\s+/).length < 2) return bad("Type your full name to sign.");
      if (!title) return bad("Enter your position in the company (e.g. Director).");
      if (b.agree !== true) return bad("Tick the box to confirm you have read and agree.");
      const now = nowIso();
      const text = agreementFor(p);
      await env.DB.prepare("UPDATE partners SET agreement_text = ?, signed_at = ?, signed_name = ?, signed_title = ?, signed_ip = ?, status = 'review', updated_at = ? WHERE id = ? AND signed_at IS NULL")
        .bind(text, now, name, title, clientIp(request), now, p.id).run();
      await audit(env, request, s.email, "partner_agreement_signed", `partner#${p.id} by ${name} (${title})`);
      if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Partner ready to review: ${p.name}`,
        `${p.name} has completed its company details, uploaded its documents and signed the partnership agreement (${name}, ${title}).\n\nCheck the details and documents, then press Activate: ${(env.SITE_URL || "https://nextgenca.co.uk")}/portal-admin (Partners tab).`);
      await sendEmail(env, s.email, "Partnership agreement signed - NextGen Chartered Accountant",
        `Thank you. ${name} signed the partnership agreement for ${p.legal_name || p.name} on ${new Date(now).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}.\n\nWe are now checking your company details and documents. You will get an email as soon as your account is active and you can submit applicants.\n\nYou can read the signed agreement at any time in the partner portal.\n\nNextGen Chartered Accountant`);
      return json({ ok: true });
    }

    if (route === "cases" && m === "POST") {
      if (!(await rateLimit(env, "pcase:" + p.id, 300, 24 * 60 * 60 * 1000))) return bad("Too many cases today. Please contact NextGen.", 429);
      const r = await createCase(env, request, p, b, s.email);
      return r.error ? bad(r.error) : json(r);
    }

    // several applicants at once: rows of { service, applicant_name, applicant_email, applicant_phone, note }
    if (route === "cases/bulk" && m === "POST") {
      const rows = Array.isArray(b.rows) ? b.rows : [];
      if (!rows.length) return bad("Add at least one applicant.");
      if (rows.length > 50) return bad("Up to 50 applicants at a time.");
      if (planOf(p) !== "outsourcing" && b.consent !== true) return bad("Confirm the applicants have agreed to their details being shared with NextGen.");
      if (!(await rateLimit(env, "pcase:" + p.id, 300, 24 * 60 * 60 * 1000))) return bad("Too many cases today. Please contact NextGen.", 429);
      const results = [];
      for (const row of rows) {
        const r = await createCase(env, request, p, { ...row, consent: true }, s.email);
        results.push({ applicant_email: String(row.applicant_email || "").slice(0, 120), applicant_name: String(row.applicant_name || row.client_label || "").slice(0, 120), ok: !r.error, ref: r.ref || null, started: !!r.started, error: r.error || null });
      }
      return json({ ok: true, results, created: results.filter(x => x.ok).length });
    }

    // pay a top-up by card: opens Stripe's own payment page; the balance is credited when Stripe confirms the payment
    if (route === "topup" && m === "POST") {
      if (p.status !== "active") return bad("Your account is not active yet.");
      if (!env.STRIPE_SECRET_KEY) return bad("Card payment is not available. Please pay by bank transfer.");
      const n = Number(String(b.amount ?? "").replace(/[£,\s]/g, ""));
      const pence = Number.isFinite(n) ? Math.round(n * 100) : 0;
      if (pence < 2000) return bad("The smallest card top-up is £20.");
      if (pence > 500000) return bad("The largest card top-up is £5,000. For more, please pay by bank transfer.");
      if (!(await rateLimit(env, "ptop:" + p.id, 20, 60 * 60 * 1000))) return bad("Too many attempts. Please try again later.", 429);
      const origin = new URL(request.url).origin;
      const fee = cardFee(p, pence);
      const meta = { partner_topup: String(p.id), amount_pence: String(pence), total_pence: String(pence + fee) };
      let session;
      try {
        session = await stripePost(env, "checkout/sessions", {
          mode: "payment", customer_email: s.email, client_reference_id: "partner-" + p.id,
          allowed_payment_method_types: ["card"],
          line_items: [{ quantity: 1, price_data: { currency: "gbp", unit_amount: pence, product_data: { name: `NextGen partner balance top-up (${p.legal_name || p.name})`.slice(0, 250) } } },
            ...(fee ? [{ quantity: 1, price_data: { currency: "gbp", unit_amount: fee, product_data: { name: "Card processing fee (no fee if you pay by bank transfer)" } } }] : [])],
          metadata: meta, payment_intent_data: { description: `NextGen partner top-up PARTNER-${p.id}`, metadata: meta },
          payment_method_options: { card: { request_three_d_secure: "automatic" } },
          success_url: `${origin}/partner?topup=ok`, cancel_url: `${origin}/partner`, expires_at: Math.floor(Date.now() / 1000) + 60 * 60,
        });
      } catch (e) {
        await audit(env, request, s.email, "partner_topup_checkout_failed", String(e && e.message || e).replace(/[sr]k_[A-Za-z0-9_*.]+/g, "[key]").slice(0, 300));
        return bad("The payment page could not open just now. Please try again in a few minutes, or pay by bank transfer.");
      }
      await audit(env, request, s.email, "partner_topup_checkout_started", `partner#${p.id} ${gbp(pence)} + card fee ${gbp(fee)} ${session.id}`);
      return json({ url: session.url });
    }

    // the director's identity: photo ID + selfie with our ID check provider
    if (route === "kyc/start" && m === "POST") {
      if (!diditOn(env)) return bad("The online ID check is not available. Please upload the director's photo ID instead.");
      if (!p.details_at) return bad("Please save your company details first.");
      if (!(await rateLimit(env, "pkyc:" + p.id, 5, 24 * 60 * 60 * 1000))) return bad("Too many ID check attempts today. Please upload the director's photo ID instead, or try tomorrow.", 429);
      try {
        const j = await diditSession(env, "partner-" + p.id, new URL(request.url).origin + "/partner?kyc=done", s.email);
        const now = nowIso();
        await env.DB.prepare("INSERT INTO partner_kyc (session_id, partner_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").bind(j.session_id, p.id, j.status || "Not Started", now, now).run();
        await audit(env, request, s.email, "partner_kyc_started", `partner#${p.id} ${j.session_id}`);
        return json({ url: j.url });
      } catch (e) {
        await audit(env, request, s.email, "partner_kyc_failed", String(e && e.message || e).slice(0, 300));
        return bad("The ID check could not start just now. Please upload the director's photo ID instead.");
      }
    }

    if (route === "statement.csv" && m === "GET") {
      const month = new URL(request.url).searchParams.get("month") || "";
      if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) return bad("Choose a month.");
      const st = await statementFor(env, p.id, month);
      return new Response(statementCsv(st), { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="NextGen-statement-${month}.csv"`, "cache-control": "no-store, private", "x-content-type-options": "nosniff" } });
    }

    // API key for the partner's own system. The key is shown once; making a new one switches the old one off.
    if (route === "apikey" && m === "POST") {
      if (p.status !== "active") return bad("Your account is not active yet.");
      if (!(await rateLimit(env, "pkey:" + p.id, 5, 24 * 60 * 60 * 1000))) return bad("Too many new keys today.", 429);
      const key = await newPartnerKey(env, p.id, s.email);
      await audit(env, request, s.email, "partner_api_key_created", `partner#${p.id}`);
      return json({ key });
    }

    // the partner's own files for a job (records, bank statements, last year's accounts)
    if ((x = route.match(/^cases\/(\d+)\/docs$/)) && m === "POST") {
      const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ? AND partner_id = ?").bind(Number(x[1]), p.id).first();
      if (!c) return bad("Not found.", 404);
      if (["Completed", "Cancelled"].includes(c.status)) return bad("This job is closed. Please start a new one.");
      if (!(await rateLimit(env, "pcdoc:" + p.id, 200, 60 * 60 * 1000))) return bad("Too many uploads. Please try again later.", 429);
      const form = await request.formData();
      const file = form.get("file");
      const chk = checkUpload(file);
      if (chk.error) return bad(chk.error);
      if (!(await sniffOk(file, chk.ext))) return bad("This file does not look like a real " + chk.ext.toUpperCase() + " file.");
      const key = `partner/${p.id}/cases/${c.id}/${randomToken(16)}.${chk.ext}`;
      await files(env).put(key, file, chk.type);
      await env.DB.prepare("INSERT INTO partner_case_docs (case_id, partner_id, title, filename, content_type, size, storage_key, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'partner', ?)")
        .bind(c.id, p.id, cleanText(form.get("title"), 120) || chk.name, chk.name, chk.type, file.size, key, nowIso()).run();
      await caseEvent(env, c.id, c.status, "File sent by the partner: " + chk.name, s.email);
      await audit(env, request, s.email, "partner_case_file_uploaded", `${caseRef(c.id)} ${chk.name}`);
      return json({ ok: true });
    }
    // answer a query from NextGen, or add a message to a job
    if ((x = route.match(/^cases\/(\d+)\/reply$/)) && m === "POST") {
      const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ? AND partner_id = ?").bind(Number(x[1]), p.id).first();
      if (!c) return bad("Not found.", 404);
      const text = cleanText(b.text, 2000);
      if (!text || text.length < 2) return bad("Write your message first.");
      if (!(await rateLimit(env, "preply:" + p.id, 100, 60 * 60 * 1000))) return bad("Too many messages. Please try again later.", 429);
      const back = c.status === "Query";
      if (back) await env.DB.prepare("UPDATE partner_cases SET status = 'In progress', status_note = NULL, updated_at = ? WHERE id = ?").bind(nowIso(), c.id).run();
      await caseEvent(env, c.id, back ? "In progress" : c.status, "Partner: " + text, s.email);
      if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `${caseRef(c.id)}: message from ${p.name}`, `${p.name} wrote on ${caseRef(c.id)} (${c.applicant_name}):\n\n${text}\n\nOpen it in the Partners tab.`);
      await audit(env, request, s.email, "partner_case_reply", caseRef(c.id));
      return json({ ok: true });
    }

    if ((x = route.match(/^cases\/docs\/(\d+)$/)) && m === "GET") {
      const d = await env.DB.prepare("SELECT * FROM partner_case_docs WHERE id = ? AND partner_id = ?").bind(Number(x[1]), p.id).first();
      if (!d) return bad("Not found.", 404);
      const body = await files(env).get(d.storage_key);
      if (!body) return bad("File not found.", 404);
      await audit(env, request, s.email, "partner_case_doc_downloaded", `${caseRef(d.case_id)} ${d.filename}`);
      return downloadResponse(body, d.filename, d.content_type);
    }

    if ((x = route.match(/^cases\/(\d+)$/)) && m === "GET") {
      const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ? AND partner_id = ?").bind(Number(x[1]), p.id).first();
      if (!c) return bad("Not found.", 404);
      const ev = await env.DB.prepare("SELECT at, status, note FROM partner_events WHERE case_id = ? ORDER BY id").bind(c.id).all();
      return json({ case: publicCase(c), events: ev.results });
    }

    return bad("Not found.", 404);
  } catch (e) {
    console.log("partner error", e && e.message);
    return bad("Server error.", 500);
  }
}
