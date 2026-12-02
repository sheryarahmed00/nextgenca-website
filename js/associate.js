// Associate portal (accountants NextGen outsources work to). All data is inserted with textContent (never innerHTML).
(function () {
  const { api, el, msg, date, size, pill, busy, chatBox, table } = window.P;
  const $ = id => document.getElementById(id);
  const gbp = p => "£" + ((p || 0) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dt = v => v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  const app = $("app");
  let me = null, openJob = null, chats = [];
  const stopChats = () => { chats.forEach(c => c.stop()); chats = []; };

  // ---------- login: email code, or password once set
  let sent = false;
  $("loginForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target, m = f.querySelector(".m"); msg(m, "");
    const email = $("lEmail").value.trim();
    if (!email) { msg(m, "Enter your email."); return; }
    busy(f, true);
    try {
      if (!sent) {
        await api("/api/portal/login/request", { method: "POST", body: { email } });
        sent = true; $("lEmail").readOnly = true; $("lCodeBox").classList.remove("hide"); $("lBtn").textContent = "Log in";
        msg(m, "If this email belongs to an associate account, a 6-digit code is on its way. It expires in 10 minutes.", true);
        $("lCode").focus();
      } else {
        const r = await api("/api/portal/login/verify", { method: "POST", body: { email, code: $("lCode").value.trim() } });
        if (r.role === "admin") { location.replace("/portal-admin"); return; }
        if (r.role === "partner") { location.replace("/partner"); return; }
        if (r.role !== "associate") { location.replace("/portal"); return; }
        if (window.NGPk) await window.NGPk.offer(); await load();
      }
    } catch (e) { msg(m, e.message); }
    busy(f, false);
  });
  $("passForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target, m = f.querySelector(".m"); msg(m, "");
    const email = $("pEmail").value.trim(), password = $("pPass").value;
    if (!email || !password) { msg(m, "Enter your email and password."); return; }
    busy(f, true);
    try { const r = await api("/api/partner-auth/login", { method: "POST", body: { email, password } }); $("pPass").value = ""; if (r.role === "partner") { location.replace("/partner"); return; } if (window.NGPk) await window.NGPk.offer(); await load(); }
    catch (e) { msg(m, e.message); $("pPass").value = ""; }
    busy(f, false);
  });
  $("showCode").addEventListener("click", ev => { ev.preventDefault(); $("loginForm").classList.toggle("hide"); $("lEmail").value = $("pEmail").value; $("lEmail").focus(); });
  $("logoutBtn").addEventListener("click", async () => { try { await api("/api/portal/logout", { method: "POST" }); } catch (e) {} location.replace("/associate"); });

  async function load() {
    try { me = await api("/api/associate/me"); }
    catch (e) {
      // signed in as someone else (staff, client or partner) in this browser: show the associate login with a note
      $("loginBox").classList.remove("hide"); app.classList.add("hide"); $("who").classList.add("hide");
      if (e.status === 403) msg($("passForm").querySelector(".m"), "This browser is logged in to another NextGen portal (staff, client or partner). Log in below with your associate email, or use a private window.");
      return;
    }
    $("loginBox").classList.add("hide"); app.classList.remove("hide");
    $("who").classList.remove("hide"); $("whoEmail").textContent = me.email;
    render();
  }

  const field = (label, name, value, attrs) => el("div", {}, el("label", {}, label), el("input", Object.assign({ name, value: value || "" }, attrs || {})));
  function passwordCard(first) {
    const m = el("div", { class: "m", role: "status" });
    const p1 = el("input", { type: "password", autocomplete: "new-password", maxlength: 200 }), p2 = el("input", { type: "password", autocomplete: "new-password", maxlength: 200 });
    const f = el("form", { novalidate: true },
      el("input", { type: "email", autocomplete: "username", value: me.email, readonly: true, class: "hide", "aria-hidden": "true", tabindex: "-1" }),
      el("div", { class: "grid2" }, el("div", {}, el("label", {}, "New password (at least 10 characters)"), p1), el("div", {}, el("label", {}, "Type it again"), p2)),
      el("p", { style: "margin-top:14px" }, el("button", { class: "btn gold", type: "submit" }, first ? "Save password and continue" : "Change password")), m);
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); msg(m, "");
      if (p1.value !== p2.value) { msg(m, "The two passwords are not the same."); return; }
      busy(f, true);
      try { await api("/api/partner-auth/password", { method: "POST", body: { password: p1.value } }); if (first) await load(); else { p1.value = p2.value = ""; msg(m, "Password changed.", true); busy(f, false); } }
      catch (e) { msg(m, e.message); busy(f, false); }
    });
    return first
      ? el("div", { class: "card" }, el("h2", {}, "Choose a password"), el("p", { class: "muted" }, "Next time you log in with your email and this password. If you forget it, use \"Email me a code\" and set a new one."), f)
      : el("div", { class: "card" }, el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, "Change password"), el("div", { style: "margin-top:10px" }, f)));
  }

  const head = () => el("div", { class: "card" }, el("h1", { style: "margin:0 0 4px" }, me.associate.company || me.associate.name || "Associate"), el("p", { class: "muted", style: "margin:0" }, "NextGen associate portal"));
  const STEPS = [["details", "Your details"], ["documents", "Documents and ID"], ["agreement", "Agreement"], ["review", "Activation"]];

  function render() {
    stopChats();
    if (!me.hasPassword) { app.replaceChildren(el("div", { class: "p-wrap" }, head(), passwordCard(true))); return; }
    if (me.step === "suspended") { app.replaceChildren(el("div", { class: "p-wrap" }, head(), el("div", { class: "card" }, el("p", {}, "This associate account is paused. Please contact NextGen at info@nextgenca.co.uk.")))); return; }
    if (me.step !== "active") { onboarding(); return; }
    if (openJob) { jobPage(openJob); return; }
    dashboard();
  }

  // ---------- onboarding
  function onboarding() {
    const i = STEPS.findIndex(s => s[0] === me.step);
    const bar = el("ol", { class: "steps p-steps" }, STEPS.map((s, n) => el("li", { class: n < i ? "done" : n === i ? "now" : "" }, s[1])));
    const a = me.associate, box = el("div", { class: "card" });
    if (me.step === "details") {
      const m = el("div", { class: "m", role: "status" });
      const f = el("form", { novalidate: true },
        el("div", { class: "grid2" },
          field("Full name *", "name", a.name, { maxlength: 120, autocomplete: "name" }), field("Firm or company (if any)", "company", a.company, { maxlength: 150 }),
          field("Phone", "phone", a.phone, { maxlength: 40, autocomplete: "tel" }), field("Country *", "country", a.country, { maxlength: 60 }),
          field("Professional body *", "body", a.body, { maxlength: 80, placeholder: "e.g. ACCA, ICAEW, AAT, CIMA" }), field("Membership number *", "member_no", a.member_no, { maxlength: 40 })),
        el("label", {}, "Address *"), el("input", { name: "address", value: a.address || "", maxlength: 300, autocomplete: "street-address" }),
        el("label", {}, "What work do you do? (software you use, services)"), el("textarea", { name: "skills", maxlength: 500, rows: 3 }, a.skills || ""),
        el("p", { style: "margin-top:14px" }, el("button", { class: "btn gold", type: "submit" }, "Save and continue")), m);
      f.addEventListener("submit", async ev => { ev.preventDefault(); busy(f, true); msg(m, ""); try { await api("/api/associate/details", { method: "POST", body: Object.fromEntries(new FormData(f)) }); await load(); } catch (e) { msg(m, e.message); busy(f, false); } });
      box.append(el("h2", {}, "Your details"), el("p", { class: "muted" }, "These go into your subcontractor agreement."), f);
    } else if (me.step === "documents") {
      const have = new Set(me.docs.map(d => d.kind)), kycOk = me.kyc && me.kyc.status === "Approved";
      const list = el("div", {}, me.required.map(k => el("div", { class: "p-doc" }, el("span", {}, me.docKinds[k]),
        (k === "photo_id" && kycOk) ? el("b", { class: "p-plus" }, "✓ Online ID check passed") : have.has(k) ? el("b", { class: "p-plus" }, "✓ Uploaded") : el("span", { class: "p-minus" }, "Needed"))));
      const m = el("div", { class: "m", role: "status" });
      const kind = el("select", { name: "kind" }, Object.entries(me.docKinds).map(([k, v]) => el("option", { value: k }, v)));
      const f = el("form", { novalidate: true }, el("div", { class: "grid2" }, el("div", {}, el("label", {}, "What is this?"), kind), el("div", {}, el("label", {}, "File (PDF or photo)"), el("input", { type: "file", name: "file", accept: ".pdf,.jpg,.jpeg,.png" }))),
        el("p", { style: "margin-top:12px" }, el("button", { class: "btn gold", type: "submit" }, "Upload")), m);
      f.addEventListener("submit", async ev => { ev.preventDefault(); if (!f.file.files[0]) { msg(m, "Choose the file."); return; } busy(f, true); msg(m, ""); try { await api("/api/associate/documents", { method: "POST", body: new FormData(f) }); await load(); } catch (e) { msg(m, e.message); busy(f, false); } });
      box.append(el("h2", {}, "Documents and ID"), el("p", { class: "muted" }, "We check every associate once before sending work, as our professional rules require."), list,
        me.docs.length ? el("p", { class: "p-note" }, "Uploaded: " + me.docs.map(d => d.filename).join(", ")) : null, f);
      if (me.idCheck && !kycOk) {
        const km = el("div", { class: "m", role: "status" });
        box.append(el("div", { class: "a-box" }, el("h3", {}, "Or verify your photo ID online (2 minutes)"),
          el("p", { class: "p-note" }, me.kyc ? "Last online check: " + me.kyc.status : "Scan your passport or driving licence and take a selfie on your phone."),
          el("button", { class: "btn", type: "button", onclick: async ev => { ev.target.disabled = true; try { const r = await api("/api/associate/kyc/start", { method: "POST" }); location.href = r.url; } catch (e) { msg(km, e.message); ev.target.disabled = false; } } }, "Start online ID check"), km));
      }
    } else if (me.step === "agreement") {
      const m = el("div", { class: "m", role: "status" });
      const name = el("input", { maxlength: 120, autocomplete: "name" }), ok = el("input", { type: "checkbox", style: "width:auto" });
      const f = el("form", { novalidate: true }, el("label", {}, "Type your full name to sign: " + a.name), name,
        el("label", { class: "row", style: "margin-top:10px;font-weight:600" }, ok, " I have read and agree to this subcontractor agreement"),
        el("p", { style: "margin-top:14px" }, el("button", { class: "btn gold", type: "submit" }, "Sign agreement")), m);
      f.addEventListener("submit", async ev => { ev.preventDefault(); busy(f, true); msg(m, ""); try { await api("/api/associate/agreement", { method: "POST", body: { name: name.value, agree: ok.checked } }); await load(); } catch (e) { msg(m, e.message); busy(f, false); } });
      box.append(el("h2", {}, "Subcontractor agreement"), el("p", { class: "muted" }, "Confidentiality, data protection, no direct contact with our clients, fees and payment."), el("div", { class: "p-agree" }, me.agreement), f);
    } else {
      box.append(el("h2", {}, "Thank you, we are checking your documents"), el("p", {}, "We will email you as soon as your account is active, usually within one working day. Then you will see the work we offer you here."));
    }
    app.replaceChildren(el("div", { class: "p-wrap" }, head(), el("div", { class: "card" }, bar), box));
  }

  // ---------- dashboard
  const progressOf = j => { const i = me.steps.indexOf(j.status === "Query" || j.status === "Changes requested" ? "In progress" : j.status); return i < 0 ? 0 : Math.round((i + 1) * 100 / me.steps.length); };
  const late = j => j.due_date && !["Approved", "Paid", "Declined", "Submitted for review"].includes(j.status) && j.due_date < new Date().toISOString().slice(0, 10);
  function dashboard() {
    const mo = me.money || {}, jobs = me.jobs || [];
    const offers = jobs.filter(j => j.status === "Offered").length, open = jobs.filter(j => !["Offered", "Approved", "Paid", "Declined"].includes(j.status)).length;
    const kpis = el("div", { class: "p-kpis" },
      el("div", {}, el("b", {}, String(offers)), el("span", {}, "New offers")), el("div", {}, el("b", {}, String(open)), el("span", {}, "Jobs in progress")),
      el("div", {}, el("b", {}, gbp(mo.due)), el("span", {}, "Approved, to be paid")), el("div", {}, el("b", {}, gbp(mo.paid)), el("span", {}, "Paid to you")));
    const card = j => el("button", { class: "a-job" + (j.status === "Offered" ? " offer" : "") + (late(j) ? " late" : ""), type: "button", onclick: () => { openJob = j.id; render(); } },
      el("div", { class: "top" }, el("b", {}, j.ref + " · " + j.service, j.unread ? el("span", { class: "badge-new" }, j.unread + " new") : null), pill(j.status)),
      el("div", { class: "meta" }, [j.client_label, j.period, j.due_date ? (late(j) ? "LATE – was due " : "Due ") + date(j.due_date) : null, "Your fee " + gbp(j.fee_pence)].filter(Boolean).join(" · ")),
      el("div", { class: "a-bar" }, el("i", { style: "width:" + progressOf(j) + "%" })));
    const list = jobs.length ? el("div", { class: "a-jobs" }, jobs.map(card)) : el("p", { class: "muted" }, "No jobs yet. When NextGen offers you work, it appears here and you get an email.");
    const general = chatBox("/api/associate/chat", "client", { placeholder: "Message NextGen…", empty: "Ask NextGen anything here." }); chats.push(general);
    const review = jobs.filter(j => ["Submitted for review"].includes(j.status)).length;
    const changes = jobs.filter(j => j.status === "Changes requested").length;
    const lateN = jobs.filter(late).length;
    const unreadJobs = jobs.reduce((n, j) => n + (j.unread || 0), 0);
    const a = me.associate, S = window.PShell;
    app.replaceChildren(el("div", { class: "p-wrap ph-wide" }, S.build({
      key: "associate", portalName: "Associate portal", title: a.company || a.name || "Associate", subtitle: "NextGen associate · outsourced work",
      tiles: [
        { icon: "offer", label: "New offers", sub: offers ? offers + " waiting for you" : "None right now", count: offers, hot: offers > 0, open: "jobs" },
        { icon: "work", label: "Jobs in progress", sub: open ? open + " open" + (lateN ? " · " + lateN + " late" : "") : "Nothing open", count: open, hot: lateN > 0, open: "jobs" },
        changes ? { icon: "action", label: "Changes requested", sub: changes + " job" + (changes > 1 ? "s" : ""), count: changes, hot: true, open: "jobs" } : null,
        { icon: "clock", label: "With NextGen for review", sub: review ? review + " submitted" : "None", open: "jobs" },
        { icon: "chat", label: "Messages", sub: me.generalUnread || unreadJobs ? (me.generalUnread + unreadJobs) + " new" : "Ask us anything", count: (me.generalUnread || 0) + unreadJobs, open: "chat" },
        { icon: "wallet", label: "To be paid", sub: gbp(mo.due) + " approved", open: "money" },
        { icon: "money", label: "Paid to you", sub: gbp(mo.paid) + " so far", open: "money" },
        { icon: "letter", label: "Agreement", sub: "Signed " + date(a.signed_at), open: "account" },
        { icon: "lock", label: "Login & security", sub: "Password, passkey", open: "account" },
      ],
      sections: [
        { id: "jobs", label: "Your jobs", icon: "work", badge: offers + changes, nodes: [kpis, el("div", { class: "card" }, el("h2", {}, "Your jobs"), list)] },
        { id: "chat", label: "Messages", icon: "chat", badge: me.generalUnread || 0, nodes: [el("div", { class: "card" }, el("h2", {}, "Messages with NextGen", me.generalUnread ? el("span", { class: "badge-new" }, me.generalUnread + " new") : null), el("p", { class: "muted" }, "For questions about a particular job, use the chat on that job."), general.node)] },
        { id: "money", label: "Payments", icon: "wallet", nodes: [el("div", { class: "card" }, el("h2", {}, "Your payments"), el("p", {}, "Approved, to be paid: ", el("b", {}, gbp(mo.due)), " · Paid to you so far: ", el("b", {}, gbp(mo.paid))), el("p", { class: "muted" }, "Payment terms: " + (a.pay_terms_text || "as in your agreement") + "."),
          table([["Job", j => j.ref + " · " + j.service], ["Status", j => pill(j.status)], ["Your fee", j => gbp(j.fee_pence)]], jobs.filter(j => ["Approved", "Paid"].includes(j.status)), "No approved jobs yet."))] },
        { id: "account", label: "Agreement & login", icon: "lock", nodes: [
          el("div", { class: "card" }, el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, "Your signed agreement"), el("p", { class: "p-note" }, "Signed by " + a.signed_name + " on " + dt(a.signed_at) + ". Payment terms: " + a.pay_terms_text + "."), el("div", { class: "p-agree" }, me.signedAgreement || ""))),
          passwordCard(false), window.NGPk ? window.NGPk.manageCard() : null] },
      ],
    })));
    general.start();
  }

  // ---------- one job
  async function jobPage(id) {
    let d;
    try { d = await api("/api/associate/jobs/" + id); } catch (e) { openJob = null; render(); return; }
    const j = d.job, m = el("div", { class: "m", role: "status" });
    const back = el("button", { class: "btn line small", type: "button", onclick: async () => { openJob = null; await load(); } }, "← All jobs");
    const cur = j.status === "Query" || j.status === "Changes requested" ? "In progress" : j.status, ci = me.steps.indexOf(cur);
    const when = { Offered: j.created_at, Accepted: j.accepted_at, "Submitted for review": j.submitted_at, Approved: j.approved_at, Paid: j.paid_at };
    const track = el("ol", { class: "steps a-track" }, me.steps.map((s, n) => el("li", { class: n < ci || (n === ci && ["Approved", "Paid"].includes(s)) ? "done" : n === ci ? "now" : "" }, s, when[s] && n <= ci ? el("small", {}, date(when[s])) : null)));
    const act = async (path, body, okText) => { msg(m, ""); try { await api("/api/associate/jobs/" + j.id + "/" + path, { method: "POST", body: body || {} }); if (okText) msg(m, okText, true); await refresh(); } catch (e) { msg(m, e.message); } };
    const actions = el("div", { class: "p-row", style: "margin-top:10px" });
    if (j.status === "Offered") {
      actions.append(el("button", { class: "btn gold", type: "button", onclick: () => act("accept") }, "Accept this job"),
        el("button", { class: "btn line", type: "button", onclick: () => { const r = prompt("Why are you declining? (optional)"); if (r !== null) act("decline", { reason: r }); } }, "Decline"));
    }
    if (["Accepted", "Query", "Changes requested"].includes(j.status)) actions.append(el("button", { class: "btn", type: "button", onclick: () => act("start") }, "Start work"));
    if (["Accepted", "In progress", "Query", "Changes requested"].includes(j.status)) {
      const note = el("textarea", { rows: 2, maxlength: 2000, placeholder: "Note for NextGen (optional): anything to check, assumptions, open points" });
      actions.append(el("div", { style: "flex-basis:100%" }, el("label", {}, "When your work is uploaded:"), note,
        el("button", { class: "btn gold", type: "button", style: "margin-top:8px", onclick: () => act("submit", { note: note.value }, "Submitted. NextGen will review it.") }, "Submit for review")));
    }
    const fileLink = f => el("div", {}, el("a", { href: "/api/associate/jobs/files/" + f.id }, "⬇ " + f.title), el("span", { class: "muted" }, " · " + size(f.size) + " · " + date(f.uploaded_at)));
    const ours = d.files.filter(f => f.side === "nextgen"), theirs = d.files.filter(f => f.side === "associate");
    const up = el("form", { novalidate: true }, el("div", { class: "grid2" }, el("div", {}, el("label", {}, "Files (one or more, up to 10)"), el("input", { type: "file", name: "file", multiple: true, accept: ".pdf,.jpg,.jpeg,.png,.xlsx,.xls,.csv,.docx,.doc,.txt" })),
      el("div", {}, el("label", {}, "What is it? (optional)"), el("input", { name: "title", maxlength: 120, placeholder: "e.g. Draft accounts v1" }))),
      el("p", { style: "margin-top:10px" }, el("button", { class: "btn", type: "submit" }, "Upload")), el("div", { class: "m", role: "status" }));
    up.addEventListener("submit", async ev => { ev.preventDefault(); const um = up.querySelector(".m"); if (!up.file.files[0]) { msg(um, "Choose a file."); return; } busy(up, true); try { await api("/api/associate/jobs/" + j.id + "/files", { method: "POST", body: new FormData(up) }); await refresh(); } catch (e) { msg(um, e.message); busy(up, false); } });
    const closed = ["Approved", "Paid", "Declined"].includes(j.status);
    const chat = chatBox("/api/associate/chat?job=" + j.id, "client", { placeholder: "Message NextGen about " + j.ref + "…", empty: "Questions about this job go here." }); chats.push(chat);
    async function refresh() { stopChats(); await jobPage(j.id); }
    app.replaceChildren(el("div", { class: "p-wrap" }, el("div", { style: "margin-bottom:10px" }, back),
      el("div", { class: "card" },
        el("div", { class: "row", style: "justify-content:space-between;flex-wrap:wrap" }, el("h1", { style: "margin:0" }, j.ref + " · " + j.service), pill(j.status)),
        el("p", { class: "muted", style: "margin:4px 0 0" }, [j.client_label, j.period, j.due_date ? "Needed by " + date(j.due_date) : null, "Your fee " + gbp(j.fee_pence)].filter(Boolean).join(" · ")),
        el("div", { class: "p-trackbox" }, track,
          j.status_note && ["Query", "Changes requested", "Declined", "Cancelled"].includes(j.status) ? el("p", { class: "pnote" }, el("b", {}, j.status === "Changes requested" ? "Changes NextGen asked for: " : j.status === "Query" ? "NextGen's question: " : "Note: "), j.status_note) : null,
          j.status === "Paid" ? el("p", { class: "p-plus" }, "Paid " + gbp(j.fee_pence) + " on " + date(j.paid_at) + (j.paid_ref ? " · ref " + j.paid_ref : "")) : null,
          actions, m)),
      el("div", { class: "card" }, el("h2", {}, "What NextGen needs"),
        el("div", { class: "a-box" }, el("h3", {}, "Instructions"), el("p", { style: "white-space:pre-wrap;margin:0" }, j.instructions || "No extra instructions.")),
        el("div", { class: "a-box" }, el("h3", {}, "What you must deliver"), el("p", { style: "white-space:pre-wrap;margin:0" }, j.deliverables || "As agreed in the instructions.")),
        el("div", { class: "a-box" }, el("h3", {}, "Files from NextGen (" + ours.length + ")"), ours.length ? el("div", { class: "a-files" }, ours.map(fileLink)) : el("p", { class: "muted", style: "margin:0" }, "None yet."))),
      el("div", { class: "card" }, el("h2", {}, "Your work (" + theirs.length + ")"), theirs.length ? el("div", { class: "a-files" }, theirs.map(fileLink)) : el("p", { class: "muted" }, "Nothing uploaded yet."),
        j.status === "Offered" ? el("p", { class: "p-note" }, "Accept the job first, then upload your work here.") : closed ? null : up),
      el("div", { class: "card" }, el("h2", {}, "Chat about " + j.ref), chat.node),
      el("div", { class: "card" }, el("h2", {}, "History"), el("div", { class: "a-hist" }, d.events.slice().reverse().map(e => el("div", {}, el("span", { class: "muted" }, dt(e.at) + " · " + (e.by || "") + " · "), e.status ? el("b", {}, e.status + (e.note ? ": " : "")) : null, e.note || ""))))));
    chat.start();
  }

  if (new URLSearchParams(location.search).get("kyc") === "done") history.replaceState(null, "", "/associate");
  load();
})();
