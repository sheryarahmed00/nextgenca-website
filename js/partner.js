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
        await load();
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
    try { await api("/api/partner-auth/login", { method: "POST", body: { email, password } }); $("pPass").value = ""; await load(); }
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
    if (me.step === "active") { app.replaceChildren(el("div", { class: "p-wrap" }, dashboard())); return; }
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

  // ---------- active: dashboard ----------
  function dashboard() {
    const p = me.partner, open = me.cases.filter(c => !["Completed", "Cancelled"].includes(c.status));
    const waiting = me.cases.filter(c => c.status === "Waiting for payment");
    const cheapest = Math.min(...Object.values(me.prices).filter(s => s.on).map(s => s.fee + s.gov));
    const FILTERS = { all: ["All cases", () => true], open: ["Open cases", c => !["Completed", "Cancelled"].includes(c.status)], completed: ["Completed", c => c.status === "Completed"], waiting: ["Waiting for payment", c => c.status === "Waiting for payment"] };
    const go = f => { caseFilter = f; openCase = null; render(); const t = document.getElementById("casesCard"); if (t) t.scrollIntoView({ behavior: "smooth", block: "start" }); };
    const tile = (cls, big, label, onclick, on) => el("button", { type: "button", class: "p-tile " + cls + (on ? " on" : ""), onclick }, el("b", {}, big), el("span", {}, label));
    const kpis = el("div", { class: "p-kpis" },
      tile(me.balance < cheapest ? "low" : "", gbp(me.balance), "Prepaid balance · top up", () => { const t = document.getElementById("topupCard"); if (t) t.scrollIntoView({ behavior: "smooth", block: "start" }); }),
      tile("", String(open.length), "Open cases · view", () => go("open"), caseFilter === "open"),
      tile("", String(me.completed), "Completed (price review at 50) · view", () => go("completed"), caseFilter === "completed"),
      tile(waiting.length ? "low" : "", String(waiting.length), "Waiting for payment · view", () => go("waiting"), caseFilter === "waiting"));

    // new applicant
    const m = el("div", { class: "m", role: "status" });
    const svc = el("select", { name: "service" }, Object.entries(me.prices).filter(([, s]) => s.on).map(([k, s]) => el("option", { value: k }, s.label + " – " + gbp(s.fee) + (s.gov ? " + " + gbp(s.gov) + " government fee" : ""))));
    const consent = el("input", { type: "checkbox", style: "width:auto" });
    const f = el("form", { novalidate: true },
      el("label", {}, "Service *"), svc,
      el("div", { class: "grid2" }, field("Applicant's full name *", "applicant_name", "", { maxlength: 120 }), field("Applicant's email *", "applicant_email", "", { type: "email" }),
        field("Applicant's mobile", "applicant_phone", "", { maxlength: 40 }), field("Note for NextGen (optional)", "note", "", { maxlength: 1000 })),
      el("label", { class: "row", style: "font-weight:600;margin-top:12px" }, consent, " The applicant has agreed to their details being shared with NextGen for this registration."),
      el("p", { style: "margin-top:14px" }, el("button", { class: "btn gold", type: "submit" }, "Submit applicant")),
      el("p", { class: "p-note" }, "The fee is taken from your balance when you submit. We then email the applicant a secure link for their ID check. If they do not complete it within " + me.refundDays + " days, the fee goes back to your balance."), m);
    f.addEventListener("submit", async ev => {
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
      ["Applicant", c => el("span", {}, c.applicant_name, el("br"), el("small", { class: "muted" }, c.applicant_email))],
      ["Service", c => c.service_label],
      ["Status", c => el("span", {}, pill(c.status), c.status_note ? el("div", { class: "p-note" }, c.status_note) : "")],
      ["Updated", c => dt(c.updated_at)],
      ["", c => el("button", { class: "btn small", type: "button", onclick: () => { openCase = openCase === c.id ? null : c.id; render(); const t = document.getElementById("tracker"); if (t) t.scrollIntoView({ behavior: "smooth", block: "nearest" }); } }, openCase === c.id ? "Close" : "Track")],
    ], shown, me.cases.length ? "No cases in this view." : "No cases yet. Submit your first applicant above.");
    const filterBar = el("div", { class: "p-row", style: "margin-bottom:10px" }, Object.entries(FILTERS).map(([k, v]) =>
      el("button", { type: "button", class: "p-chip" + (caseFilter === k ? " on" : ""), onclick: () => { caseFilter = k; openCase = null; render(); } }, v[0] + " " + me.cases.filter(v[1]).length)));

    // ----- tracker for one case: where it is, what happened and when
    let tracker = "";
    const oc = me.cases.find(c => c.id === openCase);
    if (oc) {
      const FLOW = ["Submitted", "ID check sent", "ID verified", "Registration submitted", "Completed"];
      const HELP = { "Waiting for payment": "Your balance does not cover this case yet. It starts automatically after your next top-up.", Submitted: "We have the case and the fee has been taken from your balance.",
        "ID check sent": "The applicant has been emailed their secure ID check link. Nothing more can happen until they complete it.", "ID verified": "The applicant passed the ID check. We are preparing the registration.",
        "Registration submitted": "We have submitted the registration. We are waiting for HMRC or Companies House.", Completed: "Finished. The result and any documents are below.",
        "On hold": "We need something before we can continue. See the note.", Cancelled: "This case was cancelled." };
      const at = FLOW.indexOf(oc.status);
      const stepsBox = el("ol", { class: "steps p-track" }, FLOW.map((st, n) => el("li", { class: at >= 0 ? (n < at || oc.status === "Completed" ? "done" : n === at ? "now" : "") : "", "data-step": st }, st)));
      const hist = el("div", { id: "trackHist" }, el("p", { class: "muted" }, "Loading history…"));
      tracker = el("div", { class: "p-trackbox", id: "tracker" },
        el("div", { class: "p-row", style: "justify-content:space-between" }, el("h3", { style: "margin:0" }, oc.ref + " · " + oc.applicant_name), pill(oc.status)),
        el("p", { class: "muted", style: "margin:4px 0 14px" }, oc.service_label + " · " + oc.applicant_email + (oc.applicant_phone ? " · " + oc.applicant_phone : "") + " · fee " + gbp(oc.fee_pence + oc.gov_pence) + (oc.refunded ? " (returned)" : oc.charged ? "" : " (not taken yet)")),
        stepsBox,
        el("p", { class: ["On hold", "Waiting for payment", "Cancelled"].includes(oc.status) ? "msg err" : "msg ok" }, HELP[oc.status] || "", oc.status_note ? " " + oc.status_note : ""),
        oc.result ? el("p", {}, el("b", {}, "Result: "), oc.result) : "",
        (oc.docs || []).length ? el("div", {}, el("b", {}, "Documents"), oc.docs.map(d => el("div", { class: "p-doc" }, el("span", {}, d.title + " (" + size(d.size || 0) + ")"), el("a", { href: "/api/partner/cases/docs/" + d.id }, "Download")))) : "",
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
    const btxt = el("textarea", { style: "min-height:110px;font-family:ui-monospace,monospace;font-size:.85rem", placeholder: "sole_trader, John Smith, john@example.com, 07123456789\nltd, Mary Jones, mary@example.com" });
    const bfile = el("input", { type: "file", accept: ".csv,.txt,text/csv,text/plain" });
    bfile.addEventListener("change", async () => { if (bfile.files[0]) btxt.value = await bfile.files[0].text(); });
    const bconsent = el("input", { type: "checkbox", style: "width:auto" });
    const codes = Object.entries(me.prices).filter(([, s]) => s.on).map(([k, s]) => k + " = " + s.label).join(" · ");
    const bres = el("div", {});
    const bbtn = el("button", { class: "btn", type: "button", onclick: async () => {
      msg(bm, ""); bres.replaceChildren();
      const rows = btxt.value.split(/\r?\n/).map(l => l.trim()).filter(l => l && !/^service\s*,/i.test(l)).map(l => { const c = l.split(/\s*[,;\t]\s*/); return { service: (c[0] || "").toLowerCase(), applicant_name: c[1] || "", applicant_email: c[2] || "", applicant_phone: c[3] || "", note: c.slice(4).join(", ") }; });
      if (!rows.length) { msg(bm, "Add at least one line."); return; }
      if (!confirm("Submit " + rows.length + " applicant" + (rows.length === 1 ? "" : "s") + "? The fees are taken from your balance.")) return;
      bbtn.disabled = true;
      try {
        const r = await api("/api/partner/cases/bulk", { method: "POST", body: { rows, consent: bconsent.checked } });
        const res = r.results;
        await load();
        const box = app.querySelector("#bulkRes");
        if (box) box.replaceChildren(el("p", { class: "msg ok" }, r.created + " of " + res.length + " created."), table([["Applicant", x => x.applicant_name + " <" + x.applicant_email + ">"], ["Result", x => x.ok ? x.ref + (x.started ? " – ID link sent" : " – waiting for payment") : "Not created: " + x.error]], res, ""));
      } catch (e) { msg(bm, e.message); bbtn.disabled = false; }
    } }, "Submit all");
    const bulk = el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, "Submit several applicants at once"),
      el("p", { class: "p-note" }, "One applicant per line: service code, full name, email, mobile (optional). Up to 50. Or choose a .csv file. Service codes: " + codes),
      btxt, el("p", {}, bfile),
      el("label", { class: "row", style: "font-weight:600" }, bconsent, " All these applicants have agreed to their details being shared with NextGen."),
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
        "Base URL: https://nextgenca.co.uk/api/partner-api/v1\nHeader:   Authorization: Bearer YOUR_KEY\n\nGET  /balance             your balance and prices (pence)\nGET  /cases               all cases, newest first (?status=Completed)\nGET  /cases/P-0001        one case with its history\nPOST /cases               submit an applicant, JSON body:\n  { \"service\": \"sole_trader\", \"applicant_name\": \"John Smith\",\n    \"applicant_email\": \"john@example.com\", \"applicant_phone\": \"07123456789\",\n    \"consent\": true }\n\nService codes: " + Object.keys(me.prices).filter(k => me.prices[k].on).join(", ") + ". Keep the key on your server; never put it in a web page or app."));

    const ledger = table([
      ["Date", l => dt(l.at)],
      ["What", l => ({ topup: "Top-up", charge: "Case fee", refund: "Returned" }[l.kind] || l.kind) + (l.note ? " – " + l.note : "")],
      ["Amount", l => el("span", { class: l.amount_pence >= 0 ? "p-plus" : "p-minus" }, (l.amount_pence >= 0 ? "+" : "−") + gbp(Math.abs(l.amount_pence)))],
    ], me.ledger, "No payments yet.");

    return [
      el("div", { class: "card" }, el("div", { class: "p-row", style: "justify-content:space-between" }, el("div", {}, el("h1", { style: "margin:0 0 4px" }, p.legal_name || p.name), el("p", { class: "muted", style: "margin:0" }, "NextGen partner portal")),
        el("button", { class: "btn small", type: "button", onclick: load }, "↻ Refresh"))),
      kpis,
      paidNote,
      el("div", { class: "card" }, el("h2", {}, "Submit an applicant"), el("div", { id: "newMsg" }), f, el("hr", { style: "border:0;border-top:1px solid var(--rule);margin:16px 0" }), bulk),
      el("div", { class: "card", id: "casesCard" }, el("h2", {}, "Your cases"), filterBar, cases, tracker),
      el("div", { class: "card", id: "topupCard" }, el("h2", {}, "Top up your balance"),
        cardBox, me.card ? el("h3", { style: "margin:0 0 6px" }, "By bank transfer (no fee)") : "",
        el("p", {}, "Pay any amount by bank transfer using your reference. We add it to your balance as soon as it arrives and email you a confirmation."), bank),
      el("div", { class: "card" }, el("h2", {}, "Statement"), stmt, ledger),
      el("div", { class: "card" }, apiBox),
      passwordCard(false),
      el("div", { class: "card" }, el("details", {}, el("summary", { style: "cursor:pointer;font-weight:600" }, "Partnership agreement (signed " + date(p.signed_at) + " by " + (p.signed_name || "") + ")"), el("div", { class: "p-agree", style: "margin-top:10px" }, me.agreement))),
    ];
  }

  load();
})();
