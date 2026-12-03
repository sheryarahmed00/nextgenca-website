// Admin: Partners tab. All values inserted with textContent via P.el.
(function () {
  const { api, el, msg, date, size, pill, table, busy } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("tPartners")) return;
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dt = v => v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) : "";
  const STATUS = { invited: "Invited", registering: "Registering", review: "Ready to review", active: "Active", suspended: "Paused" };
  const spill = s => el("span", { class: "pill ps-" + s }, STATUS[s] || s);
  let loaded = false, meta = { caseStatuses: [] }, openId = null;

  async function load() {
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
    if (openId) open(openId);
  }

  function caseTable(list, showPartner) {
    return table([
      ["No.", c => el("b", { style: "cursor:pointer;text-decoration:underline", title: "Open case", onclick: ev => { const d = ev.target.closest("tr").querySelector("details[data-case]"); if (d) { d.open = !d.open; } } }, c.ref)],
      ...(showPartner ? [["Partner", c => c.partner_name]] : []),
      ["Applicant / client", c => el("span", { style: "cursor:pointer", title: "Open case", onclick: ev => { if (ev.target.closest("a,button")) return; const d = ev.target.closest("tr").querySelector("details[data-case]"); if (d) d.open = !d.open; } }, el("b", { style: "text-decoration:underline" }, c.applicant_name), c.is_task ? el("div", { class: "p-note" }, "the firm's own client") : [el("br"), el("small", { class: "muted" }, c.applicant_email + (c.applicant_phone ? " · " + c.applicant_phone : ""))])],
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
      try { const fd = new FormData(); fd.append("title", dtitle.value); fd.append("file", dfile.files[0]); await api("/api/admin/partners/cases/" + c.id + "/docs", { method: "POST", body: fd }); await load(); }
      catch (e) { msg(m, e.message); dbtn.disabled = false; }
    } }, "Send document to partner");
    const docs = (c.docs || []).map(d => el("div", { class: "p-note" }, d.from_partner ? "From partner: " : "From us: ", el("a", { href: "/api/admin/partners/cases/docs/" + d.id }, "⬇ " + d.title)));
    const ck = el("div", { style: "display:grid;gap:6px" }, el("small", { class: "muted" }, "Loading checklist…"));
    const det = el("details", { "data-case": c.id }, el("summary", { style: "cursor:pointer;font-weight:600" }, "Open case"), el("div", { style: "display:grid;gap:6px;min-width:260px;margin-top:6px" },
      el("b", {}, "What we need from the applicant"), ck,
      el("hr", { style: "border:0;border-top:1px solid var(--rule);width:100%" }), st, note, res, fee, el("div", { class: "p-row" }, save, refund),
      el("hr", { style: "border:0;border-top:1px solid var(--rule);width:100%" }), docs, dtitle, dfile, dbtn, m));
    det.addEventListener("toggle", () => { if (det.open) loadChecklist(c, ck); });
    return det;
  }

  // The applicant's checklist inside the case: tick off, remove, add by hand, fill the standard list, send a reminder (the partner is copied).
  async function loadChecklist(c, box) {
    const m = el("div", { class: "m", role: "status" });
    let r;
    try { r = await api("/api/admin/partners/cases/" + c.id + "/checklist"); } catch (e) { box.replaceChildren(el("small", { class: "muted" }, e.message)); return; }
    if (!r.client_id) { box.replaceChildren(el("small", { class: "muted" }, "The checklist appears once the applicant has opened their portal (after the ID check link).")); return; }
    const cid = r.client_id, again = () => loadChecklist(c, box);
    const run = async (fn, okText) => { try { await fn(); if (okText) window.alert(okText); again(); } catch (e) { msg(m, e.message); } };
    const add = el("textarea", { placeholder: "Add items by hand, one per line", style: "min-height:60px" });
    const openN = r.items.filter(i => !i.done_at).length;
    box.replaceChildren(
      r.items.length ? el("div", {}, r.items.map(i => el("div", { class: "p-row", style: "justify-content:space-between;gap:6px;border-bottom:1px solid var(--rule);padding:4px 0" },
        el("span", { style: i.done_at ? "color:var(--muted);text-decoration:line-through" : "" }, (i.done_at ? "✓ " : "○ ") + i.label),
        el("span", { class: "p-row", style: "gap:4px;flex-wrap:nowrap" },
          el("button", { class: "btn small", type: "button", onclick: () => run(() => api("/api/admin/checklist/" + i.id, { method: "PUT", body: { done: !i.done_at } })) }, i.done_at ? "Reopen" : "Received"),
          el("button", { class: "btn small danger", type: "button", title: "Remove", onclick: () => { if (confirm("Remove \u201c" + i.label + "\u201d?")) run(() => api("/api/admin/checklist/" + i.id, { method: "DELETE" })); } }, "✕")))))
        : el("small", { class: "muted" }, "Nothing on the checklist yet."),
      add,
      el("div", { class: "p-row", style: "gap:6px" },
        el("button", { class: "btn small", type: "button", onclick: () => { if (add.value.trim()) run(() => api("/api/admin/clients/" + cid + "/checklist", { method: "POST", body: { labels: add.value.split("\n") } })); } }, "Add"),
        el("button", { class: "btn small", type: "button", onclick: () => run(() => api("/api/admin/clients/" + cid + "/checklist/auto", { method: "POST", body: {} })) }, "Fill standard list"),
        openN ? el("button", { class: "btn small gold", type: "button", onclick: () => { if (confirm("Email " + c.applicant_name + " a reminder for " + openN + " open item(s)? The partner firm is copied.")) run(() => api("/api/admin/clients/" + cid + "/checklist/remind", { method: "POST", body: {} }), "Reminder sent."); } }, "Send reminder") : ""),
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
  document.addEventListener("admin-refresh", () => { if (loaded) load(); });
  document.querySelector('[data-tab="tPartners"]').addEventListener("click", () => { loaded = true; load(); });
})();
