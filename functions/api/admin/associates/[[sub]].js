// Staff side of the associate portal (work NextGen outsources).
//   GET  /api/admin/associates                      list (+ open jobs, money due, unread)
//   POST /api/admin/associates                      { name, email, company, pay_terms }  invite
//   GET  /api/admin/associates/:id                  one associate: details, documents, ID check, agreement, jobs, money
//   POST /api/admin/associates/:id/activate | suspend | resend | remove
//   PUT  /api/admin/associates/:id                  { pay_terms, pay_note, notes }
//   GET  /api/admin/associates/docs/:docId          download a verification document
//   POST /api/admin/associates/:id/jobs  (multipart) new job + records for the associate
//   GET  /api/admin/associates/jobs/:jobId          job, history, files
//   PUT  /api/admin/associates/jobs/:jobId          { status, note, fee, client_fee, due_date, paid_ref }  (fees are set per job, any time until paid)
//   POST /api/admin/associates/jobs/:jobId/files    (multipart, several)   GET /api/admin/associates/jobs/files/:fileId
//   GET|POST /api/admin/associates/:id/chat?job=ID  messages
import { json, bad, ensureSchema, sameOrigin, getSession, audit, cleanEmail, cleanText, nowIso, gbp, parsePence, sendEmail, files, downloadResponse, isAdminEmail, checkUpload, sniffOk, randomToken, cleanDate } from "../../../_shared/portal.js";
import { ensureAssociateSchema, jobRef, jobEvent, msgList, msgPost, publicJob, money, JOB_STATUSES, JOB_STEPS, DOC_KINDS, SERVICES, PAY_TERMS, stepOf } from "../../../_shared/associates.js";

