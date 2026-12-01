// Associate portal API (role "associate": an accountant or firm NextGen outsources work to).
//   GET  me                         everything the page needs (step, documents, agreement, jobs, money, unread)
//   POST details                    own details        POST documents (multipart kind,file)   GET documents/:id
//   POST kyc/start                  online ID check    POST agreement { name, agree:true }
//   GET  jobs/:id                   one job with history and files
//   POST jobs/:id/accept | decline { reason } | start | submit { note }
//   POST jobs/:id/files (multipart, several "file")   GET jobs/files/:id
//   GET  chat?job=ID&after=N        POST chat?job=ID { text }       (no job = general chat with NextGen)
import { json, bad, ensureSchema, sameOrigin, getSession, audit, cleanText, clientIp, nowIso, checkUpload, sniffOk, files, downloadResponse, randomToken, sendEmail, rateLimit } from "../../_shared/portal.js";
import { ensureAssociateSchema, associateOfEmail, stepOf, agreementText, hashText, jobEvent, msgList, msgPost, publicJob, jobRef, money, DOC_KINDS, REQUIRED_DOCS, JOB_STEPS, PAY_TERMS, gbp } from "../../_shared/associates.js";
import { diditOn, diditSession } from "../../_shared/autoflow.js";

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env); await ensureAssociateSchema(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);
    if (s.role !== "associate") return bad("This page is for NextGen associates.", 403);
    let a = await associateOfEmail(env, s.email);
    if (!a) return bad("This associate account is no longer available.", 403);
    const route = (params.route || []).join("/"), m = request.method, url = new URL(request.url);
    const site = env.SITE_URL || "https://nextgenca.co.uk";
    let b = {};
    if (m === "POST" && (request.headers.get("content-type") || "").includes("json")) { try { b = await request.json(); } catch {} }
    const docsOf = async () => (await env.DB.prepare("SELECT id, kind, filename, size, uploaded_at FROM associate_docs WHERE associate_id = ? ORDER BY id").bind(a.id).all()).results;
    const kycOf = async () => env.DB.prepare("SELECT status, summary, updated_at FROM associate_kyc WHERE associate_id = ? ORDER BY created_at DESC LIMIT 1").bind(a.id).first();
    const step = async () => { const k = await kycOf(); return stepOf(a, await docsOf(), k && k.status === "Approved"); };
    const tellUs = (subject, text) => env.NOTIFY_EMAIL ? sendEmail(env, env.NOTIFY_EMAIL, subject, text + `\n\n${site}/portal-admin (Associates tab)`) : null;
    let x;

    if (route === "me" && m === "GET") {
      const docs = await docsOf(), kyc = await kycOf();
      const st = stepOf(a, docs, kyc && kyc.status === "Approved");
      let hasPassword = false;
      try { hasPassword = !!(await env.DB.prepare("SELECT 1 FROM partner_logins WHERE email = ?").bind(s.email).first()); } catch (e) {}
      const out = { email: s.email, step: st, hasPassword, docKinds: DOC_KINDS, required: REQUIRED_DOCS, docs, kyc, idCheck: diditOn(env), steps: JOB_STEPS,
        associate: { name: a.name, company: a.company, phone: a.phone, country: a.country, address: a.address, body: a.body, member_no: a.member_no, skills: a.skills, pay_terms: a.pay_terms, pay_terms_text: PAY_TERMS[a.pay_terms] || PAY_TERMS.per_job, signed_at: a.signed_at, signed_name: a.signed_name } };
      if (st === "agreement") out.agreement = agreementText(a);
      if (a.signed_at) out.signedAgreement = a.agreement_text;
      if (st === "active") {
        const unread = (await env.DB.prepare("SELECT job_id, COUNT(*) AS n FROM associate_messages WHERE associate_id = ? AND side = 'firm' AND read_at IS NULL GROUP BY job_id").bind(a.id).all()).results;
        const u = new Map(unread.map(r => [r.job_id, r.n]));
        out.jobs = (await env.DB.prepare("SELECT * FROM associate_jobs WHERE associate_id = ? AND status != 'Cancelled' ORDER BY CASE WHEN status IN ('Paid','Declined') THEN 1 ELSE 0 END, COALESCE(due_date, '9999'), id DESC").bind(a.id).all()).results.map(j => publicJob(j, u.get(j.id)));
        out.money = await money(env, a.id);
        out.generalUnread = u.get(null) || 0;
      }
      return json(out);
    }

    if (route === "details" && m === "POST") {
      if (a.signed_at) return bad("Your details are part of the signed agreement. To change them, message NextGen.");
      const v = { name: cleanText(b.name, 120), company: cleanText(b.company, 150), phone: cleanText(b.phone, 40), country: cleanText(b.country, 60), address: cleanText(b.address, 300), body: cleanText(b.body, 80), member_no: cleanText(b.member_no, 40), skills: cleanText(b.skills, 500) };
      if (v.name.length < 2 || v.address.length < 8 || v.country.length < 2) return bad("Please give your full name, address and country.");
      if (v.body.length < 2 || v.member_no.length < 2) return bad("Please give your professional body and membership number.");
      await env.DB.prepare("UPDATE associates SET name=?, company=?, phone=?, country=?, address=?, body=?, member_no=?, skills=?, details_at=?, updated_at=? WHERE id=?")
        .bind(v.name, v.company || null, v.phone || null, v.country, v.address, v.body, v.member_no, v.skills || null, nowIso(), nowIso(), a.id).run();
      await audit(env, request, s.email, "associate_details", `associate#${a.id}`);
      return json({ ok: true });
    }

    if (route === "documents" && m === "POST") {
      if (!(await rateLimit(env, "adoc:" + a.id, 30, 60 * 60 * 1000))) return bad("Too many uploads. Please try again later.", 429);
      const form = await request.formData();
      const kind = DOC_KINDS[form.get("kind")] ? form.get("kind") : null;
      if (!kind) return bad("Choose what this document is.");
      const file = form.get("file"), chk = checkUpload(file);
      if (chk.error) return bad(chk.error);
      if (!(await sniffOk(file, chk.ext))) return bad("This file does not look like a real " + chk.ext.toUpperCase() + " file.");
      const key = `associate/${a.id}/${randomToken(16)}.${chk.ext}`;
      await files(env).put(key, file, chk.type);
      await env.DB.prepare("INSERT INTO associate_docs (associate_id, kind, filename, content_type, size, storage_key, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(a.id, kind, chk.name, chk.type, file.size, key, nowIso()).run();
      await audit(env, request, s.email, "associate_doc", `associate#${a.id} ${kind} ${chk.name}`);
      return json({ ok: true });
    }
    if ((x = route.match(/^documents\/(\d+)$/)) && m === "GET") {
      const d = await env.DB.prepare("SELECT * FROM associate_docs WHERE id = ? AND associate_id = ?").bind(Number(x[1]), a.id).first();
      if (!d) return bad("Not found.", 404);
      const body = await files(env).get(d.storage_key);
      return body ? downloadResponse(body, d.filename, d.content_type) : bad("File not found.", 404);
    }

    if (route === "kyc/start" && m === "POST") {
      if (!diditOn(env)) return bad("The online ID check is not available. Please upload your photo ID instead.");
      if (!a.details_at) return bad("Please save your details first.");
      if (!(await rateLimit(env, "akyc:" + a.id, 5, 24 * 60 * 60 * 1000))) return bad("Too many ID check attempts today. Please upload your photo ID instead.", 429);
      try {
        const j = await diditSession(env, "associate-" + a.id, url.origin + "/associate?kyc=done", s.email);
        await env.DB.prepare("INSERT INTO associate_kyc (session_id, associate_id, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").bind(j.session_id, a.id, j.status || "Not Started", nowIso(), nowIso()).run();
        await audit(env, request, s.email, "associate_kyc_started", `associate#${a.id}`);
        return json({ url: j.url });
      } catch (e) { return bad("The ID check could not start just now. Please upload your photo ID instead."); }
    }

    if (route === "agreement" && m === "POST") {
      if ((await step()) !== "agreement") return bad(a.signed_at ? "The agreement is already signed." : "Please complete your details and documents first.");
      const name = cleanText(b.name, 120);
      if (b.agree !== true) return bad("Please tick the box to confirm you agree.");
      if (name.toLowerCase() !== String(a.name).toLowerCase()) return bad(`Type your full name exactly as in your details: ${a.name}`);
      const text = agreementText(a), now = nowIso();
      await env.DB.prepare("UPDATE associates SET signed_name=?, signed_at=?, signed_ip=?, agreement_text=?, agreement_hash=?, status='review', updated_at=? WHERE id=?").bind(name, now, clientIp(request), text, await hashText(text), now, a.id).run();
      await audit(env, request, s.email, "associate_signed", `associate#${a.id}`);
      await tellUs(`Associate ready for checking: ${a.name}`, `${a.name}${a.company ? " (" + a.company + ")" : ""} has completed their details and documents and signed the subcontractor agreement. Please check the documents and activate them.`);
      return json({ ok: true });
    }

    // ---- everything below needs an active associate
    if ((await step()) !== "active") return bad("Your account is not active yet.", 403);

    if (route === "chat" || route === "chat/unread") {
      const jobId = Number(url.searchParams.get("job")) || null;
      if (jobId && !(await env.DB.prepare("SELECT id FROM associate_jobs WHERE id = ? AND associate_id = ?").bind(jobId, a.id).first())) return bad("Not found.", 404);
      if (route === "chat/unread") { const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM associate_messages WHERE associate_id = ? AND side = 'firm' AND read_at IS NULL").bind(a.id).first(); return json({ unread: r.n }); }
      if (m === "GET") return json({ messages: await msgList(env, a.id, jobId, url.searchParams.get("after"), "associate") });
      if (m === "POST") {
        if (!(await rateLimit(env, "amsg:" + a.id, 80, 60 * 60 * 1000))) return bad("Too many messages. Please wait a little.", 429);
        const r = await msgPost(env, a, jobId, "associate", a.name, b.text);
        return r.error ? bad(r.error) : json(r);
      }
    }

    if ((x = route.match(/^jobs\/files\/(\d+)$/)) && m === "GET") {
      const f = await env.DB.prepare("SELECT f.* FROM associate_job_files f JOIN associate_jobs j ON j.id = f.job_id WHERE f.id = ? AND j.associate_id = ?").bind(Number(x[1]), a.id).first();
      if (!f) return bad("Not found.", 404);
      const body = await files(env).get(f.storage_key);
      await audit(env, request, s.email, "associate_file_download", `job#${f.job_id} file#${f.id}`);
      return body ? downloadResponse(body, f.filename, f.content_type) : bad("File not found.", 404);
    }

    if ((x = route.match(/^jobs\/(\d+)(?:\/(\w+))?$/))) {
      const j = await env.DB.prepare("SELECT * FROM associate_jobs WHERE id = ? AND associate_id = ?").bind(Number(x[1]), a.id).first();
      if (!j || j.status === "Cancelled") return bad("Not found.", 404);
      const act = x[2] || "", ref = jobRef(j.id), now = nowIso();
      if (!act && m === "GET") {
        const ev = (await env.DB.prepare("SELECT at, status, note, by FROM associate_events WHERE job_id = ? ORDER BY id").bind(j.id).all()).results.map(e => ({ ...e, by: e.by && e.by.includes("@") && e.by !== s.email ? "NextGen" : e.by }));
        const fl = (await env.DB.prepare("SELECT id, side, title, filename, size, uploaded_at FROM associate_job_files WHERE job_id = ? ORDER BY id").bind(j.id).all()).results;
        return json({ job: publicJob(j), events: ev, files: fl });
      }
      const set = async (status, note, extra) => {
        await env.DB.prepare(`UPDATE associate_jobs SET status = ?, status_note = ?, updated_at = ?${extra || ""} WHERE id = ?`).bind(status, note || null, now, j.id).run();
        await jobEvent(env, j.id, status, note, a.name);
      };
      if (act === "accept" && m === "POST") {
        if (j.status !== "Offered") return bad("This job is not waiting for an answer.");
        await set("Accepted", null, ", accepted_at = '" + now + "'");
        await tellUs(`${a.name} accepted ${ref}`, `${a.name} accepted ${ref}: ${j.service} for ${j.client_label}${j.due_date ? ", due " + j.due_date : ""}.`);
        return json({ ok: true });
      }
      if (act === "decline" && m === "POST") {
        if (j.status !== "Offered") return bad("This job is not waiting for an answer.");
        const why = cleanText(b.reason, 500);
        await set("Declined", why);
        await tellUs(`${a.name} declined ${ref}`, `${a.name} declined ${ref}: ${j.service} for ${j.client_label}.${why ? "\n\nReason: " + why : ""}`);
        return json({ ok: true });
      }
      if (act === "start" && m === "POST") {
        if (!["Accepted", "Query", "Changes requested"].includes(j.status)) return bad("This job cannot be started now.");
        await set("In progress"); return json({ ok: true });
      }
      if (act === "submit" && m === "POST") {
        if (!["Accepted", "In progress", "Query", "Changes requested"].includes(j.status)) return bad("This job cannot be submitted now.");
        const n = await env.DB.prepare("SELECT COUNT(*) AS n FROM associate_job_files WHERE job_id = ? AND side = 'associate'").bind(j.id).first();
        if (!n.n) return bad("Upload your work first, then submit it for review.");
        const note = cleanText(b.note, 2000);
        await set("Submitted for review", note, ", submitted_at = '" + now + "'");
        await tellUs(`${ref} submitted for review by ${a.name}`, `${a.name} has submitted ${ref}: ${j.service} for ${j.client_label}.${note ? "\n\nTheir note: " + note : ""}\n\nPlease review it and approve it or ask for changes.`);
        return json({ ok: true });
      }
      if (act === "files" && m === "POST") {
        if (["Approved", "Paid", "Declined"].includes(j.status)) return bad("This job is closed.");
        if (j.status === "Offered") return bad("Accept the job first, then upload your work.");
        if (!(await rateLimit(env, "ajf:" + a.id, 60, 60 * 60 * 1000))) return bad("Too many uploads. Please try again later.", 429);
        const form = await request.formData();
        const list = form.getAll("file").filter(f => f && typeof f === "object" && f.size > 0);
        if (!list.length) return bad("Choose a file.");
        if (list.length > 10) return bad("Up to 10 files at a time.");
        const title = cleanText(form.get("title"), 120);
        for (const file of list) {
          const chk = checkUpload(file);
          if (chk.error) return bad(file.name + ": " + chk.error);
          if (!(await sniffOk(file, chk.ext))) return bad(file.name + ": this does not look like a real " + chk.ext.toUpperCase() + " file.");
          const key = `associate-jobs/${j.id}/${randomToken(16)}.${chk.ext}`;
          await files(env).put(key, file, chk.type);
          await env.DB.prepare("INSERT INTO associate_job_files (job_id, side, title, filename, content_type, size, storage_key, uploaded_by, uploaded_at) VALUES (?, 'associate', ?, ?, ?, ?, ?, ?, ?)")
            .bind(j.id, title || chk.name, chk.name, chk.type, file.size, key, s.email, now).run();
        }
        await jobEvent(env, j.id, null, `Uploaded ${list.length} file${list.length > 1 ? "s" : ""}${title ? ": " + title : ""}`, a.name);
        if (j.status === "Accepted") await set("In progress");
        return json({ ok: true });
      }
    }
    return bad("Not found.", 404);
  } catch (e) {
    console.log("associate api error", e && e.stack || e);
    return bad("Server error.", 500);
  }
}
