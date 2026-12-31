(function () {
  const { api, el, msg, date, size, pill, table, busy, tabs } = window.P;
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const STAGE = { kyc: "Waiting for ID", review: "ID to check", active: "Active", rejected: "Rejected" };
  const $ = id => document.getElementById(id);
  let meta = null, currentId = null;

  // Revise an unsigned engagement letter: edit the text, preview it, then save and send. Same agreement, invoice and fee.
  function reviseLetter(tr, e, inv) {
    const next = tr.nextElementSibling;
    if (next && next.dataset.revise) { next.remove(); return; }
    const ta = el("textarea", { style: "min-height:420px;width:100%;font-family:inherit;font-size:14px;line-height:1.5" });
    ta.value = e.letter_text || "";
    const preview = el("div", { class: "letter hide", tabindex: "0", style: "white-space:pre-wrap" });
    const box = el("div");
    const notify = el("input", { type: "checkbox", checked: true });
    const toggle = el("button", { class: "btn line small", type: "button", onclick: () => {
      const showing = !preview.classList.contains("hide");
      if (showing) { preview.classList.add("hide"); ta.classList.remove("hide"); toggle.textContent = "Preview"; }
      else { preview.textContent = ta.value; preview.classList.remove("hide"); ta.classList.add("hide"); toggle.textContent = "Back to editing"; }
    } }, "Preview");
    const send = el("button", { class: "btn gold small", type: "button", onclick: async ev => {
      const b = ev.currentTarget;
      if (!confirm("Replace the unsigned engagement letter for " + e.service + " with this revised text?\n\nThe fee (" + gbp(e.fee_pence) + ")" + (inv ? " and invoice " + inv.number : "") + " stay the same. No new invoice is created." + (notify.checked ? "\n\nThe client will be emailed to sign it in the portal." : ""))) return;
      b.disabled = true;
      try {
        const r = await api("/api/admin/engagements/" + e.id + "/revise", { method: "POST", body: { letter_text: ta.value, notify: notify.checked } });
        box.textContent = "\u2713 Revised letter saved (revision " + r.revision + ")" + (r.emailed ? " and the client was emailed." : ".");
        setTimeout(() => openClient(currentId, "billing"), 1500);
      } catch (err) { msg(box, err.message); b.disabled = false; }
    } }, "Save and send revised letter");
    const row = el("tr", { "data-revise": "1" }, el("td", { colspan: "9" }, el("div", { class: "card", style: "margin:8px 0" },
      el("h3", {}, "Revise engagement letter \u2013 " + e.service + (e.period ? " (" + e.period + ")" : "")),
      el("p", { class: "muted" }, "The client has not signed yet. Edit the full letter below, check it with Preview, then save. The agreement, invoice" + (inv ? " " + inv.number : "") + " and fee " + gbp(e.fee_pence) + " are kept; only the wording changes."),
      ta, preview,
      el("label", { class: "row", style: "gap:8px;margin:10px 0" }, notify, "Email the client that a revised letter is ready to sign in the portal"),
      el("div", { class: "row", style: "gap:8px" }, toggle, send), box)));
    tr.after(row);
  }

  async function start() {
    try { meta = await api("/api/admin/meta"); }
    catch (e) { if (e.status === 401 || e.status === 403) { location.replace("/staff-login"); return; } $("gate").classList.remove("hide"); return; }
    $("whoEmail").textContent = meta.email;
    meta.orderStatuses.forEach(s => $("orderFilter").append(el("option", { value: s }, s)));
    $("app").classList.remove("hide");
    document.dispatchEvent(new CustomEvent("admin-meta", { detail: meta }));
    tabs(document);
    // tabs opened are noted for Fiza's login only (the server decides whose)
    if (meta.trackViews) document.addEventListener("click", ev => {
      const b = ev.target.closest && ev.target.closest(".tabs [data-tab]");
      if (b) api("/api/admin/view", { method: "POST", body: { tab: b.dataset.tab } }).catch(() => {});
    }, true);
    loadClients(); loadOrders(); loadAudit(); loadSignups(); loadSettings(); setupQuotes();
  }

  $("logoutBtn").addEventListener("click", async () => { try { await api("/api/portal/logout", { method: "POST" }); } catch (e) {} location.replace("/staff-login"); });

  // ----- clients list -----
  let t;
  $("search").addEventListener("input", () => { clearTimeout(t); t = setTimeout(loadClients, 250); });
  // Refresh button: reload every list (and the open client) without reloading the page
  $("refreshBtn").addEventListener("click", async ev => {
    const b = ev.currentTarget; b.disabled = true; b.textContent = "↻ Refreshing…";
    document.dispatchEvent(new Event("admin-refresh"));
    try { await Promise.all([loadClients(), loadOrders(), loadAudit(), loadSignups(), loadQuotes()]); if (currentId) await openClient(currentId); } catch (e) {}
    // stays visible long enough to notice, with the time, so it is clear the press did something
    b.textContent = "✓ Updated " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }); b.classList.add("did");
    setTimeout(() => { b.textContent = "↻ Refresh"; b.disabled = false; b.classList.remove("did"); }, 4000);
  });
  // Keep the lists fresh on their own: every 60 seconds while this tab is on screen.
  // (The open client is left alone so nothing being typed is lost; use Refresh for that.)
  setInterval(() => {
    if (document.hidden || $("app").classList.contains("hide")) return;
    document.dispatchEvent(new Event("admin-refresh"));
    Promise.all([loadClients(), loadOrders(), loadSignups(), loadQuotes()]).catch(() => {});
  }, 60000);
  // New chat messages from clients: checked every 15 seconds; the Clients tab shows how many are waiting.
  let chatSeen = -1;
  const clientsTab = document.querySelector('[data-tab="tClients"]'), clientsLabel = clientsTab ? clientsTab.textContent : "";
  async function checkChat() {
    if (document.hidden || $("app").classList.contains("hide")) return;
    try {
      const r = await api("/api/admin/chat/unread"); const n = r.items.reduce((a, x) => a + x.n, 0);
      if (clientsTab) clientsTab.textContent = clientsLabel + (n ? " (" + n + " new message" + (n > 1 ? "s" : "") + ")" : "");
      if (n !== chatSeen) { if (chatSeen !== -1) loadClients().catch(() => {}); chatSeen = n; }
    } catch (e) {}
  }
  setInterval(checkChat, 15000); setTimeout(checkChat, 1500);
  // red / amber / green per client, worked out on the server; refreshed at most once a minute
  let health = {}, healthAt = 0, healthTab = "all";
  const HEALTH = { red: "Needs action", amber: "Keep an eye on", green: "On track", none: "No open work" };
  const loadHealth = async force => {
    if (!force && Date.now() - healthAt < 60000) return;
    healthAt = Date.now();
    try { health = (await api("/api/admin/client-health")).items; drawClients(); } catch (e) { healthAt = 0; }
  };
  const hOf = c => health[c.id] || { level: "none", reasons: [] };
  let clientItems = [];
  async function loadClients() {
    clientItems = (await api("/api/admin/clients?q=" + encodeURIComponent($("search").value))).items;
    drawClients(); loadHealth();
  }
  document.addEventListener("admin-refresh", () => loadHealth(true));
  const clientDf = window.P.dateFilter($("clientDate"), () => drawClients());
  $("clientSort").addEventListener("change", () => drawClients());
  function drawClients() {
    const n = l => clientItems.filter(c => hOf(c).level === l).length;
    $("healthTabs").replaceChildren(...[["all", "All", clientItems.length], ["red", HEALTH.red, n("red")], ["amber", HEALTH.amber, n("amber")], ["green", HEALTH.green, n("green")]].map(([k, l, x]) =>
      el("button", { type: "button", class: "hl-tab hl-" + k + (healthTab === k ? " on" : ""), "aria-pressed": healthTab === k ? "true" : "false", onclick: () => { healthTab = k; drawClients(); } }, k === "all" ? null : el("i", { class: "hl-dot " + k }), l + " " + x)));
    const by = $("clientSort").value, at = c => c.last_activity ? c.last_activity.at : c.created_at;
    const list = clientItems.filter(c => (healthTab === "all" || hOf(c).level === healthTab) && clientDf.ok(at(c)));
    if (by === "no") list.sort((a, b) => (b.client_no || 0) - (a.client_no || 0)); else if (by === "name") list.sort((a, b) => a.name.localeCompare(b.name)); else list.sort((a, b) => String(at(b)).localeCompare(String(at(a))));
    $("clientList").replaceChildren(...(list.length ? list.map(c => el("button", {
      type: "button", "data-id": c.id, "aria-current": c.id === currentId ? "true" : "false", onclick: () => openClient(c.id),
    }, el("b", {}, c.client_no ? el("span", { class: "cno" }, "#" + c.client_no) : null, hOf(c).level !== "none" ? el("i", { class: "hl-dot " + hOf(c).level, role: "img", "aria-label": HEALTH[hOf(c).level], title: HEALTH[hOf(c).level] }) : null, c.name + (c.active ? "" : " (off)"), c.stage !== "active" ? " · " + (STAGE[c.stage] || c.stage) : ""), c.last_activity ? el("small", { class: "cl-last" }, el("b", {}, window.P.when(c.last_activity.at)), " · " + (c.last_activity.by ? c.last_activity.by + ": " : "") + c.last_activity.text) : "", hOf(c).reasons.length ? el("small", { class: "hl-why " + hOf(c).level }, hOf(c).reasons.slice(0, 2).join(" · ") + (hOf(c).reasons.length > 2 ? " · +" + (hOf(c).reasons.length - 2) + " more" : "")) : "", el("small", {}, c.email), el("small", {},
      (c.company ? c.company + " · " : "") + c.n_services + " services · " + c.n_docs + " docs" + (c.n_open ? " · " + c.n_open + " open orders" : "")),
      c.paid_pence || c.last_service || c.wanted_service ? el("small", { class: "paid-line" }, (c.paid_pence ? "Paid " + gbp(c.paid_pence) : "Nothing recorded as paid") + " · " + (c.last_service || c.wanted_service || "")) : "", c.n_chat ? el("small", { class: "chat-new" }, "● " + c.n_chat + " new message" + (c.n_chat > 1 ? "s" : "")) : "", c.partner_name ? el("small", { class: "via-partner" }, "Partner: " + c.partner_name) : ""))
      : [el("p", { class: "muted", style: "padding:12px" }, clientItems.length ? "No clients here." : "No clients yet.")]));
  }

  $("newClientBtn").addEventListener("click", () => { $("newClient").classList.toggle("hide"); });
  $("newClientForm").addEventListener("submit", async ev => {
    ev.preventDefault(); const f = ev.target; const box = f.querySelector(".m"); busy(f, true); msg(box, "");
    const fd = new FormData(f);
    try {
      const r = await api("/api/admin/clients", { method: "POST", body: { name: fd.get("name"), email: fd.get("email"), company: fd.get("company"), phone: fd.get("phone"), invite: fd.get("invite") === "1" } });
      f.reset(); $("newClient").classList.add("hide"); await loadClients(); openClient(r.id);
    } catch (e) { msg(box, e.message); }
    busy(f, false);
  });

  // ----- one client -----
  function statusSelect(name, list, value) {
    return el("select", { name }, list.map(s => el("option", { value: s, selected: s === value }, s)));
  }
  function serviceForm(c, s) {
    const f = el("form", { novalidate: true },
      el("div", { class: "grid2" },
        el("div", {}, el("label", {}, "Service *"), el("select", { name: "service" }, meta.services.map(x => el("option", { value: x, selected: s ? s.service === x : false }, x)),
          s && !meta.services.includes(s.service) ? el("option", { value: s.service, selected: true }, s.service) : null)),
        el("div", {}, el("label", {}, "Status *"), statusSelect("status", meta.serviceStatuses, s ? s.status : "In progress")),
        el("div", {}, el("label", {}, "Period / year"), el("input", { name: "period", maxlength: 80, value: s ? s.period || "" : "", placeholder: "e.g. 2025/26 or YE 31 Mar 2026" })),
        el("div", {}, el("label", {}, "Fee"), el("input", { name: "fee", maxlength: 40, value: s ? s.fee || "" : "", placeholder: "e.g. £350" })),
        el("div", {}, el("label", {}, "Start date"), el("input", { name: "start_date", type: "date", value: s ? s.start_date || "" : "" })),
        el("div", {}, el("label", {}, "Completed date"), el("input", { name: "completed_date", type: "date", value: s ? s.completed_date || "" : "" })),
        el("div", {}, el("label", {}, "Deadline (due date)"), el("input", { name: "due_date", type: "date", value: s ? s.due_date || "" : "" })),
        el("div", {}, el("label", {}, "What is due"), el("input", { name: "due_label", maxlength: 80, value: s ? s.due_label || "" : "", placeholder: "e.g. Companies House filing deadline" }))),
      el("p", { class: "muted", style: "font-size:.85rem;margin:8px 0 0" }, "With a deadline, the client is emailed a reminder " + (meta.reminderDays || [60, 45, 30, 15, 10, 5]).join(", ") + " days before (you are copied). Reminders stop when the status is Submitted or Completed."),
      el("label", {}, "Notes (the client can see these)"), el("textarea", { name: "notes", maxlength: 2000, style: "min-height:70px" }, s ? s.notes || "" : ""),
      el("p", { class: "row", style: "margin-top:12px" }, el("button", { class: "btn", type: "submit" }, s ? "Save changes" : "Add service"),
        s ? el("button", { class: "btn danger", type: "button", onclick: async () => {
          if (!confirm("Delete this service record?")) return;
          await api("/api/admin/services/" + s.id, { method: "DELETE" }); openClient(c.id);
        } }, "Delete") : null),
      el("div", { class: "m" }));
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); busy(f, true); const fd = Object.fromEntries(new FormData(f));
      try {
        await window.P.closeJob(await api(s ? "/api/admin/services/" + s.id : "/api/admin/clients/" + c.id + "/services", { method: s ? "PUT" : "POST", body: fd }));
        openClient(c.id); loadClients();
      } catch (e) { msg(f.querySelector(".m"), e.message); busy(f, false); }
    });
    return f;
  }

  let currentPaneClient = null;
  let clientChat = null;
  window.ngOpenClient = (id, pane) => { document.querySelector('[data-tab="tClients"]').click(); openClient(id, pane); };
  window.NGAdmin = { open: (id, pane) => { const t = document.querySelector('[data-tab="tClients"]'); if (t) t.click(); return openClient(id, pane); } };
  async function openClient(id, pane) {
    if (clientChat) { clientChat.stop(); clientChat = null; }
    currentId = id; $("newClient").classList.add("hide");
    // show the switch at once (name + "Loading…") while the client's details load
    {
      const sp = $("clientView").closest(".split");
      if (sp.dataset.cid !== String(id)) {
        const li = [...document.querySelectorAll("#clientList button")].find(b => b.dataset.id === String(id));
        const nm = (clientItems.find(x => x.id === id) || {}).name || (li ? li.querySelector("b").textContent : "");
        $("clientView").replaceChildren(el("div", { class: "card clienthead" }, el("h2", {}, nm || "Opening…"), el("p", { class: "muted" }, "Loading…")));
        sp.classList.add("cv-open"); sp.dataset.cid = "";
        if (window.matchMedia("(max-width:860px)").matches) $("tClients").scrollIntoView();
      }
    }
    const d = await api("/api/admin/clients/" + id);
    api("/api/admin/clients/" + id + "/docs-seen", { method: "POST", body: {} }).catch(() => {}); // its documents are no longer "new"
    const c = d.client;
    const first = String(c.name || "").trim().split(/\s+/)[0] || "there";
    const sign = "\n\nThank you,\nTeam NextGen Chartered Accountant";
    const waTemplates = [
      { label: "General message", text: "Hi " + first + "," + "\n\n" + sign.trim() },
      { label: "Please log in to the portal", text: "Hi " + first + ", there is an update for you in your NextGen client portal. Please log in here: https://nextgenca.co.uk/portal" + sign },
      { label: "Documents needed", text: "Hi " + first + ", to carry on with your work we need some documents from you. Please upload them in your client portal: https://nextgenca.co.uk/portal" + sign },
      { label: "Agreement ready to sign", text: "Hi " + first + ", your engagement letter is ready to sign in your client portal: https://nextgenca.co.uk/portal" + sign },
      { label: "Invoice / payment reminder", text: "Hi " + first + ", a friendly reminder that your invoice is waiting in your client portal. You can pay by card, Apple Pay, Google Pay or Direct Debit: https://nextgenca.co.uk/portal" + sign },
      { label: "Work completed", text: "Hi " + first + ", good news: your work is complete. You can see it and download your documents in your client portal: https://nextgenca.co.uk/portal" + sign },
      { label: "Please complete ID check", text: "Hi " + first + ", please complete your ID check in your client portal so we can start your work: https://nextgenca.co.uk/portal" + sign },
    ];
    loadClients();
    const svcName = sid => (d.services.find(s => s.id === sid) || {}).service || "";

    const details = el("form", { novalidate: true },
      el("div", { class: "grid2" },
        el("div", {}, el("label", {}, "Name"), el("input", { name: "name", value: c.name })),
        el("div", {}, el("label", {}, "Email (login)"), el("input", { name: "email", type: "email", value: c.email })),
        el("div", {}, el("label", {}, "Company"), el("input", { name: "company", value: c.company || "" })),
        el("div", {}, el("label", {}, "Phone"), el("input", { name: "phone", value: c.phone || "" }))),
      el("label", { class: "row", style: "font-weight:600" }, el("input", { type: "checkbox", name: "active", checked: !!c.active, style: "width:auto" }), " Portal access on"),
      el("p", { class: "row", style: "margin-top:10px;justify-content:space-between" }, el("button", { class: "btn small", type: "submit" }, "Save details"),
        el("button", { class: "btn danger small", type: "button", onclick: async () => {
          const typed = prompt("Delete " + c.name + " permanently?\n\nThis removes the client, their portal login, documents, invoices, agreements and orders. It cannot be undone.\n\nKeep records of real clients for 5 years for anti-money laundering rules. Download anything you need first.\n\nType the client's email to confirm:\n" + c.email);
          if (typed === null) return;
          try { await api("/api/admin/clients/" + id, { method: "DELETE", body: { confirm: typed } }); alert(c.name + " has been deleted."); currentId = null; $("clientView").replaceChildren(el("div", { class: "card" }, el("p", { class: "muted" }, "Client deleted. Choose a client on the left, or add a new one."))); loadClients(); loadSignups(); }
          catch (e) { alert(e.message); }
        } }, "Delete client")), el("div", { class: "m" }));
    details.addEventListener("submit", async ev => {
      ev.preventDefault(); const fd = new FormData(details);
      try {
        await api("/api/admin/clients/" + id, { method: "PUT", body: { name: fd.get("name"), email: fd.get("email"), company: fd.get("company"), phone: fd.get("phone"), active: fd.get("active") === "on" } });
        msg(details.querySelector(".m"), "Saved.", true); loadClients();
      } catch (e) { msg(details.querySelector(".m"), e.message); }
    });

    // built fresh for each tab: one element cannot sit in two places, which left "Work and status" on Overview empty
    const workList = () => { const editBox = el("div");
    const services = table([
      ["Service", s => el("span", {}, el("b", {}, s.service), s.period ? " · " + s.period : "", s.notes ? el("div", { class: "muted" }, s.notes) : null)],
      ["Status", s => pill(s.status)],
      ["Deadline", s => !s.due_date ? el("span", { class: "muted" }, "None") : el("span", { class: "due-cell" }, window.P.dueRing(s.days_left, { done: ["Completed", "Submitted"].includes(s.status), size: 50 }), el("span", {}, el("b", {}, date(s.due_date)),
        ["Completed", "Submitted"].includes(s.status) ? el("div", { class: "muted" }, "Filed, reminders stopped") : el("div", { class: s.days_left < 0 ? "msg err" : "muted", style: s.days_left < 0 ? "padding:2px 6px;display:inline-block" : "" }, s.days_left < 0 ? "OVERDUE by " + (-s.days_left) + " days" : s.days_left + " days left"),
        s.reminders && s.reminders.length ? el("div", { class: "muted" }, "Reminders sent: " + s.reminders.map(r => r.days + "-day (" + date(r.sent_at) + ")").join(", ")) : null))],
      ["Started", s => date(s.start_date)], ["Completed", s => date(s.completed_date)], ["Fee", s => s.fee || ""],
      ["", s => s.due_date && s.days_left >= 0 && !["Completed", "Submitted"].includes(s.status) ? el("button", { class: "btn line small", type: "button", onclick: async ev => {
        if (!confirm("Email " + c.name + " a deadline reminder now?")) return;
        ev.target.disabled = true;
        try { await api("/api/admin/services/" + s.id + "/remind", { method: "POST", body: {} }); openClient(c.id, "work"); } catch (e) { alert(e.message); ev.target.disabled = false; }
      } }, "Remind now") : ""],
      ["", s => el("span", { class: "row", style: "gap:6px;flex-wrap:nowrap" }, el("button", { class: "btn line small", type: "button", onclick: () => editBox.replaceChildren(el("h3", {}, "Edit service"), serviceForm(c, s)) }, "Edit"),
        el("button", { class: "btn danger small", type: "button", onclick: async () => {
          if (!confirm("Delete the work line \"" + s.service + (s.period ? " · " + s.period : "") + "\"? Documents linked to it are kept.")) return;
          try { await api("/api/admin/services/" + s.id, { method: "DELETE" }); openClient(c.id, "work"); loadClients(); } catch (e) { alert(e.message); }
        } }, "Delete"))],
    ], d.services, "No services recorded yet."); return [services, editBox]; };

    // ----- send a document to the client: final documents, submission receipt, certificate or letter, other
    const types = meta.docTypes || { draft: "Draft for the client to review", final: "Final documents", submitted: "Submission receipt", certificate: "Certificate or letter", general: "Other document" };
    const hints = {
      draft: "Draft accounts or return. The client is emailed, reads it in the portal, answers your questions and approves or asks for changes. Nothing is filed until they approve.",
      final: "Accounts, tax return or other work for the client to check. Tick approval if they must approve before you file.",
      submitted: "Proof of filing: HMRC or Companies House acknowledgement, submission receipt, filed copy.",
      certificate: "Accountant's certificate, income or reference letter. A reference number (NGCA-CERT-…) is added automatically.",
      general: "Anything else: letters from HMRC, notes, working papers.",
    };
    const typeSel = el("select", { name: "type" }, Object.entries(types).map(([k, v]) => el("option", { value: k }, v)));
    const hint = el("p", { class: "muted", style: "margin:6px 0 0;font-size:.85rem" });
    const approvalRow = el("label", { class: "row", style: "font-weight:600" }, el("input", { type: "checkbox", name: "approval", value: "1", checked: true, style: "width:auto" }), " Client must approve before we file");
    const validRow = el("div", {}, el("label", {}, "Valid until (optional)"), el("input", { type: "date", name: "valid_until" }));
    const noteLabel = el("label", {});
    const syncType = () => { const t = typeSel.value; hint.textContent = hints[t]; noteLabel.textContent = t === "draft" ? "Questions for the client (they must answer before approving)" : "Note to the client (optional)"; approvalRow.classList.toggle("hide", t !== "final" && t !== "draft");
      // a draft always needs the client's approval, so the tick is shown fixed on
      const box = approvalRow.querySelector("input"); box.disabled = t === "draft"; if (t === "draft") box.checked = true;
      approvalRow.lastChild.textContent = t === "draft" ? " Client must approve before we file (always for drafts)" : " Client must approve before we file"; validRow.classList.toggle("hide", t !== "certificate"); };
    typeSel.addEventListener("change", syncType);
    const up = el("form", { novalidate: true, class: "sendbox" },
      el("div", { class: "grid2" },
        el("div", {}, el("label", {}, "Type of document *"), typeSel),
        el("div", {}, el("label", {}, "Title *"), el("input", { name: "title", maxlength: 120, placeholder: "e.g. Accounts year ended 31 March 2026" })),
        el("div", {}, el("label", {}, "Files * (one or more)"), el("input", { type: "file", name: "file", multiple: true, accept: ".pdf,.jpg,.jpeg,.png,.xlsx,.xls,.docx,.doc,.csv,.txt,.zip" }), el("small", { class: "muted fcount" }, "Hold Cmd (Mac) or Ctrl (Windows) to pick several. Up to 10 files, or a ZIP.")),
        el("div", {}, el("label", {}, "Link to work"), el("select", { name: "service_id" }, el("option", { value: "" }, "None"), d.services.map(x => el("option", { value: x.id }, x.service + (x.period ? " · " + x.period : ""))))),
        validRow),
      hint,
      noteLabel, el("textarea", { name: "note", maxlength: 3000, style: "min-height:90px", placeholder: "e.g.\n1. Is the £2,400 paid on 3 May a director's loan repayment?\n2. Please confirm no stock was held at the year end." }),
      approvalRow,
      el("label", { class: "row", style: "font-weight:600" }, el("input", { type: "checkbox", name: "notify", value: "1", checked: true, style: "width:auto" }), " Email the client"),
      el("p", { style: "margin-top:12px" }, el("button", { class: "btn gold", type: "submit" }, "Send to client")), el("div", { class: "m" }));
    syncType();
    up.file.addEventListener("change", () => { const n = up.file.files.length; up.querySelector(".fcount").textContent = n > 1 ? n + " files chosen: " + [...up.file.files].map(f => f.name).join(", ") + ". Each is sent as its own document, with one email." : "Hold Cmd (Mac) or Ctrl (Windows) to pick several. Up to 10 files, or a ZIP."; });
    up.addEventListener("submit", async ev => {
      ev.preventDefault();
      if (up.title.value.trim().length < 3) { msg(up.querySelector(".m"), "Give the document a title."); return; }
      if (!up.file.files[0]) { msg(up.querySelector(".m"), "Choose the file."); return; }
      if (up.file.files.length > 10) { msg(up.querySelector(".m"), "Send up to 10 files at a time."); return; }
      busy(up, true);
      try { const r = await api("/api/admin/clients/" + id + "/documents", { method: "POST", body: new FormData(up) }); if (r.refs && r.refs.length) alert("Certificate" + (r.refs.length > 1 ? "s" : "") + " issued: " + r.refs.join(", ")); openClient(id, "docs"); }
      catch (e) { msg(up.querySelector(".m"), e.message); busy(up, false); }
    });

    // details read from the ID by the automatic check (kept for anti-money-laundering records)
    let idRecord = null;
    try {
      const k = (d.kyc || []).find(x => x.details); const o = k ? JSON.parse(k.details) : null;
      if (o) idRecord = el("div", { class: "bank", style: "margin-top:10px" },
        [["Result", o.result], ["Name on ID", o.name], ["Date of birth", o.date_of_birth ? date(o.date_of_birth) : null], ["Document", [o.document_type, o.document_number].filter(Boolean).join(" · ")], ["Expires", o.expiry ? date(o.expiry) : null],
          ["Issued by", o.issued_by], ["Address on ID", o.address], ["ID document check", o.id_check], ["Face match", o.face_match ? o.face_match + (o.face_score != null ? " (" + Math.round(o.face_score) + "%)" : "") : null], ["AML screening", o.aml], ["Checked on", date(k.updated_at)]]
          .filter(r => r[1]).map(r => el("div", {}, el("span", {}, r[0]), el("b", {}, String(r[1])))));
    } catch (e) {}
    if (window.NGPractice) window.NGPractice.forget();
    const docRow = x => [
      ["Document", x => el("span", {}, el("b", {}, x.title), x.ref ? el("span", { class: "pill ref" }, x.ref) : null, el("div", { class: "muted" }, x.filename + " · " + size(x.size) + (x.valid_until ? " · valid until " + date(x.valid_until) : "")), x.note ? el("div", { class: "muted" }, "Note: " + x.note) : null, window.NGPractice ? window.NGPractice.docHint(id, x) : null)],
      ["For", x => x.category && x.category.startsWith("kyc") ? "ID check" : svcName(x.service_id)],
      ["Status", x => el("span", {}, x.approved_at ? el("span", {}, pill("Approved"), el("div", { class: "muted" }, x.approved_name + " · " + date(x.approved_at))) : x.change_requested ? pill("Changes requested") : x.needs_approval ? pill("Waiting for approval") : x.category === "draft" ? pill("Replaced") : "",
        x.client_reply ? el("div", { class: "letter", style: "white-space:pre-wrap;max-height:160px;margin-top:6px;font-size:.85rem" }, el("b", {}, "Client wrote (" + date(x.replied_at) + ")"), "\n" + x.client_reply) : null)],
      ["Date", x => date(x.created_at)],
      ["", x => el("span", { class: "row" }, el("a", { class: "btn line small", href: "/api/admin/documents/" + x.id + "/download" }, "Download"),
        // waiting for the client's approval: email them a reminder (at most 3; the count shows on the button)
        x.needs_approval && !x.approved_at && !x.change_requested ? ((x.approval_reminders || 0) >= 3
          ? el("span", { class: "muted", style: "font-size:.8rem" }, "3 reminders sent – call or WhatsApp")
          : el("button", { class: "btn gold small", type: "button", title: x.approval_reminded_at ? "Last reminder " + date(x.approval_reminded_at) : "No reminder sent yet", onclick: async ev => {
              const b = ev.currentTarget; b.disabled = true;
              try { await api("/api/admin/documents/" + x.id + "/remind-approval", { method: "POST", body: {} }); openClient(id, "docs"); }
              catch (e) { alert(e.message); b.disabled = false; }
            } }, "✉ Remind to approve" + (x.approval_reminders ? " (" + x.approval_reminders + "/3)" : ""))) : null,
        el("button", { class: "btn danger small", type: "button", onclick: async () => {
          if (!confirm("Delete " + x.filename + " for good?")) return;
          await api("/api/admin/documents/" + x.id, { method: "DELETE" }); openClient(id, "docs");
        } }, "Delete"))],
    ];
    // zip: "client" or "firm" – one button that downloads every file of that group as a ZIP
    const group = (label, list, empty, zip) => el("div", { class: "docgroup" }, el("h3", { class: "docgroup-h" }, label, el("span", { class: "count" }, list.length),
      zip && list.length > 1 ? el("a", { class: "btn small gold docgroup-zip", href: "/api/admin/clients/" + id + "/documents/zip?group=" + zip }, "⬇ Download all (" + list.length + ")") : ""), table(docRow(), list, empty));
    const fromFirm = t => d.documents.filter(x => x.uploaded_by === "firm" && (x.category || "general") === t);
    const docs = el("div", {},
      group("Drafts for review", fromFirm("draft"), "No drafts sent yet."),
      group("Final documents", fromFirm("final"), "None sent yet."),
      group("Submission receipts", fromFirm("submitted"), "None yet."),
      group("Certificates and letters", fromFirm("certificate"), "None issued yet."),
      group("Other from NextGen", fromFirm("general"), "None."),
      group("Uploaded by the client", d.documents.filter(x => x.uploaded_by !== "firm" && !(x.category || "").startsWith("kyc")), "Nothing uploaded yet.", "client"),
      group("ID check", d.documents.filter(x => (x.category || "").startsWith("kyc")), "No ID photos saved for this client."), idRecord);

    const kycDocs = d.documents.filter(x => x.category && x.category.startsWith("kyc"));
    const onboard = el("div", { class: "card action" }, el("h2", {}, c.stage === "review" ? "Check ID and send agreement" : "Send an agreement and invoice"),
      c.wanted_service ? el("p", {}, "Signed up for: ", el("b", {}, c.wanted_service), c.signup_note ? el("div", { class: "muted" }, "Note: " + c.signup_note) : null) : null,
      kycDocs.length ? el("div", { class: "row", style: "margin:8px 0 14px" }, kycDocs.map(x => el("a", { class: "btn line small", href: "/api/admin/documents/" + x.id + "/download" }, "Open " + x.title))) : null,
      (d.kyc && d.kyc[0]) ? el("p", {}, "Automatic ID check: ", el("b", {}, d.kyc[0].status), d.kyc[0].summary ? el("div", { class: "muted" }, d.kyc[0].summary) : null, el("div", { class: "muted" }, "ID photos, selfie and details are saved under Documents → ID check.")) : null,
      c.id_skipped ? el("p", { class: "msg" }, "No ID check on file: it was skipped for this client (one-off work). If you send them a normal quote later, they are asked for the ID check before it proceeds.") : null,
      c.stage === "kyc" ? el("p", { class: "muted" }, "Waiting for the client to complete the ID check.") : approveForm(c, d.quote),
      ["kyc", "review"].includes(c.stage) ? staffKycForm(c, d) : null,
      ["kyc", "review"].includes(c.stage) ? el("p", { style: "margin-top:10px" }, el("button", { class: "btn danger small", type: "button", onclick: async () => {
        const reason = prompt("Reason sent to the client (optional):", ""); if (reason === null) return;
        await api("/api/admin/clients/" + id + "/reject", { method: "POST", body: { reason } }); openClient(id); loadSignups();
      } }, "Reject sign-up")) : null);

    const invoices = table([
      ["Invoice", i => el("span", {}, el("b", {}, i.number), el("div", { class: "muted" }, i.description))],
      ["Amount", i => gbp(i.amount_pence)],
      ["Status", i => el("span", {}, pill(i.status === "paid" ? "Paid" : i.status === "cancelled" ? "Cancelled" : "Unpaid"), i.client_says_paid_at && i.status === "unpaid" ? el("div", { class: "muted" }, "Client says paid " + date(i.client_says_paid_at)) : null, i.paid_at ? el("div", { class: "muted" }, date(i.paid_at) + " · " + (i.paid_method || "")) : null)],
      ["Remind", i => i.status === "unpaid" ? payRemind({ id: i.id, number: i.number, name: c.name, email: c.email, n: i.pay_reminders || 0, last: i.pay_reminded_at, says: i.client_says_paid_at }, () => openClient(c.id, "billing")) : ""],
      ["Invoice", i => i.status === "cancelled" ? "" : el("span", { class: "row", style: "gap:6px;flex-wrap:wrap" },
        el("a", { class: "btn line small", href: "/api/admin/invoices/" + i.id + "/view", target: "_blank", rel: "noopener" }, "View / PDF"),
        el("button", { class: "btn small" + (i.status === "paid" ? " gold" : " line"), type: "button", onclick: async ev => {
          if (!confirm("Email " + (i.status === "paid" ? "the paid invoice " : "invoice ") + i.number + " to " + c.email + "?")) return;
          const b = ev.currentTarget; b.disabled = true;
          try { await api("/api/admin/invoices/" + i.id + "/send", { method: "POST", body: {} }); b.textContent = "✓ Sent"; } catch (e) { alert(e.message); b.disabled = false; }
        } }, i.sent_at ? "Send again" : i.status === "paid" ? "Send paid invoice" : "Send invoice"),
        i.sent_at ? el("small", { class: "muted", style: "width:100%" }, "Emailed " + date(i.sent_at)) : "")],
      ["Agreement", i => { const e = d.engagements.find(x => x.id === i.engagement_id); if (!e) return ""; if (e.status === "signed") return "Signed by " + e.signed_name + " " + date(e.signed_at);
        return el("span", {}, "Not signed yet", e.revised_at ? el("div", { class: "muted" }, "Revised " + date(e.revised_at) + (e.revisions > 1 ? " (" + e.revisions + " times)" : "")) : null,
          el("div", { class: "row", style: "gap:6px;margin-top:6px;flex-wrap:wrap" },
            el("button", { class: "btn line small", type: "button", onclick: ev => reviseLetter(ev.currentTarget.closest("tr"), e, i) }, "Revise letter"))); }],
      ["WhatsApp", i => i.status === "unpaid" && P.waNumber(c.phone) ? el("a", { class: "btn small wa-inv", target: "_blank", rel: "noopener",
          href: P.waLink(c.phone, "Hi " + first + ", your invoice " + i.number + " for " + gbp(i.amount_pence) + " is ready in your NextGen client portal. You can pay by card, Apple Pay, Google Pay or Direct Debit here: https://nextgenca.co.uk/portal\n\nThank you,\nTeam NextGen Chartered Accountant") }, "Send on WhatsApp") : ""],
      ["", i => !i.engagement_id && /recorded by staff/.test(i.paid_method || "") ? el("button", { class: "btn danger small", type: "button", onclick: async () => {
          if (!confirm("Delete the recorded payment " + i.number + " (" + gbp(i.amount_pence) + ")?")) return;
          const work = confirm("Also delete the work line saved with it?\n\nOK = delete both · Cancel = keep the work line");
          try { await api("/api/admin/invoices/" + i.id + (work ? "?work=1" : ""), { method: "DELETE" }); openClient(id); loadClients(); } catch (e) { alert(e.message); }
        } }, "Delete") : i.status !== "unpaid" ? "" : el("span", { class: "row" },
        el("select", { "aria-label": "Paid by", style: "width:auto;padding:5px" }, ["Bank transfer", "Card", "Direct Debit", "Cash"].map(m => el("option", {}, m))),
        el("button", { class: "btn small", type: "button", onclick: async ev => {
          const method = ev.target.previousElementSibling.value;
          if (!confirm("Mark " + i.number + " as paid by " + method + "? The client will be emailed.")) return;
          const send = confirm("Also email the client the PAID invoice " + i.number + " for their records?\n\nOK = yes, send it · Cancel = no");
          await api("/api/admin/invoices/" + i.id, { method: "PUT", body: { status: "paid", method, send_invoice: send } }); openClient(id); loadSignups();
        } }, "Mark paid"),
        el("button", { class: "btn danger small", type: "button", onclick: async () => {
          if (!confirm("Cancel " + i.number + "?")) return;
          await api("/api/admin/invoices/" + i.id, { method: "PUT", body: { status: "cancelled" } }); openClient(id); loadSignups();
        } }, "Cancel"))],
    ], d.invoices, "No invoices yet.");
    // Checklist: what the client still owes us. Every open item is included in the automatic reminders (chasers).
    const ckAdd = el("textarea", { placeholder: "One item per line, e.g. National Insurance number", style: "min-height:70px" });
    const ckAct = (it, label, fn) => el("button", { class: "btn small" + (label === "Remove" ? " danger" : ""), type: "button", style: "margin-left:8px", onclick: async () => {
      try { await fn(); openClient(id); } catch (e) { alert(e.message); } } }, label);
    const checklist = el("div", {}, el("h3", { style: "margin-top:18px" }, "Document checklist"),
      el("p", { class: "muted" }, "Press \u201cSend reminder\u201d to email the client every open item. For partner clients, the partner firm is copied on every email."),
      d.checklist.some(it => !it.done_at) ? el("button", { class: "btn small", type: "button", style: "margin-bottom:8px", onclick: async ev => {
        const n = d.checklist.filter(it => !it.done_at).length;
        if (!confirm("Email " + c.name + " a reminder for " + n + " open item(s)?")) return;
        ev.target.disabled = true;
        try { await api("/api/admin/clients/" + id + "/checklist/remind", { method: "POST", body: {} }); alert("Reminder sent."); openClient(id); } catch (e) { alert(e.message); ev.target.disabled = false; } } }, "Send reminder") : null,
      d.checklist.length ? d.checklist.map(it => el("div", { class: "todo" + (it.done_at ? " done" : "") }, el("b", {}, (it.done_at ? "✓ " : "○ ") + it.label),
        it.answer ? el("span", { class: "cx-answer" }, "Client's answer: " + it.answer) : it.document_id ? el("a", { class: "btn line small", href: "/api/admin/documents/" + it.document_id + "/download" }, "Open file") : null,
        it.done_at ? el("small", { class: "muted" }, date(it.done_at)) : el("small", { class: "muted" }, "Waiting"),
        ckAct(it, it.done_at ? "Reopen" : "Mark received", () => api("/api/admin/checklist/" + it.id, { method: "PUT", body: { done: !it.done_at } })),
        ckAct(it, "Remove", () => { if (!confirm("Remove \u201c" + it.label + "\u201d from the checklist?")) return; return api("/api/admin/checklist/" + it.id, { method: "DELETE" }); })))
        : el("p", { class: "muted" }, "Nothing on the checklist."),
      ckAdd,
      el("button", { class: "btn small", type: "button", style: "margin-top:6px;margin-right:8px", onclick: async ev => {
        ev.target.disabled = true;
        try { const r = await api("/api/admin/clients/" + id + "/checklist/auto", { method: "POST", body: {} }); alert(r.added ? r.added + " item(s) added for this client's open work." : "The checklist already has everything for this client's open work."); openClient(id); } catch (e) { alert(e.message); ev.target.disabled = false; } } }, "Fill checklist for this work"),
      el("button", { class: "btn small", type: "button", style: "margin-top:6px", onclick: async () => {
        if (!ckAdd.value.trim()) return;
        try { await api("/api/admin/clients/" + id + "/checklist", { method: "POST", body: { labels: ckAdd.value.split("\n") } }); openClient(id); } catch (e) { alert(e.message); } } }, "Add to checklist"));

    const pendingApproval = d.documents.filter(x => x.needs_approval && !x.approved_at).length;
    const unpaid = d.invoices.filter(i => i.status === "unpaid").length;
    const head = el("div", { class: "card clienthead" },
      el("div", { class: "row", style: "justify-content:space-between;align-items:flex-start" },
        el("div", {}, el("h2", { style: "margin:0" }, c.client_no ? el("span", { class: "cno", style: "font-size:.8rem;vertical-align:3px" }, "#" + c.client_no) : null, c.name), el("p", { class: "muted", style: "margin:4px 0 0" }, [c.company, c.email, c.phone].filter(Boolean).join(" · "))),
        el("span", { class: "pill stage-" + c.stage }, STAGE[c.stage] || c.stage)),
      el("div", { class: "kpis" },
        el("div", {}, el("b", {}, d.services.filter(x => !["Completed", "Submitted"].includes(x.status)).length), el("span", {}, "Open work")),
        el("div", {}, el("b", {}, d.documents.length), el("span", {}, "Documents")),
        el("div", {}, el("b", {}, pendingApproval), el("span", {}, "Awaiting approval")),
        el("div", {}, el("b", {}, unpaid), el("span", {}, "Unpaid invoices")),
        el("div", {}, el("b", {}, d.orders.length), el("span", {}, "Orders"))),
      (d.partnerCases || []).length ? el("p", { class: "via-partner-box" }, el("b", {}, "Partner client: " + d.partnerCases[0].partner_name), " · ",
        d.partnerCases.map(x => x.ref + " " + x.service + " (" + x.status + ")").join(" · "),
        el("br"), el("small", {}, "Sent to us by this partner firm. Every order, with the partner's notes and messages, is listed under \"Partner orders\" below.")) : "",
      el("p", { class: "muted", style: "margin:10px 0 0;font-size:.82rem" }, (c.client_no ? "Client #" + c.client_no + " · " : "") + "Client since " + date(c.created_at),
        c.referrer_name ? [" · 🎁 Referred by ", el("a", { href: "#", onclick: ev => { ev.preventDefault(); openClient(c.referred_by); } }, c.referrer_name)] : [" · ", el("button", { class: "linkbtn", type: "button", onclick: async () => {
          const em = prompt("Who recommended " + c.name + "? Enter that client's email.\n\nThey will earn the referral cashback when " + c.name + " pays their first invoice.");
          if (!em) return;
          try { await api("/api/admin/clients/" + id + "/referrer", { method: "POST", body: { email: em.trim() } }); openClient(id); } catch (e) { alert(e.message); }
        } }, "Add who referred them")]),
      P.waBox(c.phone, waTemplates, { name: first }));
    // Orders a partner firm placed for this client: one block each, with the partner's note, messages, files and a status box.
    const partnerOrders = (d.partnerCases || []).length ? el("div", { class: "card" },
      el("h2", {}, "Partner orders (" + d.partnerCases.length + ")"),
      el("p", { class: "muted" }, "Placed by " + d.partnerCases[0].partner_name + " for this client. The partner sees the status and your note in their portal."),
      d.partnerCases.map(pc => {
        const st = el("select", {}, (d.caseStatuses || [pc.status]).map(x => el("option", { value: x, selected: x === pc.status ? "" : null }, x)));
        const note = el("input", { maxlength: 500, placeholder: "Note or question for the partner (optional)" });
        const pm = el("div", { class: "m", role: "status" });
        const save = el("button", { class: "btn small", type: "button", onclick: async () => {
          save.disabled = true;
          try { await api("/api/admin/partners/cases/" + pc.id, { method: "PUT", body: { status: st.value, note: note.value } }); openClient(id); }
          catch (e) { msg(pm, e.message); save.disabled = false; }
        } }, "Save");
        const talk = pc.events.filter(e => e.note);
        return el("div", { class: "porder" },
          el("div", { class: "row", style: "justify-content:space-between" }, el("b", {}, pc.ref + " · " + pc.service), pill(pc.status)),
          el("div", { class: "muted" }, "Ordered " + date(pc.created_at) + (pc.created_by ? " by " + pc.created_by : "") + " · fee " + gbp(pc.fee_pence + pc.gov_pence) + (pc.charged ? " (taken)" : pc.started ? "" : " (not started: waiting for the partner's payment)")),
          pc.note ? el("p", { class: "pnote" }, el("b", {}, "Partner's note: "), pc.note) : null,
          pc.result ? el("p", {}, el("b", {}, "Result: "), pc.result) : null,
          talk.length ? el("div", { class: "ptalk" }, el("b", {}, "Notes and messages"), talk.map(e => el("div", {}, el("span", { class: "muted" }, date(e.at) + (e.by ? " · " + e.by : "") + " · "), e.note))) : el("div", { class: "muted" }, "No messages on this order yet."),
          pc.docs.length ? el("div", { class: "ptalk" }, el("b", {}, "Files"), pc.docs.map(x => el("div", {}, x.from_partner ? "From partner: " : "From us: ", el("a", { href: "/api/admin/partners/cases/docs/" + x.id }, "⬇ " + x.title)))) : null,
          el("div", { class: "row", style: "margin-top:8px;gap:6px;flex-wrap:wrap" }, st, note, save), pm);
      })) : null;
    // One list, newest first: emails and WhatsApp, drafts and the client's comments, uploads, orders, letters, invoices, status changes.
    const activityList = () => {
      const all = d.activity || [];
      if (!all.length) return el("p", { class: "muted" }, "Nothing recorded yet.");
      const KIND = { all: "All", message: "Messages and comments", doc: "Documents", work: "Work and orders", money: "Quotes, letters and invoices" };
      const list = el("div", { class: "actlist" }), bar = el("div", { class: "actbar" });
      const show = k => {
        [...bar.children].forEach(b => b.setAttribute("aria-pressed", b.dataset.k === k));
        const rows = all.filter(a => k === "all" || a.kind === k);
        list.replaceChildren(...(rows.length ? rows.map(a => el("div", { class: "act who-" + a.who.toLowerCase() },
          el("div", { class: "act-when" }, dateTime(a.at)),
          el("div", {}, el("span", { class: "act-who" }, a.who), el("b", {}, a.text), a.detail ? el("div", { class: "act-detail" }, a.detail) : null))) : [el("p", { class: "muted" }, "Nothing of this kind yet.")]));
      };
      Object.keys(KIND).forEach(k => { const n = k === "all" ? all.length : all.filter(a => a.kind === k).length; bar.append(el("button", { type: "button", class: "btn line small", "data-k": k, onclick: () => show(k) }, KIND[k] + " (" + n + ")")); });
      show("all");
      return el("div", {}, bar, list);
    };
    const dateTime = v => { const x = new Date(v); return isNaN(x) ? "" : x.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "Europe/London" }); };
    function recordPay(c) {
      const m = el("div", { class: "m", role: "status" });
      const svcs = Array.from(new Set([c.wanted_service, ...meta.services].filter(Boolean)));
      const f = el("form", { novalidate: true },
        el("div", { class: "grid2" },
          el("div", {}, el("label", {}, "Service *"), el("input", { name: "service", list: "rpSvc", value: c.wanted_service || "", required: true }), el("datalist", { id: "rpSvc" }, svcs.map(x => el("option", { value: x })))),
          el("div", {}, el("label", {}, "Period / tax year"), el("input", { name: "period", placeholder: "e.g. 2024-25" })),
          el("div", {}, el("label", {}, "Amount paid (£) *"), el("input", { name: "amount", inputmode: "decimal", placeholder: "50" })),
          el("div", {}, el("label", {}, "Date paid"), el("input", { name: "date", type: "date", value: new Date().toISOString().slice(0, 10) })),
          el("div", {}, el("label", {}, "Paid by"), el("select", { name: "method" }, ["Bank transfer", "Card", "Payment link", "Cash", "Direct Debit", "Other"].map(x => el("option", {}, x)))),
          el("div", {}, el("label", {}, "Work status"), el("select", { name: "status" }, ["Completed", "Submitted", "In progress", "Not started"].map(x => el("option", {}, x))))),
        el("label", {}, "Note (optional)"), el("input", { name: "note", placeholder: "e.g. paid before the portal" }),
        el("p", { style: "margin-top:10px" }, el("button", { class: "btn gold", type: "submit" }, "Save payment")), m);
      f.addEventListener("submit", async ev => {
        ev.preventDefault(); busy(f, true); msg(m, "");
        const v = Object.fromEntries(new FormData(f));
        try { const r = await api("/api/admin/clients/" + c.id + "/payments", { method: "POST", body: v }); msg(m, "Saved as " + r.number + " (paid). No email is sent to the client.", true); await openClient(c.id); loadClients(); }
        catch (e) { msg(m, e.message); } finally { busy(f, false); }
      });
      return el("div", { class: "card" }, el("h2", {}, "Record a payment"), el("p", { class: "muted" }, "For money received outside the portal (for example before the portal existed). It is saved as a paid invoice and a work line, and shows in the client's history. Nothing is emailed."), f);
    }
    // ----- monthly plan (Stripe subscription)
    function monthlyCard(c) {
      const months = Array.from({ length: 6 }, (_, i) => { const n = new Date(), t = new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth() + i, 1)); return [t.toISOString().slice(0, 10), t.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })]; });
      const startSel = (v, on) => el("select", Object.assign({ name: "start", "aria-label": "First payment" }, on ? { onchange: on } : {}), months.map(([k, t], i) => el("option", { value: k, selected: k === (v || months[on ? 0 : 1][0]) }, i ? t : "This month, when they set it up")));
      const m = el("div", { class: "m", role: "status" });
      const act = (pl, a, q) => el("button", { class: "btn small " + (a === "cancel" ? "danger" : "line"), type: "button", onclick: async () => {
        if (!confirm(q)) return;
        try { await api("/api/admin/plans/" + pl.id + "/" + a, { method: "POST" }); openClient(c.id, "billing"); } catch (e) { alert(e.message); }
      } }, a === "cancel" ? "Cancel plan" : a === "pause" ? "Pause" : "Resume");
      const list = table([
        ["Plan", pl => el("span", {}, el("b", {}, pl.service), pl.note ? el("div", { class: "muted" }, pl.note) : "")],
        ["Monthly", pl => gbp(pl.amount_pence) + (pl.fee_pence ? " + " + gbp(pl.fee_pence) + " fee" : "")],
        ["Status", pl => el("span", {}, pill(pl.label), pl.method ? el("div", { class: "muted" }, pl.method) : "", pl.status === "pending" ? el("div", {}, el("small", { class: "muted" }, "First payment "), startSel(pl.start_on, async ev => { try { await api("/api/admin/plans/" + pl.id + "/start", { method: "PUT", body: { start: ev.target.value } }); } catch (e) { alert(e.message); } openClient(c.id, "billing"); })) : "")],
        ["Paid", pl => pl.months_paid + " month" + (pl.months_paid === 1 ? "" : "s") + (pl.last_paid_at ? " · last " + date(pl.last_paid_at) : "")],
        ["", pl => pl.status === "cancelled" ? "" : el("span", { class: "row", style: "gap:6px;flex-wrap:nowrap" },
          pl.status === "active" ? act(pl, "pause", "Pause " + pl.service + "? No payments are taken until you resume.") : pl.status === "paused" ? act(pl, "resume", "Resume the monthly payments?") : "",
          act(pl, "cancel", "Cancel " + pl.service + " (" + gbp(pl.amount_pence) + " a month)? " + (pl.status === "pending" ? "" : "Stripe stops taking payments straight away.")))],
      ], d.plans || [], "No monthly plan yet.");
      const svcs = Array.from(new Set(["Bookkeeping (monthly)", "Payroll (monthly)", "VAT returns (quarterly, paid monthly)", "Management accounts (monthly)", c.wanted_service, ...meta.services].filter(Boolean)));
      const f = el("form", { novalidate: true },
        el("div", { class: "grid2" },
          el("div", {}, el("label", {}, "Service *"), el("input", { name: "service", list: "mpSvc", required: true }), el("datalist", { id: "mpSvc" }, svcs.map(x => el("option", { value: x })))),
          el("div", {}, el("label", {}, "Monthly fee (£) *"), el("input", { name: "amount", inputmode: "decimal", placeholder: "e.g. 75" }))),
        el("label", {}, "First payment"), startSel(),
        el("label", {}, "Note for the client (optional)"), el("input", { name: "note", maxlength: 200, placeholder: "e.g. up to 100 transactions a month" }),
        el("p", { style: "margin-top:10px" }, el("button", { class: "btn gold", type: "submit" }, "Create plan and email the client")), m);
      f.addEventListener("submit", async ev => {
        ev.preventDefault(); busy(f, true); msg(m, "");
        try { await api("/api/admin/clients/" + c.id + "/plans", { method: "POST", body: Object.fromEntries(new FormData(f)) }); await openClient(c.id, "billing"); }
        catch (e) { msg(m, e.message); busy(f, false); }
      });
      return el("div", { class: "card" }, el("h2", {}, "Monthly plan (Direct Debit)"),
        el("p", { class: "muted" }, "The client gets an email and a \"Set up Direct Debit\" button in their portal. After that Stripe takes the fee every month; each payment shows here as a paid invoice and a new work line." + (d.stripeOn ? "" : " Stripe is not switched on, so the client cannot set it up yet.") + (d.stripeOn && !d.ddOn ? " Direct Debit is not switched on in Stripe yet: the client can only use a card." : "")),
        list, el("h3", { style: "margin-top:18px" }, "New monthly plan"), f);
    }
    // ----- Companies House deadlines
    function chCard(c) {
      const co = d.company, m = el("div", { class: "m", role: "status" });
      const track = co ? co.track : ["accounts", "cs", "ct_pay", "ct600"];
      const num = el("input", { name: "number", value: co ? co.company_number : "", placeholder: "e.g. 12345678", maxlength: 10, style: "max-width:200px" });
      const boxes = Object.entries(d.chTrack || {}).map(([k, label]) => el("label", { class: "row", style: "font-weight:600;gap:8px;margin:6px 0" }, el("input", { type: "checkbox", value: k, checked: track.includes(k), style: "width:auto" }), label));
      const search = el("input", { placeholder: "Or search by company name", style: "max-width:320px" }), results = el("div");
      const doSearch = async () => {
        if (search.value.trim().length < 2) return;
        results.replaceChildren(el("p", { class: "muted" }, "Searching…"));
        try { const r = await api("/api/admin/companies-house/search?q=" + encodeURIComponent(search.value.trim()));
          results.replaceChildren(...(r.items.length ? r.items.map(x => el("button", { type: "button", class: "btn line small", style: "display:block;margin:4px 0;text-align:left", onclick: () => { num.value = x.number; results.replaceChildren(); } }, x.number + " · " + x.name + " (" + x.status + ")")) : [el("p", { class: "muted" }, "Nothing found.")])); }
        catch (e) { results.replaceChildren(el("p", { class: "msg err" }, e.message)); }
      };
      search.addEventListener("keydown", e => { if (e.key === "Enter") { e.preventDefault(); doSearch(); } });
      const save = el("button", { class: "btn gold", type: "button", onclick: async () => {
        msg(m, ""); save.disabled = true;
        try { const r = await api("/api/admin/clients/" + c.id + "/companies-house", { method: "PUT", body: { number: num.value, track: boxes.map(b => b.querySelector("input")).filter(i => i.checked).map(i => i.value) } });
          msg(m, "Checked. " + r.added + " deadline(s) added" + (r.moved ? ", " + r.moved + " moved" : "") + (r.filed ? ", " + r.filed + " marked filed" : "") + ".", true); setTimeout(() => openClient(c.id, "details"), 900); }
        catch (e) { msg(m, e.message); save.disabled = false; }
      } }, co ? "Save and check now" : "Link and check");
      const info = co ? el("div", { class: "p-bank", style: "margin:10px 0" },
        el("span", {}, "Company"), el("span", {}, (co.company_name || "—") + (co.company_status ? " (" + co.company_status + ")" : "")),
        el("span", {}, "Next accounts"), el("span", {}, co.accounts_period_end ? "year ended " + date(co.accounts_period_end) + ", due " + date(co.accounts_due) : "—"),
        el("span", {}, "Confirmation statement"), el("span", {}, co.cs_due ? "due " + date(co.cs_due) : "—"),
        el("span", {}, "Last checked"), el("span", {}, co.fetched_at ? date(co.fetched_at) + (co.error ? " – " + co.error : "") : "not yet")) : "";
      return el("div", { class: "card" }, el("h2", {}, "Companies House deadlines"),
        el("p", { class: "muted" }, "Link the company and we read its deadlines from the public register every day. Each ticked deadline becomes a work line with a due date, so the client gets the usual reminders (60 to 5 days before). When the register shows it was filed, the line is marked Submitted."),
        d.chOn ? "" : el("p", { class: "msg err" }, "The Companies House API key is not set up yet, so checking does not work. Add the secret CH_API_KEY in Cloudflare."),
        info, el("label", {}, "Company number"), el("div", { class: "row", style: "gap:8px;flex-wrap:wrap" }, num, search, el("button", { class: "btn line small", type: "button", onclick: doSearch }, "Search")), results,
        el("label", { style: "margin-top:12px" }, "Deadlines to track"), ...boxes,
        el("p", { class: "row", style: "margin-top:12px;gap:8px" }, save, co ? el("button", { class: "btn line", type: "button", onclick: async () => { if (!confirm("Stop tracking this company? Work lines already made are kept.")) return; await api("/api/admin/clients/" + c.id + "/companies-house", { method: "DELETE" }); openClient(c.id, "details"); } }, "Unlink") : ""), m,
        el("hr", { style: "border:0;border-top:1px solid var(--rule);margin:18px 0" }),
        el("label", { class: "row", style: "gap:8px;font-weight:600" }, el("input", { type: "checkbox", style: "width:auto", checked: !!c.no_chase, onchange: async ev => { try { await api("/api/admin/clients/" + c.id + "/no-chase", { method: "PUT", body: { paused: ev.target.checked } }); } catch (e) { alert(e.message); ev.target.checked = !ev.target.checked; } } }), "Do not send automatic reminders (chasers) to this client"));
    }
    const panes = {
      overview: [c.stage === "rejected" ? el("div", { class: "card" }, el("p", {}, "Rejected. " + (c.reject_reason || ""))) : (c.stage === "active" && !d.quote ? null : onboard),
        el("div", { class: "card" }, el("h2", {}, "Work and status"), workList(), el("h3", { style: "margin-top:22px" }, "Everything that has happened"), activityList()), partnerOrders, checklist ? el("div", { class: "card" }, checklist) : null].filter(Boolean),
      work: [el("div", { class: "card" }, el("h2", {}, "Work and status"), el("p", { class: "muted" }, "Under review → In progress → Completed. The client sees this in their portal."), workList(), el("h3", { style: "margin-top:22px" }, "Add work"), serviceForm(c, null)), window.NGPractice ? window.NGPractice.taxCard(id) : null, el("div", { class: "card" }, el("h2", {}, "Everything that has happened"), activityList()), partnerOrders].filter(Boolean),
      docs: [el("div", { class: "card" }, el("h2", {}, "Send a document to the client"), up), el("div", { class: "card" }, el("h2", {}, "All documents"), docs)],
      billing: [el("div", { class: "card" }, el("h2", {}, "Agreements and invoices"), el("p", { class: "muted" }, "Total paid: " + gbp(d.invoices.filter(i => i.status === "paid").reduce((a, i) => a + i.amount_pence, 0))), invoices), monthlyCard(c), recordPay(c), c.stage === "active" ? onboard : null].filter(Boolean),
      orders: [el("div", { class: "card" }, el("h2", {}, "Orders"), orderTable(d.orders.map(o => ({ ...o, client_name: c.name, client_email: c.email }))))],
      details: [el("div", { class: "card" }, el("h2", {}, "Client details"), details), chCard(c), uploadLinksCard("clients", c.id, c.name)],
      chat: [el("div", { class: "card" }, el("h2", {}, "Chat with " + c.name), el("p", { class: "muted" }, "The client sees this under Messages in their portal. New messages appear here within a few seconds; the client is emailed when you write after a quiet spell."), (clientChat = window.P.chatBox("/api/admin/clients/" + id + "/chat", "firm", { files: "/api/admin/clients/" + id + "/chat/file/", del: "/api/admin/clients/" + id + "/chat/", suggest: "/api/admin/clients/" + id + "/chat/suggest", clientName: c.name, placeholder: "Write to " + c.name + "…", onNew: () => loadClients() })).node)],
    };
    const labels = { overview: "Overview", work: "Work", docs: "Documents" + (pendingApproval ? " (" + pendingApproval + ")" : ""), billing: "Billing" + (unpaid ? " (" + unpaid + ")" : ""), chat: "Chat" + (d.chatUnread ? " (" + d.chatUnread + " new)" : ""), orders: "Orders", details: "Details" };
    const body = el("div");
    const tabsEl = el("div", { class: "tabs subtabs", role: "tablist" });
    const showPane = k => { window.__clientPane = k; if (clientChat) { if (k === "chat") clientChat.start(); else clientChat.stop(); } [...tabsEl.children].forEach(b => b.setAttribute("aria-selected", b.dataset.k === k)); body.replaceChildren(...panes[k]); };
    Object.keys(panes).forEach(k => tabsEl.append(el("button", { role: "tab", type: "button", "data-k": k, onclick: () => showPane(k) }, labels[k])));
    // phones: the client opens full screen in place of the list (no scrolling down), with a way back
    const split = $("clientView").closest(".split");
    const fresh = !split.classList.contains("cv-open") || split.dataset.cid !== String(id);
    const back = el("button", { class: "btn small line cv-back", type: "button", onclick: () => { split.classList.remove("cv-open"); split.dataset.cid = ""; $("tClients").scrollIntoView(); } }, "← All clients");
    $("clientView").replaceChildren(back, head, tabsEl, body);
    split.classList.add("cv-open"); split.dataset.cid = String(id);
    if (fresh && window.matchMedia("(max-width:860px)").matches) $("tClients").scrollIntoView();
    showPane(pane && panes[pane] ? pane : (c.stage === "kyc" || c.stage === "review" ? "overview" : window.__clientPane && window.__clientPane !== "overview" && currentPaneClient === id ? window.__clientPane : "overview"));
    currentPaneClient = id;
  }

  // ID received some other way (email, WhatsApp): staff add it here and, with an accepted quote, send the agreement + invoice straight away.
