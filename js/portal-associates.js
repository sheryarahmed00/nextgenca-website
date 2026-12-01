// Admin: Outsourcing tab (associates we give work to). All values inserted with textContent via P.el.
(function () {
  const { api, el, msg, date, size, pill, table, busy, chatBox } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("tAssoc")) return;
  const gbp = p => p == null ? "–" : "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dt = v => v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  const STATUS = { invited: "Invited", review: "Ready to check", active: "Active", suspended: "Paused" };
  const spill = (a, step) => el("span", { class: "pill ps-" + (a.status === "invited" && a.signed_at ? "review" : a.status) }, a.status === "active" ? "Active" : a.status === "suspended" ? "Paused" : a.signed_at ? "Ready to check" : a.details_at ? "Registering" : "Invited");
  const margin = (cf, fee) => cf == null ? el("span", { class: "muted" }, "–") : el("span", { class: cf - fee >= 0 ? "a-margin" : "a-loss" }, gbp(cf - fee) + (cf ? " (" + Math.round((cf - fee) * 100 / cf) + "%)" : ""));
  let loaded = false, meta = { statuses: [], services: [], payTerms: {}, steps: [] }, openId = null, openJobId = null, chats = [], clients = null;
  const stopChats = () => { chats.forEach(c => c.stop()); chats = []; };

  const jobCols = withAssoc => [
    ["Job", j => el("span", {}, el("b", {}, j.ref), el("br"), el("small", {}, j.service), j.unread ? el("span", { class: "badge-new" }, j.unread + " new") : null)],
    withAssoc ? ["Associate", j => j.associate_name] : null,
    ["Client", j => el("span", {}, j.client_label, j.period ? el("br") : null, j.period ? el("small", { class: "muted" }, j.period) : null)],
    ["Due", j => j.due_date ? date(j.due_date) : "–"],
    ["Status", j => pill(j.status)],
    ["Client pays us", j => gbp(j.client_fee_pence)],
    ["We pay associate", j => gbp(j.fee_pence)],
    ["Our margin", j => margin(j.client_fee_pence, j.fee_pence)],
    ["", j => el("button", { class: "btn small", type: "button", onclick: () => { if (withAssoc) openId = j.associate_id; showJob(j.id); } }, "Open")],
  ].filter(Boolean);

  async function load() {
    try {
      const r = await api("/api/admin/associates"); meta = r;
      const attention = r.items.reduce((n, a) => n + (a.signed_at && a.status !== "active" && a.status !== "suspended" ? 1 : 0) + a.to_review + a.unread, 0);
      $("assocCount").textContent = attention ? "(" + attention + ")" : "";
      $("assocBox").replaceChildren(table([
        ["Associate", a => el("span", {}, el("b", {}, a.name), a.company ? " · " + a.company : "", el("br"), el("small", { class: "muted" }, a.email))],
        ["Status", a => spill(a)],
        ["Open jobs", a => String(a.open_jobs) + (a.to_review ? " · " + a.to_review + " to review" : "")],
        ["Approved, not paid", a => a.due ? el("b", {}, gbp(a.due)) : "–"],
        ["Messages", a => a.unread ? el("span", { class: "badge-new" }, a.unread + " new") : "–"],
        ["", a => el("button", { class: "btn small", type: "button", onclick: () => open(a.id) }, "Open")],
      ], r.items, "No associates yet. Invite the first one above."));
      const tot = r.jobs.reduce((t, j) => ({ cf: t.cf + (j.client_fee_pence || 0), fee: t.fee + j.fee_pence }), { cf: 0, fee: 0 });
      $("assocJobs").replaceChildren(r.jobs.length ? el("p", { class: "muted" }, `${r.jobs.length} open · clients pay us ${gbp(tot.cf)} · we pay associates ${gbp(tot.fee)} · margin ${gbp(tot.cf - tot.fee)}`) : "", table(jobCols(true), r.jobs, "No open outsourced jobs."));
    } catch (e) { msg($("assocBox"), e.message); }
  }

  function showList() { stopChats(); openId = null; openJobId = null; $("assocView").replaceChildren(); $("assocList").classList.remove("hide"); load(); }

  async function open(id) {
    stopChats(); openId = id; openJobId = null;
    let d; try { d = await api("/api/admin/associates/" + id); } catch (e) { alert(e.message); return; }
    $("assocList").classList.add("hide");
    const a = d.associate, m = el("div", { class: "m", role: "status" });
    const post = async (path, confirmText) => { if (confirmText && !confirm(confirmText)) return; try { await api("/api/admin/associates/" + id + "/" + path, { method: "POST" }); if (path === "remove") { showList(); return; } open(id); } catch (e) { msg(m, e.message); } };
    const buttons = el("div", { class: "p-row" },
      a.status !== "active" && a.signed_at ? el("button", { class: "btn gold", type: "button", onclick: () => post("activate", "Activate " + a.name + "? Check their documents and ID first.") }, "Activate") : null,
      a.status === "active" ? el("button", { class: "btn line small", type: "button", onclick: () => post("suspend", "Pause " + a.name + "? They will not be able to work on jobs.") }, "Pause") : null,
      a.status === "suspended" ? el("button", { class: "btn small", type: "button", onclick: () => post("activate") }, "Activate again") : null,
      !a.signed_at ? el("button", { class: "btn line small", type: "button", onclick: () => post("resend").then(() => msg(m, "Invitation sent again.", true)) }, "Send invitation again") : null,
      el("button", { class: "btn danger small", type: "button", onclick: () => post("remove", "Remove " + a.name + "? They can no longer log in.") }, "Remove"));
    const steps = [["Details", !!a.details_at], ["Documents / ID", d.step !== "details" && d.step !== "documents"], ["Agreement signed", !!a.signed_at], ["Activated", a.status === "active"]];
    const info = el("div", { class: "p-bank" },
      ...[["Email", a.email], ["Phone", a.phone], ["Country", a.country], ["Address", a.address], ["Professional body", [a.body, a.member_no].filter(Boolean).join(" · ")], ["Work they do", a.skills],
        ["Agreement", a.signed_at ? "Signed by " + a.signed_name + " · " + dt(a.signed_at) + " · IP " + (a.signed_ip || "") : "Not signed yet"], ["Pay terms", (meta.payTerms || d.payTerms)[a.pay_terms] || ""]]
        .flatMap(([k, v]) => [el("span", {}, k), el("span", {}, v || "–")]));
    const docs = el("div", {}, d.docs.length ? d.docs.map(x => el("div", { class: "p-doc" }, el("span", {}, d.docKinds[x.kind] || x.kind), el("a", { href: "/api/admin/associates/docs/" + x.id }, "⬇ " + x.filename))) : el("p", { class: "muted" }, "No documents yet."),
      d.kyc.map(k => el("div", { class: "p-doc" }, el("span", {}, "Online ID check · " + dt(k.updated_at)), el("b", { class: k.status === "Approved" ? "p-plus" : "" }, k.status + (k.summary ? " · " + k.summary : "")))));
    const tf = el("form", { novalidate: true }, el("div", { class: "grid2" },
      el("div", {}, el("label", {}, "How we pay them"), el("select", { name: "pay_terms" }, Object.entries(d.payTerms).map(([k, v]) => el("option", { value: k, selected: k === a.pay_terms ? "" : null }, v)))),
      el("div", {}, el("label", {}, "Their bank details / payment note (only staff see this)"), el("input", { name: "pay_note", maxlength: 300, value: a.pay_note || "" }))),
      el("label", {}, "Internal notes"), el("textarea", { name: "notes", rows: 2, maxlength: 2000 }, a.notes || ""), el("p", { style: "margin-top:10px" }, el("button", { class: "btn small", type: "submit" }, "Save")), el("div", { class: "m" }));
    tf.addEventListener("submit", async ev => { ev.preventDefault(); try { await api("/api/admin/associates/" + id, { method: "PUT", body: Object.fromEntries(new FormData(tf)) }); msg(tf.querySelector(".m"), "Saved.", true); } catch (e) { msg(tf.querySelector(".m"), e.message); } });
    const mo = d.money;
    const jobsTot = d.jobs.filter(j => !["Declined", "Cancelled"].includes(j.status)).reduce((t, j) => ({ cf: t.cf + (j.client_fee_pence || 0), fee: t.fee + j.fee_pence }), { cf: 0, fee: 0 });
    const general = chatBox("/api/admin/associates/" + id + "/chat", "firm", { clientName: a.name, placeholder: "Message " + a.name + "…", empty: "No general messages yet." }); chats.push(general);
    $("assocView").replaceChildren(
      el("p", {}, el("button", { class: "btn line small", type: "button", onclick: showList }, "← All associates")),
      el("div", { class: "card" }, el("div", { class: "row", style: "justify-content:space-between;flex-wrap:wrap" }, el("h2", { style: "margin:0" }, a.name + (a.company ? " · " + a.company : "")), spill(a)),
        el("ol", { class: "steps p-steps", style: "margin-top:14px" }, steps.map(([t, done], n) => el("li", { class: done ? "done" : steps.findIndex(s => !s[1]) === n ? "now" : "" }, t))), buttons, m),
      a.status === "active" ? el("div", { class: "p-kpis" },
        el("div", {}, el("b", {}, gbp(mo.in_work)), el("span", {}, "Jobs in progress (their fees)")), el("div", {}, el("b", {}, gbp(mo.due)), el("span", {}, "Approved – we owe them")),
        el("div", {}, el("b", {}, gbp(mo.paid)), el("span", {}, "Paid to them")), el("div", {}, el("b", {}, gbp(jobsTot.cf - jobsTot.fee)), el("span", {}, "Our margin on their jobs"))) : null,
      a.status === "active" ? newJobForm(d) : null,
      el("div", { class: "card" }, el("h2", {}, "Jobs (" + d.jobs.length + ")"), table(jobCols(false), d.jobs, "No jobs yet.")),
      el("div", { class: "card" }, el("h2", {}, "Messages with " + a.name, d.generalUnread ? el("span", { class: "badge-new" }, d.generalUnread + " new") : null), general.node),
      el("div", { class: "card" }, el("h2", {}, "Details"), info, el("h3", {}, "Documents and ID check"), docs,
        d.agreement ? el("details", { style: "margin-top:12px" }, el("summary", { style: "cursor:pointer;font-weight:600" }, "Signed subcontractor agreement"), el("div", { class: "p-agree" }, d.agreement)) : null),
      el("div", { class: "card" }, el("h2", {}, "Payment and notes"), tf));
    general.start();
  }

  function newJobForm(d) {
    const svc = el("select", { name: "service" }, d.services.map(s => el("option", { value: s }, s)));
    const fee = el("input", { name: "fee", inputmode: "decimal", placeholder: "e.g. 120" }), cf = el("input", { name: "client_fee", inputmode: "decimal", placeholder: "e.g. 350" });
    const mg = el("small", { class: "muted" }, "");
    const calc = () => { const a = parseFloat(fee.value), b = parseFloat(cf.value); mg.replaceChildren(isFinite(a) && isFinite(b) ? margin(Math.round(b * 100), Math.round(a * 100)) : ""); if (isFinite(a) && isFinite(b)) mg.prepend("Our margin: "); };
    fee.addEventListener("input", calc); cf.addEventListener("input", calc);
    const cl = el("select", { name: "client_id" }, el("option", { value: "" }, "Not linked"));
    (clients ? Promise.resolve(clients) : api("/api/admin/clients").then(r => (clients = r.items))).then(list => list.forEach(c => cl.append(el("option", { value: c.id }, c.name + (c.company ? " · " + c.company : ""))))).catch(() => {});
    const label = el("input", { name: "client_label", maxlength: 150, placeholder: "Client name, or a code like CL-104 to keep them anonymous" });
    cl.addEventListener("change", () => { if (!label.value && cl.value) label.value = cl.options[cl.selectedIndex].textContent; });
    const m = el("div", { class: "m", role: "status" });
    const f = el("form", { novalidate: true },
      el("div", { class: "grid2" },
        el("div", {}, el("label", {}, "Service *"), svc), el("div", {}, el("label", {}, "Link to our client (only we see this)"), cl),
        el("div", {}, el("label", {}, "Client name or code the associate sees *"), label), el("div", {}, el("label", {}, "Period / year"), el("input", { name: "period", maxlength: 80, placeholder: "e.g. Year ended 31 March 2026" })),
        el("div", {}, el("label", {}, "Needed by"), el("input", { name: "due_date", type: "date" })),
        el("div", {}, el("label", {}, "We pay the associate (£) *"), fee),
        el("div", {}, el("label", {}, "Client pays us for this (£) – only we see this"), cf, mg)),
      el("label", {}, "Instructions for the associate"), el("textarea", { name: "instructions", rows: 4, maxlength: 4000, placeholder: "What to do, software, access, anything to watch out for" }),
      el("label", {}, "What they must deliver"), el("textarea", { name: "deliverables", rows: 2, maxlength: 2000, placeholder: "e.g. Draft accounts PDF, CT600 working, trial balance in Excel, list of queries" }),
      el("div", { class: "grid2" }, el("div", {}, el("label", {}, "Records to send them (up to 10 files)"), el("input", { type: "file", name: "file", multiple: true, accept: ".pdf,.jpg,.jpeg,.png,.xlsx,.xls,.csv,.docx,.doc,.txt" }))),
      el("p", { style: "margin-top:12px" }, el("button", { class: "btn gold", type: "submit" }, "Offer this job")), m);
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); busy(f, true); msg(m, "");
      try { const r = await api("/api/admin/associates/" + openId + "/jobs", { method: "POST", body: new FormData(f) }); msg(m, r.ref + " offered. The associate has been emailed.", true); setTimeout(() => open(openId), 800); }
      catch (e) { msg(m, e.message); busy(f, false); }
    });
    return el("div", { class: "card" }, el("details", {}, el("summary", { style: "cursor:pointer;font-weight:700;font-size:1.05rem" }, "+ Offer a new job"), el("div", { style: "margin-top:12px" }, f)));
  }

  async function showJob(jobId) {
    stopChats(); openJobId = jobId;
    let d; try { d = await api("/api/admin/associates/jobs/" + jobId); } catch (e) { alert(e.message); return; }
    $("assocList").classList.add("hide");
    const j = d.job, m = el("div", { class: "m", role: "status" });
    openId = j.associate_id;
    const put = async (body, conf) => { if (conf && !confirm(conf)) return; msg(m, ""); try { await api("/api/admin/associates/jobs/" + jobId, { method: "PUT", body }); showJob(jobId); } catch (e) { msg(m, e.message); } };
    const cur = j.status === "Query" || j.status === "Changes requested" ? "In progress" : j.status, ci = d.steps.indexOf(cur);
    const when = { Offered: j.created_at, Accepted: j.accepted_at, "Submitted for review": j.submitted_at, Approved: j.approved_at, Paid: j.paid_at };
    const track = el("ol", { class: "steps a-track" }, d.steps.map((s, n) => el("li", { class: n < ci || (n === ci && ["Approved", "Paid"].includes(s)) ? "done" : n === ci ? "now" : "" }, s, when[s] && n <= ci ? el("small", {}, date(when[s])) : null)));
    const note = el("textarea", { rows: 2, maxlength: 2000, placeholder: "Note to the associate (needed for changes or a question)" });
    const quick = el("div", { class: "p-row", style: "margin-top:8px" },
      j.status === "Submitted for review" ? el("button", { class: "btn gold", type: "button", onclick: () => put({ status: "Approved", note: note.value }, "Approve the work? The associate's fee " + gbp(j.fee_pence) + " becomes payable.") }, "Approve work") : null,
      ["Submitted for review", "In progress", "Accepted"].includes(j.status) ? el("button", { class: "btn", type: "button", onclick: () => { if (!note.value.trim()) { msg(m, "Write what needs changing in the note."); return; } put({ status: "Changes requested", note: note.value }); } }, "Ask for changes") : null,
      !["Approved", "Paid", "Declined", "Cancelled"].includes(j.status) ? el("button", { class: "btn line", type: "button", onclick: () => { if (!note.value.trim()) { msg(m, "Write your question in the note."); return; } put({ status: "Query", note: note.value }); } }, "Ask a question") : null,
      j.status === "Approved" ? el("button", { class: "btn gold", type: "button", onclick: () => { const ref = prompt("Mark " + gbp(j.fee_pence) + " as paid. Payment reference (optional):", ""); if (ref !== null) put({ status: "Paid", paid_ref: ref, note: note.value }); } }, "Mark as paid") : null,
      !["Paid", "Cancelled"].includes(j.status) ? el("button", { class: "btn danger small", type: "button", onclick: () => put({ status: "Cancelled", note: note.value }, "Cancel " + j.ref + "? The associate is told to stop and delete the client files.") }, "Cancel job") : null);
    const feeIn = el("input", { inputmode: "decimal", value: (j.fee_pence / 100).toFixed(2) }), cfIn = el("input", { inputmode: "decimal", value: j.client_fee_pence == null ? "" : (j.client_fee_pence / 100).toFixed(2) }), dueIn = el("input", { type: "date", value: j.due_date || "" });
    const fm = el("div", { class: "m" });
    const money = el("div", { class: "a-box" }, el("h3", {}, "Money on this job (you can change it until it is paid)"),
      el("div", { class: "a-money" }, el("span", {}, "Client pays us"), el("b", {}, gbp(j.client_fee_pence)), el("span", {}), el("span", {}, "We pay associate"), el("b", {}, gbp(j.fee_pence)), el("span", {}), el("span", {}, "Our margin"), margin(j.client_fee_pence, j.fee_pence), el("span", {})),
      el("div", { class: "grid2" }, el("div", {}, el("label", {}, "We pay associate (£)"), feeIn), el("div", {}, el("label", {}, "Client pays us (£)"), cfIn), el("div", {}, el("label", {}, "Needed by"), dueIn)),
      el("p", { style: "margin-top:8px" }, el("button", { class: "btn small", type: "button", disabled: j.status === "Paid" ? "" : null, onclick: async () => { try { await api("/api/admin/associates/jobs/" + jobId, { method: "PUT", body: { fee: feeIn.value, client_fee: cfIn.value, due_date: dueIn.value } }); showJob(jobId); } catch (e) { msg(fm, e.message); } } }, "Save amounts")), fm);
    const fileLink = f => el("div", {}, el("a", { href: "/api/admin/associates/jobs/files/" + f.id }, "⬇ " + f.title), el("span", { class: "muted" }, " · " + size(f.size) + " · " + dt(f.uploaded_at)));
    const ours = d.files.filter(f => f.side === "nextgen"), theirs = d.files.filter(f => f.side === "associate");
    const up = el("form", { novalidate: true }, el("input", { type: "file", name: "file", multiple: true, accept: ".pdf,.jpg,.jpeg,.png,.xlsx,.xls,.csv,.docx,.doc,.txt" }), el("input", { name: "file_title", maxlength: 120, placeholder: "What is it? (optional)", style: "margin-top:6px" }),
      el("p", { style: "margin-top:8px" }, el("button", { class: "btn small", type: "submit" }, "Send to associate")), el("div", { class: "m" }));
    up.addEventListener("submit", async ev => { ev.preventDefault(); if (!up.file.files[0]) return; busy(up, true); try { await api("/api/admin/associates/jobs/" + jobId + "/files", { method: "POST", body: new FormData(up) }); showJob(jobId); } catch (e) { msg(up.querySelector(".m"), e.message); busy(up, false); } });
    const chat = chatBox("/api/admin/associates/" + j.associate_id + "/chat?job=" + jobId, "firm", { clientName: j.associate_name, placeholder: "Message " + j.associate_name + " about " + j.ref + "…", empty: "No messages on this job yet." }); chats.push(chat);
    $("assocView").replaceChildren(
      el("p", {}, el("button", { class: "btn line small", type: "button", onclick: () => open(j.associate_id) }, "← " + j.associate_name), " ", el("button", { class: "btn line small", type: "button", onclick: showList }, "All associates")),
      el("div", { class: "card" }, el("div", { class: "row", style: "justify-content:space-between;flex-wrap:wrap" }, el("h2", { style: "margin:0" }, j.ref + " · " + j.service), pill(j.status)),
        el("p", { class: "muted" }, [j.associate_name, j.client_label + (d.client ? " (our client: " + d.client.name + ")" : ""), j.period, j.due_date ? "Needed by " + date(j.due_date) : null].filter(Boolean).join(" · ")),
        el("div", { class: "p-trackbox" }, track, j.status_note ? el("p", { class: "pnote" }, el("b", {}, "Last note: "), j.status_note) : null, note, quick, m), money),
      el("div", { class: "card" }, el("h2", {}, "Their work (" + theirs.length + ")"), theirs.length ? el("div", { class: "a-files" }, theirs.map(fileLink)) : el("p", { class: "muted" }, "Nothing uploaded yet.")),
      el("div", { class: "card" }, el("h2", {}, "What we sent"), el("div", { class: "a-box" }, el("h3", {}, "Instructions"), el("p", { style: "white-space:pre-wrap;margin:0" }, j.instructions || "–")),
        el("div", { class: "a-box" }, el("h3", {}, "Deliverables"), el("p", { style: "white-space:pre-wrap;margin:0" }, j.deliverables || "–")),
        el("div", { class: "a-box" }, el("h3", {}, "Our files (" + ours.length + ")"), ours.length ? el("div", { class: "a-files" }, ours.map(fileLink)) : null, up)),
      el("div", { class: "card" }, el("h2", {}, "Chat about " + j.ref), chat.node),
      el("div", { class: "card" }, el("h2", {}, "History"), el("div", { class: "a-hist" }, d.events.slice().reverse().map(e => el("div", {}, el("span", { class: "muted" }, dt(e.at) + " · " + (e.by || "") + " · "), e.status ? el("b", {}, e.status + (e.note ? ": " : "")) : null, e.note || "")))));
    chat.start();
  }

  $("newAssocBtn").addEventListener("click", () => $("newAssocForm").classList.toggle("hide"));
  $("newAssocForm").addEventListener("submit", async ev => {
    ev.preventDefault(); const f = ev.target, m = f.querySelector(".m"); busy(f, true); msg(m, "");
    try { await api("/api/admin/associates", { method: "POST", body: Object.fromEntries(new FormData(f)) }); f.reset(); msg(m, "Invitation sent. You will be emailed when they have signed the agreement.", true); load(); }
    catch (e) { msg(m, e.message); }
    busy(f, false);
  });
  document.addEventListener("admin-refresh", () => { if (loaded && !openId && !openJobId) load(); });
  document.querySelector('[data-tab="tAssoc"]').addEventListener("click", () => { loaded = true; if (!openId && !openJobId) load(); });
  setTimeout(() => api("/api/admin/associates").then(r => { const n = r.items.reduce((t, a) => t + (a.signed_at && a.status !== "active" && a.status !== "suspended" ? 1 : 0) + a.to_review + a.unread, 0); $("assocCount").textContent = n ? "(" + n + ")" : ""; }).catch(() => {}), 2000);
})();
