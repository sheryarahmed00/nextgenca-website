// Partner portal page. All data is inserted with textContent (never innerHTML).
(function () {
  const { api, el, msg, date, size, pill, table, busy } = window.P;
  const $ = id => document.getElementById(id);
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dt = v => v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  const app = $("app");
  let me = null, caseFilter = "all", openCase = null;

  // ---------- login (email code) ----------
  let sent = false;
  $("loginForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target, m = f.querySelector(".m"); msg(m, "");
    const email = $("lEmail").value.trim();
    if (!email) { msg(m, "Enter your work email."); return; }
    busy(f, true);
    try {
      if (!sent) {
        await api("/api/portal/login/request", { method: "POST", body: { email } });
        sent = true; $("lEmail").readOnly = true; $("lCodeBox").classList.remove("hide"); $("lBtn").textContent = "Log in";
        msg(m, "If this email belongs to a partner account, a 6-digit code is on its way. It expires in 10 minutes.", true);
        $("lCode").focus();
      } else {
        const r = await api("/api/portal/login/verify", { method: "POST", body: { email, code: $("lCode").value.trim() } });
        if (r.role === "admin") { location.replace("/portal-admin"); return; }
        if (r.role !== "partner") { location.replace("/portal"); return; }
        if (window.NGPk) await window.NGPk.offer(); await load();
      }
    } catch (e) { msg(m, e.message); }
    busy(f, false);
  });
  // ---------- login with password (no email needed)
  $("passForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target, m = f.querySelector(".m"); msg(m, "");
    const email = $("pEmail").value.trim(), password = $("pPass").value;
    if (!email || !password) { msg(m, "Enter your email and password."); return; }
    busy(f, true);
    try { await api("/api/partner-auth/login", { method: "POST", body: { email, password } }); $("pPass").value = ""; if (window.NGPk) await window.NGPk.offer(); await load(); }
    catch (e) { msg(m, e.message); $("pPass").value = ""; }
    busy(f, false);
  });
  $("showCode").addEventListener("click", ev => { ev.preventDefault(); $("loginForm").classList.toggle("hide"); $("lEmail").value = $("pEmail").value; $("lEmail").focus(); });
  $("logoutBtn").addEventListener("click", async () => { try { await api("/api/portal/logout", { method: "POST" }); } catch (e) {} location.replace("/partner"); });

  async function load() {
    try {
      me = await api("/api/partner/me");
    } catch (e) {
      if (e.status === 403) { location.replace("/portal"); return; }
      $("loginBox").classList.remove("hide"); app.classList.add("hide"); $("who").classList.add("hide"); return;
    }
    $("loginBox").classList.add("hide"); app.classList.remove("hide");
    $("who").classList.remove("hide"); $("whoEmail").textContent = me.email;
    render();
  }

  const STEPS = [["details", "Company details"], ["documents", "Verification"], ["agreement", "Agreement"], ["review", "Activation"]];
  function stepBar() {
    const i = STEPS.findIndex(s => s[0] === me.step);
    return el("ol", { class: "steps p-steps" }, STEPS.map((s, n) => el("li", { class: n < i ? "done" : n === i ? "now" : "" }, s[1])));
  }
  function field(label, name, value, attrs) { return el("div", {}, el("label", {}, label), el("input", Object.assign({ name, value: value || "" }, attrs || {}))); }

  // Asked once after the first email-code login (and available later under "Change password").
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
      ? el("div", { class: "card" }, el("h2", {}, "Choose a password"), el("p", { class: "muted" }, "Next time you log in with your email and this password, so you do not have to wait for an email code. If you ever forget it, use \"Email me a code\" on the login page and choose a new one."), f)
      : el("div", { class: "card" }, el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, "Change password"), el("div", { style: "margin-top:10px" }, f)));
  }

  function render() {
    const p = me.partner;
    if (!me.hasPassword) { app.replaceChildren(el("div", { class: "p-wrap" }, el("div", { class: "card" }, el("h1", { style: "margin:0 0 4px" }, p.legal_name || p.name), el("p", { class: "muted", style: "margin:0" }, "NextGen partner portal")), passwordCard(true))); return; }
    const head = el("div", { class: "card" }, el("h1", { style: "margin:0 0 4px" }, p.legal_name || p.name), el("p", { class: "muted", style: "margin:0" }, "NextGen partner portal"));
    if (me.step === "suspended") { app.replaceChildren(el("div", { class: "p-wrap" }, head, el("div", { class: "card" }, el("p", {}, "This partner account is paused. Please contact NextGen at info@nextgenca.co.uk.")))); return; }
    if (me.step === "active") { app.replaceChildren(el("div", { class: "p-wrap ph-wide" }, dashboard())); return; }
    const body = { details: detailsCard, documents: docsCard, agreement: agreementCard, review: reviewCard }[me.step]();
    app.replaceChildren(el("div", { class: "p-wrap" }, head, stepBar(), body));
  }

  // ---------- step 1: company details ----------
  function detailsCard() {
    const p = me.partner, m = el("div", { class: "m", role: "status" });
    const f = el("form", { novalidate: true },
      el("div", { class: "grid2" },
        field("Legal name of the company *", "legal_name", p.legal_name || p.name, { maxlength: 150, required: true }),
        field("Company registration number", "company_no", p.company_no, { maxlength: 40 }),
        field("Country of registration *", "country", p.country, { maxlength: 60, required: true }),
        field("Website", "website", p.website, { maxlength: 150 }),
        field("Full name of a director *", "director_name", p.director_name, { maxlength: 120, required: true }),
        field("Phone", "phone", p.phone, { maxlength: 40 })),
      el("label", {}, "Professional body or anti-money-laundering supervisor, and membership number" + (me.plan === "outsourcing" ? " *" : " (if any)")), el("input", { name: "aml_supervisor", maxlength: 200, value: p.aml_supervisor || "", placeholder: "e.g. ACCA 1234567, or ICAEW firm C001234567" }),
      el("label", {}, "Registered address *"), el("textarea", { name: "address", style: "min-height:70px", maxlength: 300 }, p.address || ""),
      el("p", { style: "margin-top:14px" }, el("button", { class: "btn gold", type: "submit" }, "Save and continue")), m);
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); busy(f, true); msg(m, "");
      try { await api("/api/partner/company", { method: "POST", body: Object.fromEntries(new FormData(f)) }); await load(); }
      catch (e) { msg(m, e.message); busy(f, false); }
    });
    return el("div", { class: "card" }, el("h2", {}, "1. Company details"),
      el("p", { class: "muted" }, "NextGen is a regulated UK firm, so we check the firms we work with as well as their applicants. These details also go into the partnership agreement."), f);
  }

  // ---------- step 2: verification documents ----------
  function docList(withLinks) {
    return me.docs.length ? me.docs.map(d => el("div", { class: "p-doc" },
      el("span", {}, el("b", {}, me.docKinds[d.kind] || d.kind), " · " + d.filename + " (" + size(d.size || 0) + ")"),
      withLinks ? el("a", { href: "/api/partner/documents/" + d.id }, "Download") : el("span", { class: "muted" }, date(d.uploaded_at))))
      : el("p", { class: "muted" }, "Nothing uploaded yet.");
  }
  function docsCard() {
    const has = k => me.docs.some(d => d.kind === k);
    const m = el("div", { class: "m", role: "status" });
    const kind = el("select", { name: "kind" }, Object.entries(me.docKinds).map(([k, v]) => el("option", { value: k, selected: k === (has("certificate") ? "director_id" : "certificate") }, v)));
    const file = el("input", { type: "file", name: "file", accept: ".pdf,.jpg,.jpeg,.png,.heic,.webp" });
    const f = el("form", { novalidate: true }, el("div", { class: "grid2" }, el("div", {}, el("label", {}, "What is this document?"), kind), el("div", {}, el("label", {}, "File (PDF or photo, up to 20 MB)"), file)),
      el("p", { style: "margin-top:14px" }, el("button", { class: "btn", type: "submit" }, "Upload")), m);
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); msg(m, "");
      if (!file.files[0]) { msg(m, "Choose a file first."); return; }
      busy(f, true);
      try { const fd = new FormData(); fd.append("kind", kind.value); fd.append("file", file.files[0]); await api("/api/partner/documents", { method: "POST", body: fd }); await load(); }
      catch (e) { msg(m, e.message); busy(f, false); }
    });
    const idOk = has("director_id") || me.kyc === "Approved";
    const need = (k, t) => { const done = k === "director_id" ? idOk : has(k); return el("li", { style: done ? "color:var(--ok);font-weight:700" : "" }, (done ? "✓ " : "") + t); };
    const km = el("div", { class: "m", role: "status" });
    const kbtn = el("button", { class: "btn gold", type: "button", onclick: async () => {
      kbtn.disabled = true;
      try { const r = await api("/api/partner/kyc/start", { method: "POST", body: {} }); location.href = r.url; }
      catch (e) { msg(km, e.message); kbtn.disabled = false; }
    } }, "Check the director's ID online (photo ID + selfie)");
    const idBox = me.idCheck && !idOk ? el("div", { style: "margin:14px 0;padding:14px;background:#fafbfd;border:1px solid var(--rule);border-radius:6px" },
      el("p", { style: "margin:0 0 10px" }, el("b", {}, "Director's identity. "), "The quickest way: the director named in step 1 takes a photo of their ID and a selfie on their phone. It takes about two minutes."),
      me.kyc && me.kyc !== "Approved" ? el("p", { class: "p-note" }, "Last check: " + me.kyc + (/(declin|abandon|expired)/i.test(me.kyc) ? ". You can try again, or upload the photo ID below instead." : ". If you have just finished it, wait a moment and press Refresh.")) : "",
      el("div", { class: "p-row" }, kbtn, el("button", { class: "btn small", type: "button", onclick: load }, "↻ Refresh")), km,
      el("p", { class: "p-note", style: "margin-bottom:0" }, "Or upload a copy of the photo ID with the form below.")) : "";
    return el("div", { class: "card" }, el("h2", {}, "2. Verification"),
      el("p", { class: "muted" }, "Please upload both documents. They are stored securely and only NextGen staff can see them."),
      el("ul", {}, need("certificate", "Company registration certificate (or an official extract from your company register)"), need("director_id", "Identity of the director named in step 1 (online ID check, or a copy of their passport or national ID card)")),
      idBox, docList(false), el("hr", { style: "border:0;border-top:1px solid var(--rule);margin:16px 0" }), f);
  }

  // ---------- step 3: agreement ----------
  function agreementCard() {
    const m = el("div", { class: "m", role: "status" });
    const name = el("input", { name: "name", maxlength: 120, value: me.partner.director_name || "" }), title = el("input", { name: "title", maxlength: 80, placeholder: "e.g. Director" });
    const tick = el("input", { type: "checkbox", style: "width:auto" });
    const f = el("form", { novalidate: true },
      el("div", { class: "grid2" }, el("div", {}, el("label", {}, "Your full name (this is your signature) *"), name), el("div", {}, el("label", {}, "Your position in the company *"), title)),
      el("label", { class: "row", style: "font-weight:600;margin-top:12px" }, tick, " I have read the agreement, I am authorised to sign for " + (me.partner.legal_name || me.partner.name) + ", and I agree to it."),
      el("p", { style: "margin-top:14px" }, el("button", { class: "btn gold", type: "submit" }, "Sign the agreement")), m);
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); busy(f, true); msg(m, "");
      try { await api("/api/partner/agreement", { method: "POST", body: { name: name.value, title: title.value, agree: tick.checked } }); await load(); }
      catch (e) { msg(m, e.message); busy(f, false); }
    });
    return el("div", { class: "card" }, el("h2", {}, "3. Partnership agreement"),
      el("p", { class: "muted" }, "Please read it in full. Your prices are in the Schedule at the end."),
      el("div", { class: "p-agree", tabindex: "0" }, me.agreement), el("div", { style: "margin-top:16px" }, f));
  }

  function reviewCard() {
    return el("div", { class: "card" }, el("h2", {}, "4. Activation"),
      el("p", {}, "Thank you. The agreement was signed by ", el("b", {}, me.partner.signed_name || ""), " on " + date(me.partner.signed_at) + "."),
      el("p", {}, "We are checking your company details and documents. You will get an email as soon as your account is active, and then you can top up your balance and submit applicants here."),
      el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, "Read the signed agreement"), el("div", { class: "p-agree", style: "margin-top:10px" }, me.agreement)),
      el("h3", { style: "margin-top:18px" }, "Your documents"), docList(true));
  }

  // Upload records and write to NextGen on one job
  function taskTools(oc) {
    const um = el("div", { class: "m", role: "status" });
    const file = el("input", { type: "file", multiple: true });
    const ub = el("button", { class: "btn small", type: "button", onclick: async () => {
      if (!file.files.length) { msg(um, "Choose one or more files."); return; }
      ub.disabled = true; let done = 0;
      try { for (const f of file.files) { const fd = new FormData(); fd.append("file", f); await api("/api/partner/cases/" + oc.id + "/docs", { method: "POST", body: fd }); done++; } await load(); }
      catch (e) { msg(um, (done ? done + " uploaded. " : "") + e.message); ub.disabled = false; }
    } }, "Upload files");
    const rm = el("div", { class: "m", role: "status" });
    const txt = el("textarea", { style: "min-height:70px", maxlength: 2000, placeholder: oc.status === "Query" ? "Your answer to our question" : "Message to NextGen about this " + (oc.is_task ? "job" : "case") });
    const rb = el("button", { class: "btn small" + (oc.status === "Query" ? " gold" : ""), type: "button", onclick: async () => {
      rb.disabled = true;
      try { await api("/api/partner/cases/" + oc.id + "/reply", { method: "POST", body: { text: txt.value } }); await load(); }
      catch (e) { msg(rm, e.message); rb.disabled = false; }
    } }, oc.status === "Query" ? "Send answer" : "Send message");
    return el("div", { class: "grid2", style: "margin-top:14px" },
      el("div", {}, el("b", {}, oc.is_task ? "Upload records for this job" : "Send us a file for this case"), el("p", { class: "p-note" }, oc.is_task ? "Bank statements, invoices, last year's accounts, exports from your software. PDF, Excel, CSV, Word or photos, up to 20 MB each." : "Anything we need for this case. PDF, Excel, CSV, Word or photos, up to 20 MB each."), file, el("p", { style: "margin-top:8px" }, ub), um),
      el("div", {}, el("b", {}, oc.status === "Query" ? "Answer our question" : "Write to us"), txt, el("p", { style: "margin-top:8px" }, rb), rm));
  }

  // ---------- active: dashboard ----------
  function dashboard() {
    const out = me.plan === "outsourcing", prepaid = me.billing === "prepaid";
    const W = out ? { one: "job", many: "jobs", who: "Client" } : { one: "case", many: "cases", who: "Applicant" };
    const p = me.partner, open = me.cases.filter(c => !["Completed", "Cancelled"].includes(c.status));
    const waiting = me.cases.filter(c => c.status === "Waiting for payment");
    const cheapest = Math.min(...Object.values(me.prices).filter(s => s.on).map(s => s.fee + s.gov));
    const FILTERS = { all: ["All", () => true], open: ["Open", c => !["Completed", "Cancelled"].includes(c.status)], completed: ["Completed", c => c.status === "Completed"], waiting: ["Waiting for payment", c => c.status === "Waiting for payment"] };
    const go = f => { caseFilter = f; openCase = null; render(); window.PShell.open("cases"); };
    const tile = (cls, big, label, onclick, on) => el("button", { type: "button", class: "p-tile " + cls + (on ? " on" : ""), onclick }, el("b", {}, big), el("span", {}, label));
    const kpis = el("div", { class: "p-kpis" },
      tile(prepaid ? (me.balance < cheapest ? "low" : "") : (me.balance < 0 ? "low" : ""), prepaid ? gbp(me.balance) : me.balance < 0 ? gbp(-me.balance) : gbp(me.balance),
        prepaid ? "Prepaid balance · top up" : me.balance < 0 ? "Amount due · pay" : me.billing === "fixed" ? "Account in credit · fixed fee " + gbp(me.fixedFee) + " a month" : "Nothing to pay · " + me.billingLabel.toLowerCase(),
        () => window.PShell.open("money")),
      tile("", String(open.length), "Open " + W.many + " · view", () => go("open"), caseFilter === "open"),
      tile("", String(me.completed), (out ? "Completed" : "Completed (price review at 50)") + " · view", () => go("completed"), caseFilter === "completed"),
      tile(waiting.length ? "low" : "", String(waiting.length), (prepaid ? "Waiting for payment" : "On hold for payment") + " · view", () => go("waiting"), caseFilter === "waiting"));

    // new applicant
    const m = el("div", { class: "m", role: "status" });
    const priceText = s => me.billing === "fixed" ? "" : s.fee ? " – " + gbp(s.fee) + (s.gov ? " + " + gbp(s.gov) + " government fee" : "") : " – fee confirmed before we start";
    const svc = el("select", { name: "service" }, Object.entries(me.prices).filter(([, s]) => s.on).map(([k, s]) => el("option", { value: k }, s.label + priceText(s))));
    const consent = el("input", { type: "checkbox", style: "width:auto" });
    const payNote = { submit: prepaid ? "The fee is taken from your balance when you send the job." : "The fee is added to your account when you send the job.", completion: "The fee is added to your " + (me.billing === "weekly" ? "weekly" : "monthly") + " invoice when the job is completed.", never: "Covered by your fixed monthly fee." }[me.chargeAt];
    const jm = el("div", { class: "m", role: "status" });
    const jf = el("form", { novalidate: true },
      el("label", {}, "Service *"), svc,
      el("div", { class: "grid2" }, field("Your client's name, or your reference for them *", "client_label", "", { maxlength: 120 }), field("Period", "period", "", { maxlength: 80, placeholder: "e.g. YE 31 Mar 2026, or Oct 2026" }),
        field("Needed by", "due_date", "", { type: "date" })),
      el("label", {}, "Instructions for NextGen"), el("textarea", { name: "note", style: "min-height:80px", maxlength: 2000, placeholder: "What you need, anything unusual, software used, who to ask if we have a query." }),
      el("p", { style: "margin-top:14px" }, el("button", { class: "btn gold", type: "submit" }, "Send job")),
      el("p", { class: "p-note" }, payNote + " After sending, upload the records for the job. Your client stays yours: we never contact them."), jm);
    jf.addEventListener("submit", async ev => {
      ev.preventDefault(); busy(jf, true); msg(jm, "");
      try {
        const r = await api("/api/partner/cases", { method: "POST", body: Object.fromEntries(new FormData(jf)) });
        caseFilter = "all"; await load();
        const made = me.cases.find(c => c.ref === r.ref); if (made) { openCase = made.id; render(); }
        window.PShell.open(made ? "cases" : "new");
        const box = app.querySelector("#newMsg");
        if (box) msg(box, r.started ? r.ref + " sent. Now upload the records for it in the tracker below." : r.ref + " saved, but it cannot start yet: " + (prepaid ? "your balance does not cover it (" + gbp(r.needed) + " needed). It starts automatically after your next top-up." : "your account is over its credit limit. It starts automatically once a payment is received."), r.started);
        const t = document.getElementById("tracker"); if (t) t.scrollIntoView({ behavior: "smooth", block: "start" });
      } catch (e) { msg(jm, e.message); busy(jf, false); }
    });
    const f = out ? jf : el("form", { novalidate: true },
      el("label", {}, "Service *"), svc,
      el("div", { class: "grid2" }, field("Applicant's full name *", "applicant_name", "", { maxlength: 120 }), field("Applicant's email *", "applicant_email", "", { type: "email" }),
        field("Applicant's mobile", "applicant_phone", "", { maxlength: 40 }), field("Note for NextGen (optional)", "note", "", { maxlength: 1000 })),
      el("label", { class: "row", style: "font-weight:600;margin-top:12px" }, consent, " The applicant has agreed to their details being shared with NextGen for this registration."),
      el("p", { style: "margin-top:14px" }, el("button", { class: "btn gold", type: "submit" }, "Submit applicant")),
      el("p", { class: "p-note" }, (prepaid ? "The fee is taken from your balance when you submit. " : "The fee is added to your account when you submit. ") + "We then email the applicant a secure link for their ID check. If they do not complete it within " + me.refundDays + " days, the fee " + (prepaid ? "goes back to your balance." : "is credited back.")), m);
    if (!out) f.addEventListener("submit", async ev => {
      ev.preventDefault(); busy(f, true); msg(m, "");
      try {
        const body = Object.fromEntries(new FormData(f)); body.consent = consent.checked;
        const r = await api("/api/partner/cases", { method: "POST", body });
        await load();
        const box = app.querySelector("#newMsg");
        if (box) msg(box, r.started ? r.ref + " submitted. The applicant has been emailed their ID check link." : r.ref + " saved, but your balance does not cover it yet (" + gbp(r.needed) + " needed). It starts automatically after your next top-up.", r.started);
      } catch (e) { msg(m, e.message); busy(f, false); }
    });

    const bank = me.bank && me.bank.account_number
      ? el("div", { class: "p-bank" }, el("span", {}, "Account name"), el("span", {}, me.bank.account_name || ""), el("span", {}, "Sort code"), el("span", {}, me.bank.sort_code || ""),
          el("span", {}, "Account number"), el("span", {}, me.bank.account_number), el("span", {}, "Your reference"), el("span", {}, me.bank.reference), me.bank.bank_name ? [el("span", {}, "Bank"), el("span", {}, me.bank.bank_name)] : "")
      : el("p", { class: "muted" }, "Please ask NextGen for the bank details. Your payment reference is " + (me.bank ? me.bank.reference : "") + ".");

    const shown = me.cases.filter(FILTERS[caseFilter][1]);
    const cases = table([
      ["No.", c => el("b", {}, c.ref)],
      [W.who, c => el("span", {}, c.applicant_name, c.is_task ? "" : [el("br"), el("small", { class: "muted" }, c.applicant_email)])],
      ["Service", c => el("span", {}, c.service_label, c.period ? el("div", { class: "p-note" }, c.period) : "", c.due_date ? el("div", { class: "p-note" }, "Needed by " + date(c.due_date)) : "")],
      ["Status", c => el("span", {}, pill(c.status), c.status_note ? el("div", { class: "p-note" }, c.status_note) : "")],
      ["Updated", c => dt(c.updated_at)],
      ["", c => el("button", { class: "btn small", type: "button", onclick: () => { openCase = openCase === c.id ? null : c.id; render(); const t = document.getElementById("tracker"); if (t) t.scrollIntoView({ behavior: "smooth", block: "nearest" }); } }, openCase === c.id ? "Close" : "Track")],
    ], shown, me.cases.length ? "Nothing in this view." : out ? "No jobs yet. Send your first job above." : "No cases yet. Submit your first applicant above.");
    const filterBar = el("div", { class: "p-row", style: "margin-bottom:10px" }, Object.entries(FILTERS).map(([k, v]) =>
      el("button", { type: "button", class: "p-chip" + (caseFilter === k ? " on" : ""), onclick: () => { caseFilter = k; openCase = null; render(); } }, v[0] + " " + me.cases.filter(v[1]).length)));

    // ----- tracker for one case: where it is, what happened and when
    let tracker = "";
    const oc = me.cases.find(c => c.id === openCase);
    if (oc) {
      const FLOW = oc.is_task ? ["Submitted", "In progress", "Ready for review", "Completed"] : ["Submitted", "ID check sent", "ID verified", "Registration submitted", "Completed"];
      const HELP = { "Waiting for payment": prepaid ? "Your balance does not cover this yet. It starts automatically after your next top-up." : "Your account is over its credit limit. This starts automatically once a payment is received.",
        Submitted: oc.is_task ? "We have the job. Upload the records below if you have not yet; we start as soon as they are complete." : "We have the case.", "In progress": "We are working on it.", Query: "We have a question. Please answer it below so we can continue.",
        "Ready for review": "The work is ready. Download it below, review it, and tell us here if anything needs changing.",
        "ID check sent": "The applicant has been emailed their secure ID check link. Nothing more can happen until they complete it.", "ID verified": "The applicant passed the ID check. We are preparing the registration.",
        "Registration submitted": "We have submitted the registration. We are waiting for HMRC or Companies House.", Completed: "Finished. The result and any documents are below.",
        "On hold": "We need something before we can continue. See the note.", Cancelled: "This case was cancelled." };
      const at = FLOW.indexOf(oc.status);
      const stepsBox = el("ol", { class: "steps p-track" }, FLOW.map((st, n) => el("li", { class: at >= 0 ? (n < at || oc.status === "Completed" ? "done" : n === at ? "now" : "") : "", "data-step": st }, st)));
      const hist = el("div", { id: "trackHist" }, el("p", { class: "muted" }, "Loading history…"));
      tracker = el("div", { class: "p-trackbox", id: "tracker" },
        el("div", { class: "p-row", style: "justify-content:space-between" }, el("h3", { style: "margin:0" }, oc.ref + " · " + oc.applicant_name), pill(oc.status)),
        el("p", { class: "muted", style: "margin:4px 0 14px" }, [oc.service_label, oc.period, oc.due_date ? "needed by " + date(oc.due_date) : "", oc.applicant_email, oc.applicant_phone,
          me.billing === "fixed" ? "covered by your fixed fee" : "fee " + (oc.fee_pence + oc.gov_pence ? gbp(oc.fee_pence + oc.gov_pence) : "to be confirmed") + (oc.refunded ? " (returned)" : oc.charged ? "" : me.chargeAt === "completion" ? " (invoiced on completion)" : " (not taken yet)")].filter(Boolean).join(" · ")),
        stepsBox,
        el("p", { class: ["On hold", "Waiting for payment", "Cancelled", "Query"].includes(oc.status) ? "msg err" : "msg ok" }, HELP[oc.status] || "", oc.status_note ? " " + oc.status_note : ""),
        oc.result ? el("p", {}, el("b", {}, "Result: "), oc.result) : "",
        (oc.docs || []).filter(d => d.from_us).length ? el("div", {}, el("b", {}, "From NextGen"), oc.docs.filter(d => d.from_us).map(d => el("div", { class: "p-doc" }, el("span", {}, d.title + " (" + size(d.size || 0) + ")"), el("a", { href: "/api/partner/cases/docs/" + d.id }, "Download")))) : "",
        (oc.docs || []).filter(d => !d.from_us).length ? el("div", { style: "margin-top:10px" }, el("b", {}, "Your files"), oc.docs.filter(d => !d.from_us).map(d => el("div", { class: "p-doc" }, el("span", {}, d.title + " (" + size(d.size || 0) + ")"), el("a", { href: "/api/partner/cases/docs/" + d.id }, "Download")))) : "",
        !["Completed", "Cancelled"].includes(oc.status) ? taskTools(oc) : "",
        el("h4", { style: "margin:16px 0 6px" }, "History"), hist);
      api("/api/partner/cases/" + oc.id).then(r => {
        const box = document.getElementById("trackHist"); if (!box) return;
        box.replaceChildren(table([["When", e => dt(e.at)], ["What", e => e.status + (e.note ? " – " + e.note : "")]], r.events, "Nothing yet."));
        // put the date under each step it reached
        const first = {}; r.events.forEach(e => { if (!first[e.status]) first[e.status] = e.at; });
        document.querySelectorAll("#tracker .p-track li").forEach(li => { const d = first[li.dataset.step]; if (d) li.append(el("small", {}, dt(d))); });
      }).catch(() => { const box = document.getElementById("trackHist"); if (box) box.replaceChildren(el("p", { class: "muted" }, "History could not be loaded. Press Refresh.")); });
    }

    // ----- several applicants at once
    const bm = el("div", { class: "m", role: "status" });
    const btxt = el("textarea", { style: "min-height:110px;font-family:ui-monospace,monospace;font-size:.85rem", placeholder: out ? "o_vat_return, ABC Trading Ltd, Q3 2026, 2026-12-20\no_accounts, Client ref 1042, YE 31 Mar 2026" : "sole_trader, John Smith, john@example.com, 07123456789\nltd, Mary Jones, mary@example.com" });
    const bfile = el("input", { type: "file", accept: ".csv,.txt,text/csv,text/plain" });
    bfile.addEventListener("change", async () => { if (bfile.files[0]) btxt.value = await bfile.files[0].text(); });
    const bconsent = el("input", { type: "checkbox", style: "width:auto" });
    const codes = Object.entries(me.prices).filter(([, s]) => s.on).map(([k, s]) => k + " = " + s.label).join(" · ");
    const bres = el("div", {});
    const bbtn = el("button", { class: "btn", type: "button", onclick: async () => {
      msg(bm, ""); bres.replaceChildren();
      const rows = btxt.value.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^service\s*,/i.test(l)).map(l => { const c = l.split(/\s*[,;\t]\s*/); return out ? { service: (c[0] || "").toLowerCase(), client_label: c[1] || "", period: c[2] || "", due_date: /^20\d\d-\d\d-\d\d$/.test(c[3] || "") ? c[3] : "", note: c.slice(4).join(", ") } : { service: (c[0] || "").toLowerCase(), applicant_name: c[1] || "", applicant_email: c[2] || "", applicant_phone: c[3] || "", note: c.slice(4).join(", ") }; });
      if (!rows.length) { msg(bm, "Add at least one line."); return; }
      if (!confirm("Send " + rows.length + " " + (rows.length === 1 ? W.one : W.many) + "?")) return;
      bbtn.disabled = true;
      try {
        const r = await api("/api/partner/cases/bulk", { method: "POST", body: { rows, consent: bconsent.checked } });
        const res = r.results;
        await load();
        const box = app.querySelector("#bulkRes");
        if (box) box.replaceChildren(el("p", { class: "msg ok" }, r.created + " of " + res.length + " created."), table([[W.who, x => x.applicant_name + (x.applicant_email ? " <" + x.applicant_email + ">" : "")], ["Result", x => x.ok ? x.ref + (x.started ? (out ? " – sent" : " – ID link sent") : " – waiting for payment") : "Not created: " + x.error]], res, ""));
      } catch (e) { msg(bm, e.message); bbtn.disabled = false; }
    } }, "Submit all");
    const bulk = el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, out ? "Send several jobs at once" : "Submit several applicants at once"),
      el("p", { class: "p-note" }, (out ? "One job per line: service code, client name or reference, period, deadline as YYYY-MM-DD (optional). " : "One applicant per line: service code, full name, email, mobile (optional). ") + "Up to 50. Or choose a .csv file. Service codes: " + codes),
      btxt, el("p", {}, bfile),
      out ? "" : el("label", { class: "row", style: "font-weight:600" }, bconsent, " All these applicants have agreed to their details being shared with NextGen."),
      el("p", { style: "margin-top:10px" }, bbtn), bm, el("div", { id: "bulkRes" }), bres);

    // ----- top-up by card
    const cm = el("div", { class: "m", role: "status" });
    const camt = el("input", { inputmode: "decimal", placeholder: "e.g. 250", "aria-label": "Amount in pounds", style: "max-width:160px" });
    const cf = me.cardFee || { bp: 0, fixed: 0 };
    const feeOf = pence => cf.bp > 0 ? Math.ceil((pence + cf.fixed) / (1 - cf.bp / 10000)) - pence : 0;
    const csum = el("p", { class: "p-note", style: "font-weight:700;color:var(--ink)", "aria-live": "polite" });
    const showSum = () => {
      const pence = Math.round(Number(String(camt.value).replace(/[£,\s]/g, "")) * 100);
      csum.textContent = pence >= 2000 && pence <= 500000 ? (cf.bp > 0 ? "Top-up " + gbp(pence) + " + card fee " + gbp(feeOf(pence)) + " = you pay " + gbp(pence + feeOf(pence)) + ". " + gbp(pence) + " is added to your balance." : "You pay " + gbp(pence) + " and " + gbp(pence) + " is added to your balance.") : "";
    };
    camt.addEventListener("input", showSum);
    const cbtn = el("button", { class: "btn gold", type: "button", onclick: async () => {
      msg(cm, ""); cbtn.disabled = true;
      try { const r = await api("/api/partner/topup", { method: "POST", body: { amount: camt.value } }); location.href = r.url; }
      catch (e) { msg(cm, e.message); cbtn.disabled = false; }
    } }, "Pay by card");
    const cardBox = me.card ? el("div", { style: "margin-bottom:16px" }, el("h3", { style: "margin:0 0 6px" }, "By card (added straight away)"),
      el("div", { class: "p-row" }, el("span", {}, "£"), camt, cbtn), csum, el("p", { class: "p-note" }, "Any amount from £20 to £5,000. " + (cf.bp > 0 ? "A card processing fee of " + (cf.bp / 100) + "% + " + cf.fixed + "p is added on top, so the full top-up reaches your balance. There is no fee if you pay by bank transfer. " : "") + "You pay on Stripe's secure page; your balance is updated as soon as the payment is confirmed."), cm) : "";
    const paidNote = /[?&]topup=ok/.test(location.search) ? el("p", { class: "msg ok" }, "Thank you. Your card payment is being confirmed; the balance updates within a minute. Press Refresh if you do not see it yet.") : "";

    // ----- statement download
    const msel = el("select", { "aria-label": "Month", style: "width:auto" }, (me.months || []).map(mm => el("option", { value: mm }, new Date(mm + "-01T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric" }))));
    const stmt = (me.months || []).length ? el("p", { class: "p-row" }, "Download a month as a spreadsheet file (CSV): ", msel,
      el("button", { class: "btn small", type: "button", onclick: () => { location.href = "/api/partner/statement.csv?month=" + encodeURIComponent(msel.value); } }, "Download")) : "";

    // ----- API key
    const am = el("div", { class: "m", role: "status" }), ashow = el("div", {});
    const apiBox = el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, "API for your own system (optional)"),
      el("p", { class: "p-note" }, "Your system can submit applicants and read case statuses directly. " + (me.apiKey ? "Current key: " + me.apiKey.hint + " (made " + date(me.apiKey.created_at) + (me.apiKey.last_used ? ", last used " + dt(me.apiKey.last_used) : ", not used yet") + ")." : "No key has been made yet.")),
      el("p", {}, el("button", { class: "btn small", type: "button", onclick: async () => {
        if (!confirm(me.apiKey ? "Make a new key? The current key stops working immediately." : "Make an API key?")) return;
        try { const r = await api("/api/partner/apikey", { method: "POST", body: {} });
          ashow.replaceChildren(el("p", { class: "msg ok" }, "Copy this key now. It is shown only once and we cannot show it again:"), el("pre", { style: "user-select:all;white-space:pre-wrap;word-break:break-all;background:#f6f8fb;padding:10px;border-radius:6px" }, r.key)); }
        catch (e) { msg(am, e.message); }
      } }, me.apiKey ? "Make a new key" : "Make an API key")), am, ashow,
      el("pre", { style: "white-space:pre-wrap;font-size:.8rem;background:#f6f8fb;padding:12px;border-radius:6px" },
        "Base URL: https://nextgenca.co.uk/api/partner-api/v1\nHeader:   Authorization: Bearer YOUR_KEY\n\nGET  /balance             your balance and prices (pence)\nGET  /cases               all cases, newest first (?status=Completed)\nGET  /cases/P-0001        one case with its history\n" + (out ? "POST /cases               send a job, JSON body:\n  { \"service\": \"o_vat_return\", \"client_label\": \"ABC Trading Ltd\",\n    \"period\": \"Q3 2026\", \"due_date\": \"2026-12-20\", \"note\": \"instructions\" }" : "POST /cases               submit an applicant, JSON body:\n  { \"service\": \"sole_trader\", \"applicant_name\": \"John Smith\",\n    \"applicant_email\": \"john@example.com\", \"applicant_phone\": \"07123456789\",\n    \"consent\": true }") + "\n\nService codes: " + Object.keys(me.prices).filter(k => me.prices[k].on).join(", ") + ". Keep the key on your server; never put it in a web page or app."));

    const ledger = table([
      ["Date", l => dt(l.at)],
      ["What", l => ({ topup: "Top-up", charge: "Case fee", refund: "Returned", adjust: "Balance adjustment" }[l.kind] || l.kind) + (l.note ? " – " + l.note : "")],
      ["Amount", l => el("span", { class: l.amount_pence >= 0 ? "p-plus" : "p-minus" }, (l.amount_pence >= 0 ? "+" : "−") + gbp(Math.abs(l.amount_pence)))],
    ], me.ledger, "No payments yet.");

    const due = !prepaid && me.balance < 0;
    const lowBal = prepaid && me.balance < cheapest;
    const queries = me.cases.filter(c => c.status === "Query" || c.status === "Ready for review").length;
    const done = me.cases.filter(c => c.status === "Completed").length;
    const S = window.PShell;
    const openFilter = f => () => { caseFilter = f; openCase = null; render(); S.open("cases"); };
    return S.build({
      key: "partner", portalName: "Partner portal", title: p.legal_name || p.name,
      subtitle: (out ? "Outsourcing partner" : "White-label partner") + " · " + me.billingLabel,
      headRight: el("button", { class: "btn small line", type: "button", onclick: load }, "↻ Refresh"),
      top: [paidNote],
      tiles: [
        { icon: "new", label: out ? "Send a job" : "Submit applicant", sub: out ? "Accounts, VAT, payroll…" : "Fee from " + (isFinite(cheapest) ? gbp(cheapest) : "—"), open: "new" },
        { icon: "work", label: "Track " + W.many, sub: open.length ? open.length + " open" : "Nothing open", count: open.length, open: openFilter("open") },
        queries ? { icon: "action", label: "Needs your reply", sub: queries + " " + (queries === 1 ? W.one : W.many), count: queries, hot: true, open: openFilter("open") } : null,
        { icon: "clock", label: prepaid ? "Waiting for payment" : "On hold", sub: waiting.length ? waiting.length + " " + (waiting.length === 1 ? W.one : W.many) : "None", count: waiting.length, hot: waiting.length > 0, open: openFilter("waiting") },
        { icon: "done", label: "Completed", sub: done + " " + (done === 1 ? W.one : W.many), open: openFilter("completed") },
        { icon: "wallet", label: prepaid ? "Balance & top-up" : "Account & payment", sub: prepaid ? gbp(me.balance) + (lowBal ? " · top up" : "") : due ? gbp(-me.balance) + " due" : "Nothing due", hot: lowBal || due, open: "money" },
        { icon: "statement", label: "Statement", sub: "Monthly CSV download", open: "statement" },
        { icon: "money", label: "Your prices", sub: Object.values(me.prices).filter(x => x.on).length + " services", open: "prices" },
        { icon: "letter", label: "Agreement", sub: "Signed " + date(p.signed_at), open: "account" },
        { icon: "code", label: "API", sub: me.apiKey ? "Key " + me.apiKey.hint : "Connect your system", open: "api" },
        { icon: "lock", label: "Login & security", sub: "Password, passkey", open: "account" },
      ],
      sections: [
        { id: "new", label: out ? "Send a job" : "Submit applicant", icon: "new", nodes: [el("div", { class: "card" }, el("h2", {}, out ? "Send a job" : "Submit an applicant"), el("div", { id: "newMsg" }), f, el("hr", { style: "border:0;border-top:1px solid var(--rule);margin:16px 0" }), bulk)] },
        { id: "cases", label: "Your " + W.many, icon: "work", badge: queries || 0, nodes: [kpis, el("div", { class: "card", id: "casesCard" }, el("h2", {}, "Your " + W.many), filterBar, cases, tracker)] },
        { id: "money", label: prepaid ? "Balance & top-up" : "Pay your account", icon: "wallet", badge: lowBal || due ? "!" : 0, nodes: [el("div", { class: "card", id: "topupCard" }, el("h2", {}, prepaid ? "Top up your balance" : "Pay your account"),
          el("p", {}, el("b", {}, prepaid ? "Balance: " + gbp(me.balance) + ". " : me.billingLabel + ". "), prepaid ? "" : me.balance < 0 ? "Amount due now: " + gbp(-me.balance) + "." : "Nothing is due at the moment.", me.creditLimit ? " Credit limit: " + gbp(me.creditLimit) + "." : ""),
          cardBox, me.card ? el("h3", { style: "margin:0 0 6px" }, "By bank transfer (no fee)") : "",
          el("p", {}, "Pay any amount by bank transfer using your reference. We add it to your balance as soon as it arrives and email you a confirmation."), bank)] },
        { id: "statement", label: "Statement", icon: "statement", nodes: [el("div", { class: "card" }, el("h2", {}, "Statement"), stmt, ledger)] },
        { id: "prices", label: "Prices", icon: "money", nodes: [el("div", { class: "card" }, el("h2", {}, "Your prices"), el("p", { class: "muted" }, me.billing === "fixed" ? "Covered by your fixed monthly fee of " + gbp(me.fixedFee) + "." : "Agreed in your partnership agreement. Ask us if you need a service that is not listed."),
          table([["Service", x => x.label], ["Our fee", x => me.billing === "fixed" ? "Included" : x.fee ? gbp(x.fee) : "Quoted"], ["Government fee", x => x.gov ? gbp(x.gov) : "—"]], Object.values(me.prices).filter(x => x.on), "No services set yet."))] },
        { id: "api", label: "API", icon: "code", nodes: [el("div", { class: "card" }, apiBox)] },
        { id: "account", label: "Agreement & login", icon: "lock", nodes: [
          el("div", { class: "card" }, el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, "Partnership agreement (signed " + date(p.signed_at) + " by " + (p.signed_name || "") + ")"), el("div", { class: "p-agree", style: "margin-top:10px" }, me.agreement))),
          passwordCard(false), window.NGPk ? window.NGPk.manageCard() : null] },
      ],
    });
  }

  load();
})();