function staffKycForm(c, d) {
  const hasQuote = !!(d.quote && d.quote.kind !== "invite");
  const box = el("p", { class: "msg" });
  const f = el("form", { class: "card", style: "margin-top:12px;background:#fbf8f0" },
    el("h3", { style: "margin-top:0" }, "Got the ID by email? Add it here"),
    el("p", { class: "muted" }, "Photo ID is required. Proof of address is optional."),
    el("label", {}, "Photo ID (passport or driving licence)", el("input", { type: "file", name: "id_file", accept: "image/*,application/pdf" })),
    el("label", {}, "Proof of address (optional)", el("input", { type: "file", name: "address_file", accept: "image/*,application/pdf" })),
    el("p", { style: "margin-top:10px" }, el("button", { class: "btn gold", type: "submit" }, hasQuote ? "Save ID and send agreement + invoice" : "Save ID")),
    box);
  f.addEventListener("submit", async ev => {
    ev.preventDefault();
    const fd = new FormData(f); fd.append("send", hasQuote ? "1" : "0");
    const btn = f.querySelector("button[type=submit]"); btn.disabled = true; box.textContent = "Saving…";
    try {
      const r = await api("/api/admin/clients/" + c.id + "/kyc-upload", { method: "POST", body: fd });
      alert(r.sent ? "ID saved. The agreement and invoice" + (r.invoice ? " (" + r.invoice + ")" : "") + " have been sent to the client." : "ID saved. Now send the agreement and invoice below.");
      openClient(c.id); try { loadSignups(); } catch (e) {}
    } catch (e) { box.textContent = e.message; btn.disabled = false; }
  });
  return f;
}