const site = env => env.SITE_URL || "https://nextgenca.co.uk";
async function invite(env, a) {
  await sendEmail(env, a.email, "Join NextGen as an associate",
    `Dear ${a.name},\n\nNextGen Chartered Accountant would like to work with you as an associate (subcontractor).\n\nPlease set up your account in the NextGen associate portal:\n${site(env)}/associate\n\nThe first time, press "First time here? Email me a code" and enter this email address (${a.email}). You will then:\n1. Give your details and professional body membership\n2. Upload your photo ID, proof of address and qualification certificate (or do the online ID check)\n3. Read and sign the subcontractor agreement online\n\nOnce we have checked everything, we will activate your account and start sending you work.\n\nKind regards,\nSheryar Ahmed\nNextGen Chartered Accountant`, { noCc: true });
}
async function store(env, jobId, side, form, by) {
  const list = form.getAll("file").filter(f => f && typeof f === "object" && f.size > 0);
  if (list.length > 10) return { error: "Up to 10 files at a time." };
  const title = cleanText(form.get("file_title"), 120);
  for (const file of list) {
    const chk = checkUpload(file);
    if (chk.error) return { error: file.name + ": " + chk.error };
    if (!(await sniffOk(file, chk.ext))) return { error: file.name + ": this does not look like a real " + chk.ext.toUpperCase() + " file." };
  }
  for (const file of list) {
    const chk = checkUpload(file), key = `associate-jobs/${jobId}/${randomToken(16)}.${chk.ext}`;
    await files(env).put(key, file, chk.type);
    await env.DB.prepare("INSERT INTO associate_job_files (job_id, side, title, filename, content_type, size, storage_key, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(jobId, side, title || chk.name, chk.name, chk.type, file.size, key, by, nowIso()).run();
  }
  return { n: list.length };
}
const money2 = v => (v === "" || v == null ? null : parsePence(v));

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env); await ensureAssociateSchema(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);
    if (s.role !== "admin") return bad("Not allowed.", 403);
    const sub = params.sub || [], route = sub.join("/"), m = request.method, url = new URL(request.url);
    const jsonBody = async () => { try { return await request.json(); } catch { return {}; } };
    let x;

    if (!route && m === "GET") {
      const r = await env.DB.prepare(`SELECT a.id, a.name, a.email, a.company, a.status, a.details_at, a.signed_at, a.pay_terms, a.created_at,
          (SELECT COUNT(*) FROM associate_jobs j WHERE j.associate_id = a.id AND j.status NOT IN ('Paid','Declined','Cancelled','Approved')) AS open_jobs,
          (SELECT COALESCE(SUM(fee_pence),0) FROM associate_jobs j WHERE j.associate_id = a.id AND j.status = 'Approved') AS due,
          (SELECT COUNT(*) FROM associate_jobs j WHERE j.associate_id = a.id AND j.status = 'Submitted for review') AS to_review,
          (SELECT COUNT(*) FROM associate_messages mm WHERE mm.associate_id = a.id AND mm.side = 'associate' AND mm.read_at IS NULL) AS unread
        FROM associates a WHERE a.status != 'removed' ORDER BY a.status = 'active' DESC, a.name COLLATE NOCASE`).all();
      const jobs = (await env.DB.prepare(`SELECT j.*, a.name AS associate_name FROM associate_jobs j JOIN associates a ON a.id = j.associate_id WHERE j.status NOT IN ('Paid','Declined','Cancelled') ORDER BY COALESCE(j.due_date,'9999'), j.id`).all()).results
        .map(j => ({ ...publicJob(j), associate_id: j.associate_id, associate_name: j.associate_name, client_fee_pence: j.client_fee_pence }));
      return json({ items: r.results, jobs, statuses: JOB_STATUSES, steps: JOB_STEPS, services: SERVICES, payTerms: PAY_TERMS });
    }

    if (!route && m === "POST") {
      const b = await jsonBody();
      const email = cleanEmail(b.email), name = cleanText(b.name, 120);
      if (!email || name.length < 2) return bad("Enter the associate's name and email.");
      if (isAdminEmail(env, email)) return bad("That is a staff email.");
      const clash = await env.DB.prepare("SELECT 1 FROM clients WHERE email = ?").bind(email).first();
      if (clash) return bad("That email belongs to a client. Use a different email for the associate.");
      const old = await env.DB.prepare("SELECT * FROM associates WHERE email = ?").bind(email).first();
      if (old && old.status !== "removed") return bad("This associate is already set up.");
      const now = nowIso(), terms = PAY_TERMS[b.pay_terms] ? b.pay_terms : "per_job";
      if (old) await env.DB.prepare("UPDATE associates SET name=?, company=?, status='invited', pay_terms=?, details_at=NULL, signed_at=NULL, approved_at=NULL, updated_at=? WHERE id=?").bind(name, cleanText(b.company, 150) || null, terms, now, old.id).run();
      else await env.DB.prepare("INSERT INTO associates (name, email, company, pay_terms, status, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'invited', ?, ?, ?)").bind(name, email, cleanText(b.company, 150) || null, terms, s.email, now, now).run();
      const a = await env.DB.prepare("SELECT * FROM associates WHERE email = ?").bind(email).first();
      await invite(env, a);
      await audit(env, request, s.email, "associate_invited", `associate#${a.id} ${email}`);
      return json({ ok: true, id: a.id });
    }

    if ((x = route.match(/^docs\/(\d+)$/)) && m === "GET") {
      const d = await env.DB.prepare("SELECT * FROM associate_docs WHERE id = ?").bind(Number(x[1])).first();
      if (!d) return bad("Not found.", 404);
      const body = await files(env).get(d.storage_key);
      await audit(env, request, s.email, "associate_doc_download", `doc#${d.id}`);
      return body ? downloadResponse(body, d.filename, d.content_type) : bad("File not found.", 404);
    }
    if ((x = route.match(/^jobs\/files\/(\d+)$/)) && m === "GET") {
      const f = await env.DB.prepare("SELECT * FROM associate_job_files WHERE id = ?").bind(Number(x[1])).first();
      if (!f) return bad("Not found.", 404);
      const body = await files(env).get(f.storage_key);
      return body ? downloadResponse(body, f.filename, f.content_type) : bad("File not found.", 404);
    }

    if ((x = route.match(/^jobs\/(\d+)(?:\/(files))?$/))) {
      const j = await env.DB.prepare("SELECT j.*, a.name AS associate_name, a.email AS associate_email FROM associate_jobs j JOIN associates a ON a.id = j.associate_id WHERE j.id = ?").bind(Number(x[1])).first();
      if (!j) return bad("Job not found.", 404);
      const ref = jobRef(j.id), now = nowIso();
      if (x[2] === "files" && m === "POST") {
        const r = await store(env, j.id, "nextgen", await request.formData(), s.email);
        if (r.error) return bad(r.error);
        if (!r.n) return bad("Choose a file.");
        await jobEvent(env, j.id, null, `NextGen added ${r.n} file${r.n > 1 ? "s" : ""}`, s.email);
        await sendEmail(env, j.associate_email, `${ref}: new files from NextGen`, `Dear ${j.associate_name},\n\nNextGen has added ${r.n} file${r.n > 1 ? "s" : ""} to ${ref} (${j.service}, ${j.client_label}).\n\n${site(env)}/associate\n\nNextGen Chartered Accountant`, { noCc: true });
        return json({ ok: true });
      }
      if (!x[2] && m === "GET") {
        const ev = (await env.DB.prepare("SELECT at, status, note, by FROM associate_events WHERE job_id = ? ORDER BY id").bind(j.id).all()).results;
        const fl = (await env.DB.prepare("SELECT id, side, title, filename, size, uploaded_at FROM associate_job_files WHERE job_id = ? ORDER BY id").bind(j.id).all()).results;
        let client = null;
        if (j.client_id) client = await env.DB.prepare("SELECT id, name, company FROM clients WHERE id = ?").bind(j.client_id).first();
        return json({ job: { ...publicJob(j), associate_id: j.associate_id, associate_name: j.associate_name, client_fee_pence: j.client_fee_pence, client_id: j.client_id }, client, events: ev, files: fl, statuses: JOB_STATUSES, steps: JOB_STEPS });
      }
      if (!x[2] && m === "PUT") {
        const b = await jsonBody();
        const sets = [], vals = [], notes = [];
        if (b.fee !== undefined && String(b.fee).trim() !== "") {
          if (j.status === "Paid") return bad("This job is paid; its fee can no longer change.");
          const p = parsePence(b.fee); if (p == null) return bad("Check the associate fee.");
          if (p !== j.fee_pence) { sets.push("fee_pence = ?"); vals.push(p); notes.push(`Fee ${gbp(j.fee_pence)} → ${gbp(p)}`); }
        }
        if (b.client_fee !== undefined) {
          const p = money2(b.client_fee); if (String(b.client_fee).trim() !== "" && p == null) return bad("Check the client fee.");
          sets.push("client_fee_pence = ?"); vals.push(p);
        }
        if (b.due_date !== undefined) { sets.push("due_date = ?"); vals.push(cleanDate(b.due_date) || null); }
        let status = j.status;
        if (b.status && b.status !== j.status) {
          if (!JOB_STATUSES.includes(b.status)) return bad("Unknown status.");
          status = b.status;
          sets.push("status = ?"); vals.push(status);
          if (status === "Approved") { sets.push("approved_at = ?"); vals.push(now); }
          if (status === "Paid") { sets.push("paid_at = ?"); vals.push(now); sets.push("paid_ref = ?"); vals.push(cleanText(b.paid_ref, 80) || null); }
        }
        const note = cleanText(b.note, 2000);
        if (b.status !== undefined) { sets.push("status_note = ?"); vals.push(note || null); }
        if (!sets.length && !note) return json({ ok: true });
        if (sets.length) { sets.push("updated_at = ?"); vals.push(now); await env.DB.prepare(`UPDATE associate_jobs SET ${sets.join(", ")} WHERE id = ?`).bind(...vals, j.id).run(); }
        if (status !== j.status || note || notes.length) await jobEvent(env, j.id, status !== j.status ? status : null, [note, ...notes].filter(Boolean).join(" · ") || null, s.email);
        await audit(env, request, s.email, "associate_job_update", `${ref} ${j.status} → ${status}${notes.length ? " " + notes.join(", ") : ""}`);
        if (status !== j.status) {
          const fee = notes.length ? (await env.DB.prepare("SELECT fee_pence FROM associate_jobs WHERE id = ?").bind(j.id).first()).fee_pence : j.fee_pence;
          const lines = {
            "Changes requested": `Please make these changes to ${ref} and submit it again:\n\n${note || "(see the messages on the job)"}`,
            Approved: `Thank you, ${ref} is approved. Your fee of ${gbp(fee)} will be paid under the agreed terms.`,
            Paid: `We have paid ${gbp(fee)} for ${ref}${b.paid_ref ? " (reference " + cleanText(b.paid_ref, 80) + ")" : ""}.`,
            Query: `We have a question on ${ref}:\n\n${note || "(see the messages on the job)"}`,
            Cancelled: `${ref} has been cancelled.${note ? "\n\n" + note : ""} Please stop work on it and delete any client files you hold for it.`,
          }[status];
          if (lines) await sendEmail(env, j.associate_email, `${ref}: ${status}`, `Dear ${j.associate_name},\n\n${lines}\n\n${site(env)}/associate\n\nNextGen Chartered Accountant`, { noCc: true });
        }
        return json({ ok: true });
      }
    }

    if ((x = route.match(/^(\d+)(?:\/(\w+))?$/))) {
      const a = await env.DB.prepare("SELECT * FROM associates WHERE id = ?").bind(Number(x[1])).first();
      if (!a || a.status === "removed") return bad("Associate not found.", 404);
      const act = x[2] || "", now = nowIso();
      if (!act && m === "GET") {
        const docs = (await env.DB.prepare("SELECT id, kind, filename, size, uploaded_at FROM associate_docs WHERE associate_id = ? ORDER BY id").bind(a.id).all()).results;
        const kyc = (await env.DB.prepare("SELECT status, summary, updated_at FROM associate_kyc WHERE associate_id = ? ORDER BY created_at DESC").bind(a.id).all()).results;
        const unread = new Map((await env.DB.prepare("SELECT job_id, COUNT(*) AS n FROM associate_messages WHERE associate_id = ? AND side = 'associate' AND read_at IS NULL GROUP BY job_id").bind(a.id).all()).results.map(r => [r.job_id, r.n]));
        const jobs = (await env.DB.prepare("SELECT * FROM associate_jobs WHERE associate_id = ? ORDER BY id DESC").bind(a.id).all()).results.map(j => ({ ...publicJob(j, unread.get(j.id)), client_fee_pence: j.client_fee_pence, client_id: j.client_id }));
        const { agreement_text, agreement_hash, ...rest } = a;
        return json({ associate: rest, agreement: agreement_text, step: stepOf(a, docs, kyc.some(k => k.status === "Approved")), docs, docKinds: DOC_KINDS, kyc, jobs, money: await money(env, a.id), generalUnread: unread.get(null) || 0, statuses: JOB_STATUSES, services: SERVICES, payTerms: PAY_TERMS });
      }
      if (!act && m === "PUT") {
        const b = await jsonBody();
        await env.DB.prepare("UPDATE associates SET pay_terms = COALESCE(?, pay_terms), pay_note = ?, notes = ?, updated_at = ? WHERE id = ?").bind(PAY_TERMS[b.pay_terms] ? b.pay_terms : null, cleanText(b.pay_note, 300) || null, cleanText(b.notes, 2000) || null, now, a.id).run();
        await audit(env, request, s.email, "associate_updated", `associate#${a.id}`);
        return json({ ok: true });
      }
      if (act === "activate" && m === "POST") {
        if (!a.signed_at) return bad("The associate has not signed the agreement yet.");
        await env.DB.prepare("UPDATE associates SET status = 'active', approved_at = ?, approved_by = ?, updated_at = ? WHERE id = ?").bind(now, s.email, now, a.id).run();
        await sendEmail(env, a.email, "Your NextGen associate account is active", `Dear ${a.name},\n\nWe have checked your documents and your associate account is now active. When we have work for you, you will get an email and see it in the portal, where you can accept or decline it.\n\n${site(env)}/associate\n\nKind regards,\nSheryar Ahmed\nNextGen Chartered Accountant`, { noCc: true });
        await audit(env, request, s.email, "associate_activated", `associate#${a.id}`);
        return json({ ok: true });
      }
      if (act === "suspend" && m === "POST") {
        await env.DB.prepare("UPDATE associates SET status = 'suspended', updated_at = ? WHERE id = ?").bind(now, a.id).run();
        await audit(env, request, s.email, "associate_suspended", `associate#${a.id}`);
        return json({ ok: true });
      }
      if (act === "remove" && m === "POST") {
        const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM associate_jobs WHERE associate_id = ? AND status IN ('Accepted','In progress','Query','Submitted for review','Changes requested','Approved')").bind(a.id).first();
        if (open.n) return bad("This associate still has open or unpaid jobs. Finish or cancel them first.");
        await env.DB.prepare("UPDATE associates SET status = 'removed', updated_at = ? WHERE id = ?").bind(now, a.id).run();
        await env.DB.prepare("DELETE FROM sessions WHERE email = ?").bind(a.email).run();
        await audit(env, request, s.email, "associate_removed", `associate#${a.id}`);
        return json({ ok: true });
      }
      if (act === "resend" && m === "POST") { await invite(env, a); await audit(env, request, s.email, "associate_invite_resent", `associate#${a.id}`); return json({ ok: true }); }
      if (act === "chat") {
        const jobId = Number(url.searchParams.get("job")) || null;
        if (jobId && !(await env.DB.prepare("SELECT 1 FROM associate_jobs WHERE id = ? AND associate_id = ?").bind(jobId, a.id).first())) return bad("Not found.", 404);
        if (m === "GET") return json({ messages: await msgList(env, a.id, jobId, url.searchParams.get("after"), "firm") });
        if (m === "POST") { const r = await msgPost(env, a, jobId, "firm", s.email, (await jsonBody()).text); return r.error ? bad(r.error) : json(r); }
      }
      if (act === "jobs" && m === "POST") {
        if (a.status !== "active") return bad("Activate the associate before sending work.");
        const form = await request.formData();
        const service = cleanText(form.get("service"), 120), label = cleanText(form.get("client_label"), 150);
        if (service.length < 2) return bad("Choose the service.");
        if (label.length < 2) return bad("Give the client a name or code (a code keeps the client anonymous).");
        const fee = parsePence(form.get("fee"));
        if (fee == null) return bad("Enter the fee you will pay the associate for this job.");
        const cf = money2(form.get("client_fee"));
        let clientId = Number(form.get("client_id")) || null;
        if (clientId && !(await env.DB.prepare("SELECT 1 FROM clients WHERE id = ?").bind(clientId).first())) clientId = null;
        const r = await env.DB.prepare(`INSERT INTO associate_jobs (associate_id, service, client_label, client_id, period, due_date, fee_pence, client_fee_pence, instructions, deliverables, status, created_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Offered', ?, ?, ?)`)
          .bind(a.id, service, label, clientId, cleanText(form.get("period"), 80) || null, cleanDate(form.get("due_date")) || null, fee, cf, cleanText(form.get("instructions"), 4000) || null, cleanText(form.get("deliverables"), 2000) || null, s.email, now, now).run();
        const id = r.meta.last_row_id;
        const st = await store(env, id, "nextgen", form, s.email);
        if (st.error) { await env.DB.prepare("DELETE FROM associate_jobs WHERE id = ?").bind(id).run(); return bad(st.error); }
        await jobEvent(env, id, "Offered", `Job offered for ${gbp(fee)}${st.n ? ` with ${st.n} file${st.n > 1 ? "s" : ""}` : ""}`, s.email);
        const due = cleanDate(form.get("due_date"));
        await sendEmail(env, a.email, `New job offered: ${jobRef(id)} ${service}`, `Dear ${a.name},\n\nNextGen has a new job for you:\n\n${jobRef(id)}: ${service}\nClient: ${label}${form.get("period") ? "\nPeriod: " + cleanText(form.get("period"), 80) : ""}${due ? "\nNeeded by: " + due : ""}\nYour fee: ${gbp(fee)}\n\nPlease log in to read the instructions and accept or decline it:\n${site(env)}/associate\n\nNextGen Chartered Accountant`, { noCc: true });
        await audit(env, request, s.email, "associate_job_created", `${jobRef(id)} associate#${a.id} ${service} ${gbp(fee)}`);
        return json({ ok: true, id, ref: jobRef(id) });
      }
    }
    return bad("Not found.", 404);
  } catch (e) {
    console.log("admin associates error", e && e.stack || e);
    return bad("Server error.", 500);
  }
}
