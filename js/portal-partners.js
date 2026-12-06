// Admin: Partners tab. All values inserted with textContent via P.el.
(function () {
  const { api, el, msg, date, size, pill, table, busy } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("tPartners")) return;
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dt = v => v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  const STATUS = { invited: "Invited", registering: "Registering", review: "Ready to review", active: "Active", suspended: "Paused" };
  const spill = s => el("span", { class: "pill ps-" + s }, STATUS[s] || s);
  let loaded = false, meta = { caseStatuses: [] }, openId = null, reopen = null;
  // styles for the case window
  document.head.append(el("style", {}, `
    dialog.cx{border:0;border-radius:14px;padding:0;width:min(720px,94vw);max-height:90vh;overflow:auto;box-shadow:0 20px 60px rgba(11,27,52,.35)}
    dialog.cx::backdrop{background:rgba(11,27,52,.45)}
    .cx-head{display:flex;justify-content:space-between;gap:12px;align-items:flex-start;padding:20px 24px;background:var(--mist);border-bottom:1px solid var(--rule);position:sticky;top:0;z-index:1}
    .cx-head h2{margin:2px 0}.cx-ref{font-size:.8rem;font-weight:700;color:var(--gold);letter-spacing:.04em;text-transform:uppercase}
    .cx-right{display:flex;gap:10px;align-items:center}.cx-x{border:0;background:none;font-size:1.2rem;cursor:pointer;color:var(--muted)}
    .cx-sec{padding:18px 24px;border-bottom:1px solid var(--rule)}.cx-sec h3{margin:0 0 4px;font-size:1.1rem}.cx-sub{margin:0 0 12px;font-size:.88rem}
    .cx-sec label{display:grid;gap:4px;font-weight:600;font-size:.88rem;margin-bottom:10px}
    .cx-grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:560px){.cx-grid{grid-template-columns:1fr}}
    .cx-prog{display:flex;align-items:center;gap:12px;margin-bottom:10px}.cx-bar{flex:1;height:8px;background:var(--rule);border-radius:99px;overflow:hidden}.cx-bar i{display:block;height:100%;background:var(--ok)}
    .cx-list{list-style:none;margin:0 0 12px;padding:0;border:1px solid var(--rule);border-radius:10px}
    .cx-list li{display:flex;align-items:center;gap:10px;padding:10px 12px;border-bottom:1px solid var(--rule)}.cx-list li:last-child{border-bottom:0}
    .cx-list li.done .cx-item span{color:var(--muted);text-decoration:line-through}
    .cx-sec label.cx-item{display:flex;align-items:center;gap:10px;flex:1;margin:0;font-weight:500;font-size:.95rem;cursor:pointer}.cx-item input{width:18px;height:18px}
    .cx-when{font-size:.8rem;white-space:nowrap}.cx-list li:not(.done) .cx-when{color:var(--warn);font-weight:600}
    .cx-del{border:0;background:none;color:var(--err);cursor:pointer;font-size:.95rem;padding:2px 6px}
    .cx-add{display:flex;gap:8px;margin-bottom:12px}.cx-add input{flex:1}.cx-actions{display:flex;flex-wrap:wrap;gap:8px}
  `));

  async function load() {
    document.querySelectorAll("dialog.cx").forEach(d => { if (d.open) d.close(); d.remove(); });
    try {
      const r = await api("/api/admin/partners");
      meta = r;
      const review = r.items.filter(p => p.status === "review").length, ready = r.queue.filter(c => c.status === "ID verified").length;
      $("partnerCount").textContent = review + ready ? "(" + (review + ready) + ")" : "";
      $("partnersBox").replaceChildren(table([
        ["Partner", p => el("span", {}, el("b", {}, p.name), el("br"), el("small", { class: "muted" }, p.email))],
        ["Plan", p => el("span", {}, p.plan === "outsourcing" ? "Outsourcing" : "White-label", el("br"), el("small", { class: "muted" }, (r.billings[p.billing] || "").replace(/ \(.*/, "")))],
        ["Status", p => spill(p.status)],
        ["Balance", p => p.balance < 0 ? el("span", { class: "p-minus" }, "Owes " + gbp(-p.balance)) : gbp(p.balance)],
        ["Cases", p => p.open_cases + " open · " + p.completed + " completed"],
        ["", p => el("div", { class: "p-row", style: "gap:6px;flex-wrap:nowrap" },
          el("button", { class: "btn small", type: "button", onclick: () => open(p.id) }, "Open"),
          el("button", { class: "btn small danger", type: "button", title: "Delete partner", onclick: async ev => {
            if (!confirm("Delete " + p.name + " completely?\n\nTheir logins, cases, documents and history are removed and cannot be brought back. A partner with payments or a balance cannot be deleted (use Pause).")) return;
            const b = ev.currentTarget; b.disabled = true;
            try { await api("/api/admin/partners/" + p.id, { method: "DELETE" }); await load(); }
            catch (e) { b.disabled = false; window.alert(e.message); }
          } }, "Delete"))],
      ], r.items, "No partners yet."));
      $("partnerQueue").replaceChildren(caseTable(r.queue, true));
    } catch (e) { msg($("partnersBox"), e.message); }
    if (openId) await open(openId);
    // after sending or removing a document, show the same case again with the updated list
    if (reopen) { const b = document.querySelector('button[data-case="' + reopen + '"]'); reopen = null; if (b) b.click(); }
  }

  function caseTable(list, showPartner) {
    return table([
      ["No.", c => el("b", { style: "cursor:pointer;text-decoration:underline", title: "Open case", onclick: ev => { const d = ev.target.closest("tr").querySelector("button[data-case]"); if (d) d.click(); } }, c.ref)],
      ...(showPartner ? [["Partner", c => c.partner_name]] : []),
      ["Applicant / client", c => el("span", { style: "cursor:pointer", title: "Open case", onclick: ev => { if (ev.target.closest("a,button")) return; const d = ev.target.closest("tr").querySelector("button[data-case]"); if (d) d.click(); } }, el("b", { style: "text-decoration:underline" }, c.applicant_name), c.is_task ? el("div", { class: "p-note" }, "the firm's own client") : [el("br"), el("small", { class: "muted" }, c.applicant_email + (c.applicant_phone ? " · " + c.applicant_phone : ""))])],
      ["Service", c => el("span", {}, c.service_label, c.period ? el("div", { class: "p-note" }, c.period) : "", c.due_date ? el("div", { class: "p-note", style: "font-weight:700" }, "Needed by " + date(c.due_date)) : "", c.note ? el("div", { class: "p-note" }, "Note: " + c.note) : "")],
      ["Status", c => el("span", {}, pill(c.status), c.status_note ? el("div", { class: "p-note" }, c.status_note) : "", c.result ? el("div", { class: "p-note" }, "Result: " + c.result) : "")],
      ["Fee", c => gbp(c.fee_pence + c.gov_pence) + (c.refunded ? " (returned)" : c.charged ? "" : c.started ? " (not billed yet)" : " (waiting)")],
      ["", c => caseEdit(c)],
    ], list, "Nothing here.");
  }

  function caseEdit(c) {
    const st = el("select", { "aria-label": "Status" }, meta.caseStatuses.map(s => el("option", { value: s, selected: s === c.status }, s)));
    const note = el("input", { placeholder: "Note the partner sees (needed for On hold)", maxlength: 500, value: c.status_note || "" });
    const res = el("input", { placeholder: "Result, e.g. UTR sent / company no. 12345678", maxlength: 300, value: c.result || "" });
    const fee = c.charged ? null : el("input", { inputmode: "decimal", "aria-label": "Fee", placeholder: "Fee (£), can be changed until billed", value: (c.fee_pence / 100).toFixed(2) });
    const m = el("div", { class: "m", role: "status" });
    const save = el("button", { class: "btn small", type: "button", onclick: async () => {
      save.disabled = true;
      try { await api("/api/admin/partners/cases/" + c.id, { method: "PUT", body: Object.assign({ status: st.value, note: note.value, result: res.value }, fee ? { fee: fee.value } : {}) }); await load(); }
      catch (e) { msg(m, e.message); save.disabled = false; }
    } }, "Save");
    const refund = c.charged && !c.refunded ? el("button", { class: "btn small danger", type: "button", onclick: async () => {
      if (!confirm("Cancel " + c.ref + " and return " + gbp(c.fee_pence + c.gov_pence) + " to the partner's balance?")) return;
      try { await api("/api/admin/partners/cases/" + c.id + "/refund", { method: "POST", body: { note: note.value } }); await load(); } catch (e) { msg(m, e.message); }
    } }, "Cancel + return fee") : "";
    // a document for the partner (certificate, HMRC confirmation)
    const dtitle = el("input", { placeholder: "Document name, e.g. Certificate of incorporation", maxlength: 120 }), dfile = el("input", { type: "file" });
    const dbtn = el("button", { class: "btn small", type: "button", onclick: async () => {
      if (!dfile.files[0]) { msg(m, "Choose a file."); return; }
      dbtn.disabled = true;
      try { const fd = new FormData(); fd.append("title", dtitle.value); fd.append("file", dfile.files[0]); await api("/api/admin/partners/cases/" + c.id + "/docs", { method: "POST", body: fd }); reopen = c.id; await load(); window.alert("Sent. " + (c.partner_name || "The partner") + " has been emailed and can download it in their portal."); }
      catch (e) { msg(m, e.message); dbtn.disabled = false; }
    } }, "Send document to partner");
    const docs = (c.docs || []).map(d => el("div", { class: "p-note" }, d.from_partner ? "From partner: " : "From us: ", el("a", { href: "/api/admin/partners/cases/docs/" + d.id }, "⬇ " + d.title), " · " + date(d.uploaded_at) + " ",
      el("button", { class: "cx-del", type: "button", title: "Remove document", "aria-label": "Remove " + d.title, onclick: async () => {
        if (!confirm("Remove \u201c" + d.title + "\u201d (" + date(d.uploaded_at) + ") from " + c.ref + "? The partner will no longer see it.")) return;
        try { await api("/api/admin/partners/cases/docs/" + d.id, { method: "DELETE" }); reopen = c.id; await load(); } catch (e) { msg(m, e.message); }
      } }, "✕")));
    const ck = el("div", {}, el("p", { class: "muted" }, "Loading…"));
    const sec = (title, sub, ...kids) => el("section", { class: "cx-sec" }, el("h3", {}, title), sub ? el("p", { class: "muted cx-sub" }, sub) : "", ...kids);
    const dlg = el("dialog", { class: "cx" },
      el("div", { class: "cx-head" },
        el("div", {}, el("div", { class: "cx-ref" }, c.ref + " · " + c.service_label), el("h2", {}, c.applicant_name), el("div", { class: "muted" }, [c.applicant_email, c.applicant_phone, c.partner_name ? "via " + c.partner_name : ""].filter(Boolean).join(" · "))),
        el("div", { class: "cx-right" }, pill(c.status), el("button", { class: "cx-x", type: "button", "aria-label": "Close", onclick: () => dlg.close() }, "✕"))),
      sec("1. What we need from the applicant", "Tick items as they arrive. \u201cSend reminder\u201d emails only the missing items (the partner firm is copied).", ck),
      sec("2. Case status", "The partner sees the status, note and result.",
        el("div", { class: "cx-grid" }, el("label", {}, "Status", st), fee ? el("label", {}, "Fee (£)", fee) : ""),
        el("label", {}, "Note for the partner", note), el("label", {}, "Result", res), el("div", { class: "p-row" }, save, refund)),
      sec("3. Documents", null, docs.length ? docs : el("p", { class: "muted" }, "No documents yet."),
        el("div", { class: "cx-grid" }, el("label", {}, "Document name", dtitle), el("label", {}, "File", dfile)), el("div", {}, dbtn)),
      m);
    dlg.addEventListener("click", ev => { if (ev.target === dlg) dlg.close(); });
    const openIt = () => { if (!dlg.isConnected) document.body.append(dlg); dlg.showModal(); loadChecklist(c, ck); };
    return el("button", { class: "btn small", type: "button", "data-case": c.id, onclick: openIt }, "Open case");
  }

  async function loadChecklist(c, box) {
    const m = el("div", { class: "m", role: "status" });
    let r;
    try { r = await api("/api/admin/partners/cases/" + c.id + "/checklist"); } catch (e) { box.replaceChildren(el("small", { class: "muted" }, e.message)); return; }
    if (!r.client_id) { box.replaceChildren(el("small", { class: "muted" }, "The checklist appears once the applicant has opened their portal (after the ID check link).")); return; }
    const cid = r.client_id, again = () => loadChecklist(c, box);
    const run = async (fn, okText) => { try { await fn(); if (okText) window.alert(okText); again(); } catch (e) { msg(m, e.message); } };
    const add = el("input", { placeholder: "Type an item, e.g. Copy of passport", maxlength: 150 });
    const total = r.items.length, got = r.items.filter(i => i.done_at).length, openN = total - got;
    const addIt = () => { if (add.value.trim()) run(() => api("/api/admin/clients/" + cid + "/checklist", { method: "POST", body: { labels: [add.value] } })); };
    add.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); addIt(); } });
    box.replaceChildren(
      total ? el("div", { class: "cx-prog" }, el("b", {}, got + " of " + total + " received"), el("span", { class: "cx-bar" }, el("i", { style: "width:" + Math.round(got / total * 100) + "%" }))) : "",
      total ? el("ul", { class: "cx-list" }, r.items.map(i => el("li", { class: i.done_at ? "done" : "" },
        el("label", { class: "cx-item" }, el("input", { type: "checkbox", checked: !!i.done_at, onchange: () => run(() => api("/api/admin/checklist/" + i.id, { method: "PUT", body: { done: !i.done_at } })) }), el("span", {}, i.label)),
        el("span", { class: "muted cx-when" }, i.done_at ? (i.answer ? "Answered " : "Received ") + date(i.done_at) : "Missing"),
        i.answer ? el("span", { class: "cx-answer" }, i.answer) : i.document_id ? el("a", { class: "cx-answer", href: "/api/admin/documents/" + i.document_id + "/download" }, "Open file") : null,
        el("button", { class: "cx-del", type: "button", title: "Remove item", "aria-label": "Remove " + i.label, onclick: () => { if (confirm("Remove \u201c" + i.label + "\u201d?")) run(() => api("/api/admin/checklist/" + i.id, { method: "DELETE" })); } }, "✕"))))
        : el("p", { class: "muted" }, "Nothing on the checklist yet. Press \u201cFill standard list\u201d or add items below."),
      el("div", { class: "cx-add" }, add, el("button", { class: "btn small", type: "button", onclick: addIt }, "+ Add item")),
      el("div", { class: "p-row cx-actions" },
        el("button", { class: "btn small", type: "button", onclick: () => run(() => api("/api/admin/clients/" + cid + "/checklist/auto", { method: "POST", body: {} })) }, "Fill standard list"),
        openN ? el("button", { class: "btn small gold", type: "button", onclick: () => { if (confirm("Email " + c.applicant_name + " a reminder for the " + openN + " missing item(s)? The partner firm is copied.")) run(() => api("/api/admin/clients/" + cid + "/checklist/remind", { method: "POST", body: {} }), "Reminder sent."); } }, "Send reminder (" + openN + " missing)") : el("span", { class: "msg ok", style: "margin:0" }, "Everything received")),
      m);
  }

  async function open(id) {
    openId = id;
    let r;
    try { r = await api("/api/admin/partners/" + id); } catch (e) { msg($("partnerView"), e.message); return; }
    const p = r.partner, m = el("div", { class: "m", role: "status" });
    const act = async (path, body, okText) => { try { await api("/api/admin/partners/" + id + "/" + path, { method: "POST", body: body || {} }); if (okText) msg(m, okText, true); await load(); } catch (e) { msg(m, e.message); } };
    const info = (k, v) => v ? [el("span", {}, k), el("span", {}, v)] : [];

    const head = el("div", { class: "card" },
      el("div", { class: "p-row", style: "justify-content:space-between" },
        el("div", {}, el("button", { class: "btn small", type: "button", onclick: () => { openId = null; $("partnerView").replaceChildren(); $("partnersList").classList.remove("hide"); } }, "← All partners"),
          el("h2", { style: "margin:10px 0 4px" }, p.name, " ", spill(p.status)), el("p", { class: "muted", style: "margin:0" }, "Logins: " + r.users.join(", "))),
        el("div", { class: "p-row" },
          p.status === "review" || p.status === "suspended" ? el("button", { class: "btn gold small", type: "button", onclick: () => { if (confirm("Activate " + p.name + "? They will be able to submit applicants.")) act("activate"); } }, "Activate") : "",
          p.status === "active" ? el("button", { class: "btn small danger", type: "button", onclick: () => { if (confirm("Pause " + p.name + "? They will not be able to submit applicants.")) act("suspend"); } }, "Pause") : "",
          !p.signed_at ? el("button", { class: "btn small", type: "button", onclick: () => act("resend", {}, "Registration email sent again.") }, "Resend registration email") : "",
          el("button", { class: "btn small danger", type: "button", onclick: async () => {
            if (!confirm("Delete " + p.name + " completely?\n\nTheir logins, cases, documents and history are removed and cannot be brought back. A partner with payments or a balance cannot be deleted (use Pause).")) return;
            try { await api("/api/admin/partners/" + id, { method: "DELETE" }); openId = null; $("partnerView").replaceChildren(); $("partnersList").classList.remove("hide"); await load(); }
            catch (e) { msg(m, e.message); }
          } }, "Delete partner"))),
      m,
      el("div", { class: "p-kpis", style: "margin-top:14px" },
        el("div", { class: r.balance < 0 ? "low" : "" }, el("b", {}, r.balance < 0 ? gbp(-r.balance) : gbp(r.balance)), el("span", {}, r.balance < 0 ? "Owes us" : r.billing === "prepaid" ? "Prepaid balance" : "Account balance")),
        el("div", {}, el("b", {}, String(r.cases.filter(c => !["Completed", "Cancelled"].includes(c.status)).length)), el("span", {}, "Open cases")),
        el("div", {}, el("b", {}, String(r.cases.filter(c => c.status === "Completed").length)), el("span", {}, "Completed (review at 50)")),
        el("div", {}, el("b", {}, p.signed_at ? "Signed" : "Not signed"), el("span", {}, p.signed_at ? date(p.signed_at) + " by " + p.signed_name + " (" + (p.signed_title || "") + ")" : "Agreement"))));

    // company + documents (the checks before activating)
    const company = el("div", { class: "card" }, el("h3", {}, "Company details and documents"),
      p.details_at ? el("div", { class: "p-bank" }, info("Legal name", p.legal_name), info("Registration no.", p.company_no), info("Country", p.country), info("Address", p.address), info("Website", p.website), info("Director", p.director_name), info("Phone", p.phone), info("Professional body / AML supervisor", p.aml_supervisor))
        : el("p", { class: "muted" }, "Not filled in yet."),
      r.docs.length ? r.docs.map(d => el("div", { class: "p-doc" }, el("span", {}, el("b", {}, ({ certificate: "Company certificate", director_id: "Director's ID", other: "Other" })[d.kind] || d.kind), " · " + d.filename + " (" + size(d.size || 0) + ") · " + date(d.uploaded_at)),
        el("a", { href: "/api/admin/partners/docs/" + d.id }, "Download"))) : el("p", { class: "muted" }, "No documents uploaded yet."),
      el("p", { style: "margin-top:10px" }, el("b", {}, "Director's online ID check: "), r.kyc ? r.kyc.status + (r.kyc.summary ? " – " + r.kyc.summary : "") + " (" + date(r.kyc.updated_at) + ")" : "not done (check the uploaded ID instead)"),
      r.apiKey ? el("p", { class: "p-note" }, "API key " + r.apiKey.hint + ", made " + date(r.apiKey.created_at) + (r.apiKey.last_used ? ", last used " + dt(r.apiKey.last_used) : ", not used yet")) : "",
      p.status === "review" ? el("p", { class: "msg ok", style: "margin-top:12px" }, "Check the company on its national register, compare the director's ID with the name above" + (r.plan === "outsourcing" ? ", confirm their professional body membership / AML supervision" : "") + ", then press Activate.") : "",
      p.agreement_text ? el("details", { style: "margin-top:12px" }, el("summary", { style: "cursor:pointer;font-weight:600" }, "Signed agreement"), el("div", { class: "p-agree", style: "margin-top:10px" }, p.agreement_text)) : "");

    // top-up
    const tm = el("div", { class: "m", role: "status" });
    const amt = el("input", { inputmode: "decimal", placeholder: "250", "aria-label": "Amount received" }), tnote = el("input", { placeholder: "e.g. Bank transfer 30 Nov", maxlength: 200, "aria-label": "Note" });
    const tbtn = el("button", { class: "btn", type: "button", onclick: async () => {
      if (!amt.value.trim()) { msg(tm, "Enter the amount received."); return; }
      if (!confirm("Record £" + amt.value.trim() + " received from " + p.name + "? Do this only after the money is in the bank.")) return;
      tbtn.disabled = true;
      try { const x = await api("/api/admin/partners/" + id + "/topup", { method: "POST", body: { amount: amt.value, note: tnote.value } }); msg(tm, "Recorded. Balance now " + gbp(x.balance) + (x.started ? ". " + x.started + " waiting case(s) started." : "."), true); await load(); }
      catch (e) { msg(tm, e.message); tbtn.disabled = false; }
    } }, "Record top-up");
    function adjustBox() {
      const am = el("div", { class: "m", role: "status" });
      const a = el("input", { inputmode: "decimal", placeholder: "35", "aria-label": "Amount to take off" }), n = el("input", { placeholder: "e.g. test top-up removed", maxlength: 200, "aria-label": "Reason" });
      const go = async body => {
        if (!n.value.trim()) { msg(am, "Write the reason (it shows on the statement)."); return; }
        try { const x = await api("/api/admin/partners/" + id + "/adjust", { method: "POST", body: Object.assign({ note: n.value }, body) }); msg(am, "Done. Balance now " + gbp(x.balance) + ".", true); await open(id); }
        catch (e) { msg(am, e.message); }
      };
      return el("details", { style: "margin-top:14px" }, el("summary", { style: "cursor:pointer;font-weight:600" }, "Remove or adjust balance"),
        el("p", { class: "muted" }, "Takes money off the balance (or adds it back) with a line on the statement. To undo a top-up typed in by mistake you can also press Delete on that line below."),
        el("div", { class: "grid2" }, el("div", {}, el("label", {}, "Amount (£)"), a), el("div", {}, el("label", {}, "Reason"), n)),
        el("p", { class: "row", style: "margin-top:10px;gap:8px;flex-wrap:wrap" },
          el("button", { class: "btn danger small", type: "button", onclick: () => { if (!a.value.trim()) { msg(am, "Enter the amount."); return; } if (confirm("Take £" + a.value.trim() + " off " + p.name + "'s balance?")) go({ amount: a.value }); } }, "Take off balance"),
          el("button", { class: "btn line small", type: "button", onclick: () => { if (!a.value.trim()) { msg(am, "Enter the amount."); return; } if (confirm("Add £" + a.value.trim() + " to " + p.name + "'s balance (no money received)?")) go({ amount: a.value, add: true }); } }, "Add to balance"),
          el("button", { class: "btn danger small", type: "button", onclick: () => { if (confirm("Set " + p.name + "'s balance to £0.00? (now " + gbp(r.balance) + ")")) go({ all: true }); } }, "Clear balance to £0")), am);
    }
    const money = el("div", { class: "card" }, el("h3", {}, "Balance and statement"),
      el("p", { class: "muted" }, "Their payment reference is PARTNER-" + p.id + ". Record a top-up only after the money has arrived in the bank."),
      el("div", { class: "grid2" }, el("div", {}, el("label", {}, "Amount received (£)"), amt), el("div", {}, el("label", {}, "Note"), tnote)), el("p", { style: "margin-top:10px" }, tbtn), tm, adjustBox(),
      table([["Date", l => dt(l.at)], ["What", l => ({ topup: "Top-up", charge: "Case fee", refund: "Returned", adjust: "Balance adjustment" }[l.kind] || l.kind) + (l.note ? " – " + l.note : "")],
        ["Amount", l => el("span", { class: l.amount_pence >= 0 ? "p-plus" : "p-minus" }, (l.amount_pence >= 0 ? "+" : "−") + gbp(Math.abs(l.amount_pence)))], ["By", l => l.by],
        ["", l => ["topup", "adjust"].includes(l.kind) && !l.ext_ref && l.by !== "system" ? el("button", { class: "btn small danger", type: "button", onclick: async ev => {
          if (!confirm("Delete this " + (l.kind === "adjust" ? "adjustment" : "top-up") + " of " + gbp(Math.abs(l.amount_pence)) + "? The balance changes back by the same amount.")) return;
          ev.currentTarget.disabled = true;
          try { await api("/api/admin/partners/" + id + "/ledger/" + l.id, { method: "DELETE" }); await open(id); } catch (e) { msg(tm, e.message); }
        } }, "Delete") : ""]], r.ledger, "No payments yet."));

    // prices
    const pm = el("div", { class: "m", role: "status" });
    const rows = Object.entries(r.prices).map(([k, s]) => {
      const fee = el("input", { inputmode: "decimal", value: (s.fee / 100).toFixed(2), "aria-label": "Fee" }), gov = el("input", { inputmode: "decimal", value: (s.gov / 100).toFixed(2), "aria-label": "Government fee" });
      const on = el("input", { type: "checkbox", style: "width:auto", checked: s.on });
      return { k, fee, gov, on, row: el("tr", {}, el("td", {}, s.label), el("td", {}, fee), el("td", {}, gov), el("td", {}, on)) };
    });
    const cardFee = el("input", { inputmode: "decimal", value: ((p.card_fee_bp == null ? 250 : p.card_fee_bp) / 100).toString(), "aria-label": "Card fee percent", style: "max-width:120px" });
    const prices = el("div", { class: "card" }, el("h3", {}, "Prices for this partner"),
      p.signed_at ? el("p", { class: "muted" }, "The agreement is already signed with the prices at that time. New prices apply to cases submitted from now on; confirm the change with the partner in writing.") : el("p", { class: "muted" }, "Set these before the partner signs: they go into the agreement's Schedule."),
      el("table", { class: "resp" }, el("thead", {}, el("tr", {}, el("th", {}, "Service"), el("th", {}, "Our fee (£)"), el("th", {}, "Government fee (£)"), el("th", {}, "Offered"))), el("tbody", {}, rows.map(x => x.row))),
      el("div", { style: "margin-top:12px;max-width:520px" }, el("label", {}, "Card fee the partner pays on card top-ups (%), plus 20p per payment"), cardFee,
        el("p", { class: "p-note" }, "Stripe keeps 1.5% (UK cards), 1.9% (UK business cards), 2.5% (EU cards) or 3.25% (other countries), plus 20p. Enter 0 if we should pay it. Bank transfer never has a fee.")),
      el("p", { style: "margin-top:10px" }, el("button", { class: "btn", type: "button", onclick: async () => {
        const body = { card_fee: cardFee.value, prices: Object.fromEntries(rows.map(x => [x.k, { fee: x.fee.value, gov: x.gov.value, on: x.on.checked }])) };
        try { await api("/api/admin/partners/" + id + "/prices", { method: "PUT", body }); msg(pm, "Prices saved.", true); } catch (e) { msg(pm, e.message); }
      } }, "Save prices")), pm);

    // plan and payment terms
    const tmm = el("div", { class: "m", role: "status" });
    const planSel = el("select", { "aria-label": "Plan", disabled: !!p.signed_at }, Object.entries(r.plans).map(([k, v]) => el("option", { value: k, selected: k === r.plan }, v)));
    const billSel = el("select", { "aria-label": "Payment terms" }, Object.entries(r.billings).map(([k, v]) => el("option", { value: k, selected: k === r.billing }, v)));
    const fixedIn = el("input", { inputmode: "decimal", value: p.fixed_fee_pence ? (p.fixed_fee_pence / 100).toFixed(2) : "", placeholder: "e.g. 500" });
    const limitIn = el("input", { inputmode: "decimal", value: p.credit_limit_pence ? (p.credit_limit_pence / 100).toFixed(2) : "", placeholder: "0 = no limit" });
    const termsCard = el("div", { class: "card" }, el("h3", {}, "Plan and payment terms"),
      el("p", { class: "muted" }, p.signed_at ? "The plan is fixed because the agreement is signed. Payment terms can still be changed; confirm any change with the partner in writing." : "Set these before the partner signs: they go into the agreement."),
      el("div", { class: "grid2" }, el("div", {}, el("label", {}, "Plan"), planSel), el("div", {}, el("label", {}, "Payment terms"), billSel),
        el("div", {}, el("label", {}, "Fixed monthly fee (£), for \"Fixed monthly fee\""), fixedIn), el("div", {}, el("label", {}, "Credit limit (£), for weekly / monthly invoice"), limitIn)),
      el("p", { class: "p-note" }, { submit: "Fees go on the account when a job is submitted.", completion: "Fees go on the account when you mark a job Completed, and are invoiced " + (r.billing === "weekly" ? "every Monday." : "on the 1st of the month."), never: "Jobs are covered by the fixed fee, which goes on the account on the 1st of each month." }[r.chargeAt]),
      el("p", { style: "margin-top:10px" }, el("button", { class: "btn", type: "button", onclick: async () => {
        try { await api("/api/admin/partners/" + id + "/terms", { method: "PUT", body: { plan: planSel.value, billing: billSel.value, fixed_fee: fixedIn.value, credit_limit: limitIn.value } }); await load(); }
        catch (e) { msg(tmm, e.message); }
      } }, "Save terms")), tmm);

    // another login
    const um = el("div", { class: "m", role: "status" }), ue = el("input", { type: "email", placeholder: "colleague@partner.com", "aria-label": "Email" });
    const users = el("div", { class: "card" }, el("h3", {}, "Add another login for this partner"), el("div", { class: "p-row" }, ue,
      el("button", { class: "btn small", type: "button", onclick: async () => { try { await api("/api/admin/partners/" + id + "/users", { method: "POST", body: { email: ue.value } }); msg(um, "Added and emailed.", true); ue.value = ""; } catch (e) { msg(um, e.message); } } }, "Add")), um);

    $("partnersList").classList.add("hide");
    $("partnerView").replaceChildren(head, company, el("div", { class: "card" }, el("h3", {}, r.plan === "outsourcing" ? "Jobs" : "Cases"), caseTable(r.cases, false)), money, termsCard, prices, users);
  }

  $("newPartnerBtn").addEventListener("click", () => $("newPartnerForm").classList.toggle("hide"));
  $("newPartnerForm").addEventListener("submit", async ev => {
    ev.preventDefault(); const f = ev.target, m = f.querySelector(".m"); busy(f, true); msg(m, "");
    try { const r = await api("/api/admin/partners", { method: "POST", body: Object.fromEntries(new FormData(f)) }); f.reset(); msg(m, "Partner created and the registration email was sent. Set their prices before they sign.", true); await load(); open(r.id); }
    catch (e) { msg(m, e.message); }
    busy(f, false);
  });
  // the 60-second auto-refresh must not close a case window that is being worked on (a chosen file would be lost)
  document.addEventListener("admin-refresh", () => { if (loaded && !document.querySelector("dialog.cx[open]")) load(); });
  document.querySelector('[data-tab="tPartners"]').addEventListener("click", () => { loaded = true; load(); });
})();