function approveForm(c, q) {
    if (q && q.kind === "invite") {
      const box = el("div", { class: "m" });
      return el("div", {}, el("p", { class: "msg ok" }, "Portal invite " + q.number + " (no fee). Approving the ID opens the client's portal and adds their document checklist."),
        el("button", { class: "btn gold", type: "button", onclick: async ev => {
          ev.target.disabled = true;
          try { await api("/api/admin/clients/" + c.id + "/approve", { method: "POST", body: {} }); alert("ID approved. The client's portal is open and they have been emailed."); openClient(c.id); loadSignups(); }
          catch (e) { msg(box, e.message); ev.target.disabled = false; }
        } }, "Approve ID and open portal"), box);
    }
    const svc = (q && q.service) || c.wanted_service || meta.services[0];
    let qck = null; try { qck = q ? JSON.parse(q.checklist || "[]") : null; } catch (e) {}
    const ck = el("textarea", { name: "checklist", style: "min-height:90px" }, ((qck && qck.length) ? qck : (meta.checklists[svc] || [])).join("\n"));
    const sel = el("select", { name: "service" }, meta.services.map(x => el("option", { value: x, selected: x === svc }, x)));
    sel.addEventListener("change", () => { ck.value = (meta.checklists[sel.value] || []).join("\n"); });
    const f = el("form", { novalidate: true },
      el("div", { class: "grid2" },
        el("div", {}, el("label", {}, "Service"), sel),
        el("div", {}, el("label", {}, "Fee (£) *"), el("input", { name: "fee", inputmode: "decimal", placeholder: "150", value: q ? (q.fee_pence / 100).toFixed(2) : "" })),
        el("div", {}, el("label", {}, "Period / year"), el("input", { name: "period", placeholder: "e.g. 2025/26", value: q ? q.period || "" : "" }))),
      q ? el("p", { class: "msg ok" }, "Prefilled from accepted quote " + q.number + ". Sending closes the quote.") : null,
      el("label", {}, "What is included (goes into the letter)"),
      el("textarea", { name: "scope", style: "min-height:80px", placeholder: "e.g. Preparing and filing your 2025/26 Self Assessment tax return, including one rental property." }, q ? q.scope || "" : ""),
      el("label", {}, "Documents the client must upload after paying (one per line)"), ck,
      el("p", { style: "margin-top:12px" }, el("button", { class: "btn gold", type: "submit" }, c.stage === "review" ? "Approve ID and send agreement + invoice" : "Send agreement + invoice")),
      el("div", { class: "m" }));
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); busy(f, true);
      const fd = new FormData(f);
      try {
        const r = await api("/api/admin/clients/" + c.id + "/approve", { method: "POST", body: { service: fd.get("service"), fee: fd.get("fee"), period: fd.get("period"), scope: fd.get("scope"), checklist: String(fd.get("checklist") || "").split("\n") } });
        alert("Sent. Invoice " + r.invoice + " created and the client has been emailed."); openClient(c.id); loadSignups();
      } catch (e) { msg(f.querySelector(".m"), e.message); busy(f, false); }
    });
    return f;
  }
  // the To do list itself is drawn by portal-today.js
  async function loadSignups() { if (window.ngLoadTodo) await window.ngLoadTodo(); }
  async function loadSettings() {
    const st = await api("/api/admin/settings");
    const f = $("settingsForm");
    for (const k of ["account_name", "bank_name", "sort_code", "account_number", "pay_link", "dd_link", "letter_template"]) f.elements[k].value = st[k] || "";
    f.elements.biz_card_fee.value = st.biz_card_fee === undefined || st.biz_card_fee === "" ? "2.5" : st.biz_card_fee;
    if (f.elements.referral_percent) f.elements.referral_percent.value = st.referral_percent || "20";
    f.elements.bank_transfer_on.checked = st.bank_transfer_on === "1";
    if (f.elements.invoice_auto_send) f.elements.invoice_auto_send.checked = st.invoice_auto_send === "1";
  }
  $("settingsForm").addEventListener("submit", async ev => {
    ev.preventDefault(); const f = ev.target; busy(f, true);
    try { const v = Object.fromEntries(new FormData(f)); v.bank_transfer_on = f.elements.bank_transfer_on.checked ? "1" : "0"; if (f.elements.invoice_auto_send) v.invoice_auto_send = f.elements.invoice_auto_send.checked ? "1" : "0"; await api("/api/admin/settings", { method: "PUT", body: v }); msg(f.querySelector(".m"), "Saved.", true); loadSettings(); }
    catch (e) { msg(f.querySelector(".m"), e.message); }
    busy(f, false);
  });

  // ----- quotes -----
  // "invoiced" is shown by what happened to the invoice: paid or still waiting
  const qLabel = (q, invStatus) => q.kind === "invite" && q.status === "invoiced" ? "Closed – portal open"
    : q.status === "invoiced" ? (invStatus === "paid" ? "Quote closed – payment received" : invStatus === "cancelled" ? "Quote closed – invoice cancelled" : "Quote closed – waiting for payment")
    : QSTATUS[q.status] || q.status;
  const QSTATUS = { sent: "Sent", viewed: "Viewed", accepted: "Accepted", invoiced: "Quote closed", expired: "Expired", withdrawn: "Withdrawn", replaced: "Replaced", declined: "Declined" };
  function setupQuotes() {
    const sel = $("qService");
    meta.services.forEach(x => sel.append(el("option", { value: x }, x)));
    const fillCk = () => { $("qChecklist").value = (meta.checklists[sel.value] || []).join("\n"); };
    sel.addEventListener("change", fillCk); fillCk();
    const setKind = () => {
      const inv = $("qKind").value === "invite";
      $("qFeeBox").classList.toggle("hide", inv); $("qPaidBox").classList.toggle("hide", inv);
      $("qSubmit").textContent = inv ? "Create and email portal invite" : "Create and email quote";
      $("qCkLabel").textContent = inv ? "Documents the client should upload once the portal opens (one per line)" : "Documents the client must upload after paying (one per line)";
    };
    $("qKind").addEventListener("change", setKind); setKind();
    $("newQuoteBtn").addEventListener("click", () => $("newQuote").classList.toggle("hide"));
    // "Prepare quote" from Renewals: opens this form filled in; nothing is sent until staff press the button
    window.ngPrefillQuote = v => {
      document.querySelector('[data-tab="tQuotes"]').click();
      const f = $("newQuoteForm"); f.reset(); msg(f.querySelector(".m"), "");
      for (const [k, x] of Object.entries(v)) if (f.elements[k]) f.elements[k].value = x == null ? "" : x;
      setKind(); fillCk(); $("newQuote").classList.remove("hide"); f.scrollIntoView({ behavior: "smooth" });
    };
    $("quoteFilter").addEventListener("change", loadQuotes);
    $("newQuoteForm").addEventListener("submit", async ev => {
      ev.preventDefault(); const f = ev.target; const box = f.querySelector(".m"); busy(f, true); msg(box, "");
      const fd = Object.fromEntries(new FormData(f));
      fd.checklist = String(fd.checklist || "").split("\n"); fd.paid = fd.paid === "1"; fd.no_kyc = fd.no_kyc === "1"; fd.with_letter = fd.with_letter === "1";
      fd.no_email = fd.no_email === "1";
      fd.lines = String(fd.lines_text || "").split("\n").map(x => x.split("|")).filter(x => x.length >= 2 && x[0].trim()).map(x => ({ label: x[0].trim(), amount: x[x.length - 1].trim() })); delete fd.lines_text;
      if (fd.lines.length && !fd.fee) fd.fee = "";
      try {
        const r = await api("/api/admin/quotes", { method: "POST", body: fd });
        const wasInvite = fd.kind === "invite"; f.reset(); fillCk(); setKind();
        msg(box, (wasInvite ? "Portal invite " : "Quote ") + r.number + (r.emailed ? " created and emailed to the client." : " created – not emailed. Share this link with the client: " + r.link), true);
        loadQuotes(); openQuote(r.id);
      } catch (e) { msg(box, e.message); }
      busy(f, false);
    });
    loadQuotes();
  }
  async function loadQuotes() {
    const r = await api("/api/admin/quotes?status=" + encodeURIComponent($("quoteFilter").value));
    const open = r.items.filter(q => ["sent", "viewed", "accepted"].includes(q.status)).length;
    // Quotes issued -> accepted -> payment received, for this month / last 30 days / all time
    const PER = { month: "This month", d30: "Last 30 days", all: "All time" };
    const per = window.__qPer || "all", f = (r.funnel || {})[per];
    if (f) {
      const pc = (a, b) => b ? Math.round(a * 100 / b) + "%" : "–";
      const tile = (n, label, money, sub) => el("div", {}, el("b", {}, n), el("span", {}, label), el("small", { class: "muted", style: "display:block" }, gbp(money) + (sub ? " · " + sub : "")));
      $("quoteFunnel").replaceChildren(
        el("div", { class: "row", style: "gap:6px;margin-bottom:8px;flex-wrap:wrap" }, Object.entries(PER).map(([k, l]) => el("button", { type: "button", class: "btn small" + (k === per ? "" : " line"), onclick: () => { window.__qPer = k; loadQuotes(); } }, l))),
        el("div", { class: "kpis" },
          tile(f.issued || 0, "Quotes issued", f.issued_p, (f.waiting || 0) + " waiting for the client"),
          tile(f.accepted || 0, "Accepted", f.accepted_p, pc(f.accepted, f.issued) + " of issued"),
          tile(f.paid || 0, "Payment received", f.paid_p, pc(f.paid, f.accepted) + " of accepted")));
    }
    $("quoteCount").textContent = !$("quoteFilter").value && open ? "(" + open + " open)" : "";
    quoteItems = r.items; drawQuotes();
  }
  // filter buttons by where the quote stands, with counts, plus search
  let quoteItems = [], quoteTab = "all";
  const QTABS = [["all", "All", q => !["withdrawn", "replaced"].includes(q.status)], ["waiting", "Waiting for client", q => ["sent", "viewed"].includes(q.status)], ["accepted", "Accepted – ID check", q => q.status === "accepted"],
    ["unpaid", "Waiting for payment", q => q.status === "invoiced" && q.kind !== "invite" && q.inv_status !== "paid" && q.inv_status !== "cancelled"], ["paid", "Payment received", q => q.inv_status === "paid"],
    ["invite", "Portal invites", q => q.kind === "invite"], ["ended", "Cancelled / replaced / expired", q => ["expired", "withdrawn", "replaced", "declined"].includes(q.status)]];
  $("quoteSearch").addEventListener("input", () => drawQuotes());
  const quoteDf = window.P.dateFilter($("quoteDate"), () => drawQuotes());
  document.addEventListener("admin-show", ev => { const d = ev.detail; if (d.tab !== "tQuotes") return; quoteTab = d.view || "all"; quoteDf.set(d.date || ""); $("quoteSearch").value = ""; drawQuotes(); });
  function drawQuotes() {
    const s = $("quoteSearch").value.trim().toLowerCase();
    const hit = q => quoteDf.ok(q.created_at) && (!s || [q.number, q.name, q.email, q.company, q.service, q.invoice_number].join(" ").toLowerCase().includes(s));
    $("quoteTabs").replaceChildren(...QTABS.map(([k, l, f]) => el("button", { type: "button", class: "btn small" + (k === quoteTab ? "" : " line"), onclick: () => { quoteTab = k; drawQuotes(); } }, l + " (" + quoteItems.filter(q => f(q) && hit(q)).length + ")")));
    const items = quoteItems.filter(q => QTABS.find(t => t[0] === quoteTab)[2](q) && hit(q));
    $("quotesBox").replaceChildren(table([
      ["Quote", q => el("span", {}, el("b", {}, q.number), el("div", { class: "muted" }, window.P.when(q.created_at)))],
      ["Client", q => el("span", {}, el("b", {}, q.name), el("div", { class: "muted" }, q.email))],
      ["Service", q => q.service], ["Fee", q => q.kind === "invite" ? el("span", { class: "muted" }, "Invite only") : el("span", {}, gbp(q.fee_pence), q.prepaid ? el("div", { class: "muted" }, "Already paid") : null, q.no_kyc ? el("div", { class: "muted" }, "No ID check") : null, q.with_letter ? el("div", { class: "muted" }, q.letter_signed_at ? "Letter signed with quote" : "Letter sent with quote") : null)],
      ["Status", q => el("span", {}, el("span", { class: "pill " + (q.inv_status === "paid" ? "Paid" : q.status === "invoiced" && q.kind !== "invite" ? "Waiting" : "") }, qLabel(q, q.inv_status)),
        q.invoice_number ? el("div", { class: "muted" }, q.invoice_number + (q.inv_status === "paid" && q.paid_at ? " · paid " + date(q.paid_at) : "")) : null)],
      ["Reminders", q => q.status === "invoiced" && q.kind !== "invite" && q.inv_status === "unpaid" && q.inv_id ? payRemind({ id: q.inv_id, number: q.invoice_number, name: q.name, email: q.email, n: q.pay_reminders || 0, last: q.pay_reminded_at, says: q.says_paid }, loadQuotes)
        : ["sent", "viewed"].includes(q.status) ? el("span", { class: "row", style: "gap:6px;flex-wrap:wrap" },
        q.reminders >= 3 ? el("span", { class: "pill" }, "Limit reached") : remindBtn(q),
        q.reminders ? el("small", { class: "muted", style: "width:100%" }, q.reminders + " of 3 sent · last " + date(q.reminded_last)) : "") : (q.reminders ? el("small", { class: "muted" }, q.reminders + " sent") : "")],
      ["", q => ["sent", "viewed", "accepted"].includes(q.status) ? window.P.holdButton("Hold to cancel", async () => {
        await api("/api/admin/quotes/" + q.id + "/withdraw", { method: "POST" }); await loadQuotes();
      }) : ""],
      ["", q => el("button", { class: "btn line small", type: "button", onclick: () => openQuote(q.id) }, "Open")],
    ], items, quoteTab === "all" && !s ? "No quotes yet." : "No quotes here."));
  }
  // payment reminder for an unpaid invoice (max 3)
  function payRemind(i, after) {
    if (i.says) return el("small", { class: "muted" }, "Client says paid – check the bank");
    return el("span", { class: "row", style: "gap:6px;flex-wrap:wrap" },
      i.n >= 3 ? el("span", { class: "pill" }, "Limit reached") : el("button", { class: "btn small gold", type: "button", onclick: async ev => {
        if (!confirm("Email " + i.name + " <" + i.email + "> payment reminder " + (i.n + 1) + " of 3 for invoice " + i.number + "?")) return;
        const b = ev.currentTarget; b.disabled = true;
        try { const r = await api("/api/admin/invoices/" + i.id + "/remind", { method: "POST", body: {} }); alert("Payment reminder " + r.sent + " of " + r.max + " sent."); if (after) await after(); }
        catch (e) { alert(e.message); b.disabled = false; }
      } }, "Payment reminder (" + i.n + "/3)"),
      i.n ? el("small", { class: "muted", style: "width:100%" }, i.n + " of 3 sent · last " + date(i.last)) : "");
  }
  window.ngPayRemind = payRemind;
  function remindBtn(q, after) {
    return el("button", { class: "btn small gold", type: "button", onclick: async ev => {
      const n = (q.reminders || 0) + 1;
      if (!confirm("Email " + q.name + " <" + q.email + "> reminder " + n + " of 3 for quote " + q.number + "?\n\nIt includes a link to the quote; the link sent before keeps working.")) return;
      const b = ev.currentTarget; b.disabled = true;
      try { const r = await api("/api/admin/quotes/" + q.id + "/remind", { method: "POST", body: {} }); alert("Reminder " + r.sent + " of " + r.max + " sent."); await loadQuotes(); if (after) after(); }
      catch (e) { alert(e.message); b.disabled = false; }
    } }, "Send reminder (" + (q.reminders || 0) + "/3)");
  }

  // Upload link: a second person (accountant, co-director, family) can send documents for a quote or a client. Upload only.
  function uploadLinksCard(kind, id, mainName) {
    const box = el("div", { class: "card" }, el("h2", {}, "Upload link for someone else"), el("p", { class: "muted" }, "Loading…"));
    const base = "/api/admin/" + kind + "/" + id + "/upload-links";
    const kb = n => n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB";
    async function draw() {
      let items = [];
      try { items = (await api(base)).items; } catch (e) { box.replaceChildren(el("h2", {}, "Upload link for someone else"), el("p", { class: "msg err" }, e.message)); return; }
      const f = el("form", { novalidate: true },
        el("div", { class: "row", style: "gap:10px;flex-wrap:wrap" },
          el("input", { name: "name", placeholder: "Their name", maxlength: 80, style: "flex:1 1 160px" }),
          el("input", { name: "email", type: "email", placeholder: "Their email", maxlength: 200, style: "flex:1 1 220px" }),
          el("select", { name: "days", style: "flex:0 0 130px" }, [7, 14, 30].map(d => el("option", { value: d, selected: d === 14 ? true : null }, d + " days")))),
        el("label", { class: "row", style: "font-weight:600;gap:8px;margin:8px 0" }, el("input", { type: "checkbox", name: "tell", checked: true, style: "width:auto" }), "Also email " + (mainName || "the main contact") + " that this person can now send documents"),
        el("button", { class: "btn small", type: "submit" }, "Create link and email it"), el("div", { class: "m" }));
      f.addEventListener("submit", async ev => {
        ev.preventDefault(); const fd = new FormData(f); const b = f.querySelector("button"); b.disabled = true;
        try { const r = await api(base, { method: "POST", body: { name: fd.get("name"), email: fd.get("email"), days: fd.get("days"), tellMain: fd.get("tell") === "on" } });
          msg(f.querySelector(".m"), "Link emailed to " + fd.get("email") + ". It works until " + date(r.expires_at) + ".", true); setTimeout(draw, 1200); }
        catch (e) { msg(f.querySelector(".m"), e.message); b.disabled = false; }
      });
      box.replaceChildren(el("h2", {}, "Upload link for someone else"),
        el("p", { class: "muted" }, "For an accountant, co-director or family member who has the documents. They can only upload files or type a secure note (e.g. UTR, authentication code). They never see the quote, documents, invoices or payments. Files sent before the quote is accepted move into the client's documents when it is accepted."),
        items.map(l => el("div", { style: "border-top:1px solid var(--rule);padding:10px 0" },
          el("div", { class: "row", style: "justify-content:space-between;gap:10px;flex-wrap:wrap" },
            el("span", {}, el("b", {}, l.name), " <" + l.email + ">", el("div", { class: "muted" }, (l.active ? "Active until " + date(l.expires_at) : l.revoked_at ? "Switched off " + date(l.revoked_at) : "Expired " + date(l.expires_at)) + " · " + l.uploads + " sent" + (l.last_used_at ? " · last used " + date(l.last_used_at) : ""))),
            l.active ? el("button", { class: "btn line small", type: "button", onclick: async () => { if (!confirm("Switch off " + l.name + "'s link? It stops working at once.")) return; try { await api("/api/admin/upload-links/" + l.id, { method: "DELETE" }); draw(); } catch (e) { alert(e.message); } } }, "Switch off") : null),
          l.files.length ? el("ul", { style: "margin:6px 0 0" }, l.files.map(x => el("li", {}, x.title.replace(/^From [^:]+: /, ""), " · " + kb(x.size) + " · " + date(x.created_at) + " ",
            x.document_id ? el("span", { class: "muted" }, "(in Documents)") : el("a", { href: "/api/admin/link-uploads/" + x.id + "/file" }, "Download")))) : null)),
        f);
    }
    draw();
    return box;
  }
  async function openQuote(id) {
    const d = await api("/api/admin/quotes/" + id);
    const q = d.quote;
    let ck = []; try { ck = JSON.parse(q.checklist || "[]"); } catch (e) {}
    const actions = el("p", { class: "row", style: "margin-top:12px" });
    if (["sent", "viewed"].includes(q.status)) {
      const li = quoteItems.find(x => x.id === id) || { id, name: q.name, email: q.email, number: q.number, reminders: 0 };
      actions.append(li.reminders >= 3 ? el("span", { class: "pill" }, "3 of 3 reminders sent") : remindBtn(li, () => openQuote(id)));
    }
    if (["sent", "viewed", "accepted"].includes(q.status)) actions.append(window.P.holdButton("Hold to cancel quote", async () => {
      await api("/api/admin/quotes/" + id + "/withdraw", { method: "POST" }); openQuote(id); loadQuotes();
    }));
    actions.append(el("button", { class: "btn danger small", type: "button", onclick: async () => {
      const open = ["sent", "viewed", "accepted"].includes(q.status);
      if (!confirm("Delete quote " + q.number + " for good?" + (open ? "\n\nThe client's link will stop working." : "") + (q.invoice_number ? "\n\nThe agreement and invoice " + q.invoice_number + " stay with the client (delete or cancel those separately)." : "") + "\n\nIts number will not be used again.")) return;
      try { await api("/api/admin/quotes/" + id, { method: "DELETE" }); $("quoteView").replaceChildren(); loadQuotes(); }
      catch (e) { alert(e.message); }
    } }, "Delete quote"));
    $("quoteView").replaceChildren(el("div", { class: "card" },
      el("h2", {}, q.number + " · " + qLabel(q, d.invoice && d.invoice.status)),
      el("div", { class: "bank" },
        el("div", {}, el("span", {}, "Client"), el("span", {}, q.name + " <" + q.email + ">")),
        q.company ? el("div", {}, el("span", {}, "Company"), el("span", {}, q.company)) : null,
        el("div", {}, el("span", {}, "Service"), el("b", {}, q.service + (q.period ? " (" + q.period + ")" : ""))),
        el("div", {}, el("span", {}, "Type"), el("span", {}, q.kind === "invite" ? (q.no_kyc ? "Portal invite only (no fee)" : "Portal invite only (ID check, no fee)") : "Quote")),
        q.kind === "invite" ? null : el("div", {}, el("span", {}, "Fee"), el("b", {}, gbp(q.fee_pence))),
        q.kind === "invite" ? null : el("div", {}, el("span", {}, "Payment"), el("span", {}, q.prepaid ? "Already paid (no payment step for the client)" : "To pay in the portal after signing")),
        el("div", {}, el("span", {}, "ID check"), el("span", {}, q.no_kyc ? "Skipped for this quote (chosen by " + q.created_by + ")" : "Required for a new client")),
        q.with_letter ? el("div", {}, el("span", {}, "Engagement letter"), el("span", {}, q.letter_signed_at ? "Sent with the quote and signed by " + q.letter_name + " on " + new Date(q.letter_signed_at).toLocaleString("en-GB") : "Sent with the quote, not signed yet")) : null,
        el("div", {}, el("span", {}, "Valid until"), el("span", {}, date(q.valid_until))),
        el("div", {}, el("span", {}, "Created by"), el("span", {}, q.created_by)),
        d.invoice ? el("div", {}, el("span", {}, "Invoice"), el("span", {}, d.invoice.number + " · " + gbp(d.invoice.amount_pence) + " · " + (d.invoice.status === "paid" ? "Paid " + date(d.invoice.paid_at) + " (" + (d.invoice.paid_method || "") + ")" : d.invoice.status))) : null),
      q.scope ? el("div", {}, el("h3", { style: "margin-top:14px" }, "What is included"), el("p", { style: "white-space:pre-wrap" }, q.scope)) : null,
      ck.length ? el("div", {}, el("h3", {}, "Documents to upload after paying"), el("ul", {}, ck.map(x => el("li", {}, x)))) : null,
      el("h3", { style: "margin-top:14px" }, "History"),
      table([["When", e => new Date(e.at).toLocaleString("en-GB")], ["What", e => e.event.replace(/_/g, " ")], ["Detail", e => e.detail || ""]], d.events, "No events."),
      actions),
      ["sent", "viewed", "accepted", "invoiced"].includes(q.status) ? uploadLinksCard("quotes", id, q.name) : null);
    $("quoteView").scrollIntoView({ behavior: "smooth" });
  }

  // ----- orders -----
  function orderTable(items) {
    return table([
      ["Order", o => el("span", {}, el("b", {}, "#" + o.id + " " + o.service), el("div", { class: "muted" }, o.details), el("small", { class: "muted" }, date(o.created_at)))],
      ["Client", o => el("span", {}, el("button", { class: "btn line small", type: "button", onclick: () => { document.querySelector('[data-tab="tClients"]').click(); openClient(o.client_id); } }, o.client_name), el("div", { class: "muted" }, o.client_email))],
      ["Status / note", o => {
        const f = el("form", { novalidate: true }, statusSelect("status", meta.orderStatuses, o.status),
          el("input", { name: "firm_note", maxlength: 1000, value: o.firm_note || "", placeholder: "Note for the client (e.g. fee £150)", style: "margin-top:6px" }),
          el("label", { class: "row", style: "font-weight:600;margin:6px 0" }, el("input", { type: "checkbox", name: "notify", checked: true, style: "width:auto" }), " Email client if status changes"),
          el("button", { class: "btn small", type: "submit" }, "Save"), el("div", { class: "m" }));
        f.addEventListener("submit", async ev => {
          ev.preventDefault(); const fd = new FormData(f);
          try { await api("/api/admin/orders/" + o.id, { method: "PUT", body: { status: fd.get("status"), firm_note: fd.get("firm_note"), notify: fd.get("notify") === "on" } }); msg(f.querySelector(".m"), "Saved.", true); loadOrders(); }
          catch (e) { msg(f.querySelector(".m"), e.message); }
        });
        return f;
      }],
    ], items, "No orders.");
  }
  // all orders with amounts; tabs All / Awaiting payment / In progress / Monthly / Closed
  let orderTab = "all", orderData = null;
  $("orderSearch").addEventListener("input", () => orderData && showOrders());
  const orderDf = window.P.dateFilter($("orderDate"), () => orderData && showOrders());
  function showOrders() {
    const r = orderData, q = $("orderSearch").value.trim().toLowerCase();
    const tabs = [["all", "All"], ["Awaiting payment", "Awaiting payment"], ["In progress", "In progress"], ["Monthly", "Monthly"], ["Closed", "Closed"]];
    $("orderTabs").replaceChildren(...tabs.map(([k, l]) => el("button", { type: "button", class: "btn small" + (k === orderTab ? "" : " line"), style: "margin-right:6px", onclick: () => { orderTab = k; showOrders(); } }, l + " (" + r.totals[k].n + ")")));
    const t = r.totals[orderTab];
    $("orderTotals").textContent = t.n + " order" + (t.n === 1 ? "" : "s") + " · total " + gbp(t.total) + " · paid " + gbp(t.paid) + " · still to collect " + gbp(t.total - t.paid);
    const items = r.items.filter(o => (orderTab === "all" || o.state === orderTab) && orderDf.ok(o.placed) && (!q || [o.ref, o.client, o.company, o.email, o.service, o.period, o.source].join(" ").toLowerCase().includes(q)));
    $("ordersBox").replaceChildren(table([
      ["Order", o => el("span", {}, el("b", {}, o.ref), el("br"), el("small", { class: "muted" }, window.P.when(o.placed)), el("br"), el("small", { class: "muted" }, o.source))],
      ["Client", o => el("span", {}, o.client_id ? el("button", { class: "btn line small", type: "button", onclick: () => { document.querySelector('[data-tab="tClients"]').click(); openClient(o.client_id); } }, o.client || "Client") : el("b", {}, o.client || "–"), o.company ? el("div", { class: "muted" }, o.company) : null)],
      ["Service", o => el("span", {}, o.service, o.period ? el("div", { class: "muted" }, o.period) : null)],
      ["Amount", o => el("span", {}, el("b", {}, o.amount == null ? "–" : gbp(o.amount)), el("div", {}, o.paid ? pill("Paid") : el("small", { class: "muted" }, o.pay)), o.paid_at ? el("small", { class: "muted" }, date(o.paid_at)) : null)],
      ["Work", o => {
        if (o.src !== "order") return el("small", {}, o.work || "–");
        const f = el("form", { novalidate: true }, statusSelect("status", r.orderStatuses, o.order_status),
          el("input", { name: "firm_note", maxlength: 1000, value: o.firm_note || "", placeholder: "Note for the client", style: "margin-top:6px" }),
          el("button", { class: "btn small", type: "submit", style: "margin-top:6px" }, "Save"), el("div", { class: "m" }));
        f.addEventListener("submit", async ev => { ev.preventDefault(); const fd = new FormData(f); try { await api("/api/admin/orders/" + o.id, { method: "PUT", body: { status: fd.get("status"), firm_note: fd.get("firm_note"), notify: true } }); loadOrders(); } catch (e) { msg(f.querySelector(".m"), e.message); } });
        return f;
      }],
      ["Order is", o => {
        // "Awaiting payment" is set by the system (quote accepted, invoice unpaid) and moves to In progress once paid
        const sel = el("select", { style: "width:auto" }, (r.states.includes(o.state) ? r.states : [o.state, ...r.states]).map(x => el("option", { value: x, selected: x === o.state ? "" : null }, x)));
        sel.addEventListener("change", async () => { sel.disabled = true; try { await api("/api/admin/orders/state", { method: "PUT", body: { src: o.src, id: o.id, state: sel.value } }); await loadOrders(); } catch (e) { alert(e.message); sel.disabled = false; } });
        return sel;
      }],
    ], items, orderTab === "all" ? "No orders yet." : "No " + orderTab.toLowerCase() + " orders."));
  }
  async function loadOrders() {
    orderData = await api("/api/admin/orders/all");
    showOrders();
    const n = orderData.items.filter(o => o.src === "order" && o.order_status === "New").length;
    $("newCount").textContent = n ? "(" + n + " new)" : "";
  }
  // ----- activity log: grouped by day, plain-English actions, who each person is
  const AUDIT_KINDS = { "": "Everything", view: "Pages and clients viewed", login: "Logins and security", quote: "Quotes, letters and invoices", doc: "Documents", client: "Clients and work", enquiry: "Enquiries and calls", partner: "Partners", associate: "Outsourcing", chat: "Messages" };
  const kindOf = a => /^(portal_opened|tab_viewed|client_opened|chat_viewed)$/.test(a) ? "view" : /login|logout|password|2fa|totp|session|code|kyc|id_check/.test(a) ? (/kyc|id_check/.test(a) ? "client" : "login")
    : /^associate/.test(a) ? "associate" : /partner/.test(a) ? "partner" : /enquir|call|nag/.test(a) ? "enquiry" : /chat|message/.test(a) ? "chat"
    : /quote|invoice|agreement|letter|pay|refund|stripe/.test(a) ? "quote" : /upload|download|doc|file|certificate|approv/.test(a) ? "doc" : "client";
  const NICE = { portal_opened: "Opened the portal", tab_viewed: "Looked at a tab", client_opened: "Opened a client", chat_viewed: "Read a client's chat", login_ok: "Logged in", login_failed: "Login failed", logout: "Logged out", firm_upload: "Sent a document to a client", client_upload: "Client uploaded a document",
    quote_created: "Quote created", quote_accepted: "Quote accepted", quote_deleted: "Quote deleted", enquiry_updated: "Enquiry updated", agreement_signed: "Agreement signed",
    agreement_sent: "Agreement and invoice sent", kyc_approved_and_agreement_sent: "ID approved, agreement and invoice sent", invoice_paid: "Invoice paid", chat_message: "Client message", chat_reply: "Reply to client" };
  const nice = a => NICE[a] || (a.charAt(0).toUpperCase() + a.slice(1)).replace(/_/g, " ");
  const shortIp = ip => !ip ? "" : ip.includes(":") ? ip.split(":").slice(0, 3).join(":") + ":…" : ip;
  let auditRows = [], auditWho = {}, auditTimer = null;
  ["auditKind"].forEach(() => Object.entries(AUDIT_KINDS).forEach(([k, v]) => $("auditKind").append(el("option", { value: k }, v))));
  $("auditKind").addEventListener("change", () => drawAudit());
  $("auditStaff").addEventListener("change", () => loadAudit());
  const auditDf = window.P.dateFilter($("auditDate"), () => loadAudit());
  $("auditSearch").addEventListener("input", () => { clearTimeout(auditTimer); auditTimer = setTimeout(() => loadAudit(), 350); });
  $("auditMore").addEventListener("click", () => loadAudit(true));
  async function loadAudit(more) {
    const last = more && auditRows.length ? auditRows[auditRows.length - 1].id : 0;
    const r = await api("/api/admin/audit?q=" + encodeURIComponent($("auditSearch").value.trim()) + "&staff=" + $("auditStaff").value + auditDf.range().map((x, i) => x == null ? "" : (i ? "&to=" : "&from=") + new Date(x).toISOString()).join("") + (last ? "&before=" + last : ""));
    auditRows = more ? auditRows.concat(r.items) : r.items; Object.assign(auditWho, r.who || {});
    $("auditMore").classList.toggle("hide", !r.more);
    drawAudit();
  }
  function drawAudit() {
    const k = $("auditKind").value, rows = auditRows.filter(a => !k || kindOf(a.action) === k);
    const today = new Date().toDateString(), yest = new Date(Date.now() - 864e5).toDateString();
    const out = []; let day = "";
    for (const a of rows) {
      const d = new Date(a.at), ds = d.toDateString();
      if (ds !== day) { day = ds; out.push(el("div", { class: "aud-day" }, ds === today ? "Today" : ds === yest ? "Yesterday" : d.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" }))); }
      const who = auditWho[String(a.actor || "").toLowerCase()] || (String(a.actor || "").includes("@") ? "" : "System");
      out.push(el("div", { class: "aud-row aud-" + kindOf(a.action) },
        el("div", { class: "aud-time" }, d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })),
        el("div", { class: "aud-main" }, el("b", {}, nice(a.action)), a.detail ? el("div", { class: "aud-detail" }, a.detail) : null),
        el("div", { class: "aud-who" }, el("div", {}, a.actor || ""), who ? el("small", {}, who) : null, a.ip ? el("small", { title: a.ip }, "IP " + shortIp(a.ip)) : null)));
    }
    $("auditBox").replaceChildren(...(out.length ? out : [el("p", { class: "muted" }, "Nothing found.")]));
  }


  start();
})();
