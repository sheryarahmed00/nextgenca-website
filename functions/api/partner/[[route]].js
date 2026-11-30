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
  ensurePartnerSchema, partnerOfEmail, pricesOf, agreementFor, balanceOf, startCase, syncCases, publicCase, caseRef, caseEvent,
  PARTNER_SERVICES, REFUND_DAYS,
} from "../../_shared/partners.js";

const DOC_KINDS = { certificate: "Company registration certificate", director_id: "Director's photo ID", other: "Other document" };

// Which step the partner is on: details -> documents -> agreement -> review (waiting for NextGen) -> active
function stepOf(p, docs) {
  if (p.status === "suspended") return "suspended";
  if (p.status === "active") return "active";
  if (!p.details_at) return "details";
  if (!docs.some(d => d.kind === "certificate") || !docs.some(d => d.kind === "director_id")) return "documents";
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
    if (m === "POST" && !/^documents$/.test(route)) { try { b = await request.json(); } catch {} }

    if (route === "me" && m === "GET") {
      await syncCases(env, p.id);
      const docs = await docsOf();
      const step = stepOf(p, docs);
      const out = {
        email: s.email, step, docKinds: DOC_KINDS, refundDays: REFUND_DAYS,
        partner: { name: p.name, legal_name: p.legal_name, company_no: p.company_no, country: p.country, address: p.address, website: p.website, director_name: p.director_name, phone: p.phone,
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
      await env.DB.prepare("UPDATE partners SET legal_name = ?, company_no = ?, country = ?, address = ?, website = ?, director_name = ?, phone = ?, details_at = ?, status = CASE WHEN status = 'invited' THEN 'registering' ELSE status END, updated_at = ? WHERE id = ?")
        .bind(legal, cleanText(b.company_no, 40) || null, country, addr, cleanText(b.website, 150) || null, director, cleanText(b.phone, 40) || null, now, now, p.id).run();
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
      if (stepOf(p, docs) !== "agreement") return bad(p.signed_at ? "The agreement is already signed." : "Please complete your company details and documents first.");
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
      if (p.status !== "active") return bad("Your account is not active yet.");
      if (!(await rateLimit(env, "pcase:" + p.id, 200, 24 * 60 * 60 * 1000))) return bad("Too many cases today. Please contact NextGen.", 429);
      const price = pricesOf(p)[b.service];
      if (!price || !price.on) return bad("Choose the service.");
      const name = cleanText(b.applicant_name, 120), email = cleanEmail(b.applicant_email);
      if (!name || name.split(/\s+/).length < 2) return bad("Enter the applicant's full name.");
      if (!email) return bad("Enter the applicant's email address.");
      if (b.consent !== true) return bad("Confirm the applicant has agreed to their details being shared with NextGen.");
      const dup = await env.DB.prepare("SELECT id FROM partner_cases WHERE partner_id = ? AND applicant_email = ? AND service = ? AND status NOT IN ('Completed', 'Cancelled')").bind(p.id, email, b.service).first();
      if (dup) return bad(`This applicant already has an open case for this service (${caseRef(dup.id)}).`);
      const now = nowIso();
      const r = await env.DB.prepare(`INSERT INTO partner_cases (partner_id, service, applicant_name, applicant_email, applicant_phone, note, status, fee_pence, gov_pence, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'Waiting for payment', ?, ?, ?, ?, ?)`)
        .bind(p.id, b.service, name, email, cleanText(b.applicant_phone, 40) || null, cleanText(b.note, 1000) || null, price.fee, price.gov, s.email, now, now).run();
      const id = r.meta.last_row_id;
      await caseEvent(env, id, "Created", null, s.email);
      const c = await env.DB.prepare("SELECT * FROM partner_cases WHERE id = ?").bind(id).first();
      const started = await startCase(env, p, c, s.email);
      await audit(env, request, s.email, "partner_case_created", `${caseRef(id)} ${b.service} ${email}${started ? "" : " (waiting for payment)"}`);
      if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Partner case ${caseRef(id)}: ${PARTNER_SERVICES[b.service].label}`,
        `${p.name} submitted ${caseRef(id)}: ${PARTNER_SERVICES[b.service].label} for ${name} <${email}>.\n${started ? "The fee was taken from their balance and the applicant has been emailed the ID check link." : "Their balance does not cover it yet (" + gbp(price.fee + price.gov) + " needed), so it is waiting for a top-up."}`);
      return json({ ok: true, ref: caseRef(id), started, needed: price.fee + price.gov });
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
