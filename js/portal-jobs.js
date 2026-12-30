// Admin: Jobs tab – every paid client order as one card: what was paid for, what to deliver,
// documents in / missing, draft, progress steps, deadline and the next thing to do.
// Work marked Completed while items of the order are not ticked: ask once, so that a finished job does not stay in the open list,
// and an item that is really still to do is not lost.
window.P.closeJob = async r => {
  const l = r && r.left; if (!l) return r;
  if (confirm("The work is marked Completed, but " + (l.items.length === 1 ? "1 item of this order is" : l.items.length + " items of this order are") + " not ticked:\n\n" + l.items.slice(0, 8).map(x => "• " + x).join("\n") + (l.items.length > 8 ? "\n…" : "") + "\n\nIs everything finished?\n\nOK: tick them all and close the job.\nCancel: the job stays open until they are done.")) await window.P.api("/api/admin/jobs/" + l.job + "/complete", { method: "POST", body: {} });
  return r;
};
(function () {
  const { api, el, date, pill, when } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("jobsBox")) return;
  const STATUSES = ["Not started", "Waiting for client", "Under review", "In progress", "Submitted", "Completed"];
  const STEPS = ["Paid", "Documents", "Working", "Draft sent", "Approved", "Submitted", "Done"];
  const openIds = new Set(), openSteps = new Set();
  let data = { items: [], stages: [], counts: {} }, tab = "active", sort = "recent", person = "", loaded = false, span = "month";
  const seen = id => { const j = data.items.find(x => x.id === id); if (!j || !j.new_docs) return; api("/api/admin/clients/" + j.client_id + "/docs-seen", { method: "POST", body: {} }).then(() => data.items.forEach(x => { if (x.client_id === j.client_id) x.new_docs = 0; })).catch(() => {}); };
  const money = p => "£" + Math.round(p / 100).toLocaleString("en-GB");
  const goTab = id => { const b = document.querySelector('[data-tab="' + id + '"]'); if (b) b.click(); };
  function pipe() {
    const p = data.pipeline; if (!p) return;
    const m = span === "month";
    const box = (n, label, sub, go, cls) => el("button", { type: "button", class: "pl-box " + (cls || ""), onclick: go }, el("b", {}, String(n)), el("span", {}, label), sub ? el("small", {}, sub) : "");
    const arrow = () => el("span", { class: "pl-arrow", "aria-hidden": "true" }, "→");
    const conv = (a, b) => a ? Math.round(100 * b / a) + "%" : "–";
    const quotes = m ? p.quotes.month : p.quotes.all, acc = m ? p.quotes.month_accepted : p.quotes.accepted, paid = m ? p.paid.month : p.paid.all;
    $("jobsPipe").replaceChildren(
      el("div", { class: "row", style: "justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:10px" },
        el("h3", { style: "margin:0" }, m ? "This month (" + new Date(p.month + "-01").toLocaleDateString("en-GB", { month: "long", year: "numeric" }) + ")" : "All time"),
        el("div", {}, ["month", "all"].map(k => el("button", { type: "button", class: "btn small" + (k === span ? "" : " line"), style: "margin-left:6px", onclick: () => { span = k; pipe(); } }, k === "month" ? "This month" : "All time")))),
      el("div", { class: "pl-row" },
        box(m ? p.enquiries.month : p.enquiries.all, "Enquiries", p.enquiries.new ? p.enquiries.new + " new to answer" : "all answered", () => goTab("tEnquiries"), p.enquiries.new ? "warn" : ""), arrow(),
        box(m ? p.enquiries.month_calls : p.enquiries.calls, "Calls booked", "", () => goTab("tEnquiries")), arrow(),
        box(quotes, "Quotes sent", p.quotes.waiting ? p.quotes.waiting + " waiting for reply" + (p.quotes.viewed ? " (" + p.quotes.viewed + " opened)" : "") : "none waiting", () => goTab("tQuotes"), p.quotes.waiting ? "warn" : ""), arrow(),
        box(acc, "Accepted", conv(quotes, acc) + " of quotes" + (p.quotes.lost && !m ? " · " + p.quotes.lost + " lost" : ""), () => goTab("tQuotes")), arrow(),
        box(paid, "Paid orders", money(m ? p.paid.money_month : p.paid.money_all) + " received", () => { tab = "active"; show(); }, "good"), arrow(),
        box(p.open.all, "In progress", (p.open.late ? p.open.late + " overdue" : "none overdue") + (p.open.soon ? " · " + p.open.soon + " due in 14 days" : "") + (p.open.monthly ? " · " + p.open.monthly + " monthly" : ""), () => { tab = "active"; show(); }, p.open.late ? "bad" : ""), arrow(),
        box(m ? p.done.month : p.done.all, "Done", "", () => { tab = "Done"; show(); }, "good")));
  }

  // yearly work we finished whose next year is coming: staff send the quote themselves, nothing goes out by itself
  function nextYear() {
    const r = data.renewals || { items: [], due: 0 }, box = $("jobsNext");
    $("renewCount").textContent = r.due ? "(" + r.due + ")" : "";
    const now = r.items.filter(x => x.due_now), later = r.items.filter(x => !x.due_now);
    box.replaceChildren(
      el("h2", { style: "margin:0" }, "Renewals"),
      el("p", { class: "muted" }, "Not jobs: these are past clients whose next yearly return or accounts is coming up. Send a quote; once the client pays, it becomes a job. Nothing is emailed until you send the quote."),
      el("h3", {}, "Send a quote now (" + now.length + ")"), ...(now.length ? now.map(row) : [el("p", { class: "muted" }, "Nobody right now.")]),
      el("h3", { style: "margin-top:22px" }, "Coming later (" + later.length + ")"), ...(later.length ? later.map(row) : [el("p", { class: "muted" }, "Nothing yet.")]));
  }
  function row(x) {
    return el("div", { class: "nx-row" + (x.due_now ? " now" : "") },
        el("div", { class: "nx-main" }, el("b", {}, x.client_no ? el("span", { class: "cno" }, "#" + x.client_no) : null, x.client + (x.company ? " · " + x.company : "")),
          el("div", {}, (x.kind === "sa" ? "Self Assessment " + x.period : "Company accounts, " + x.period.replace(/^Year ended/, x.due_now ? "year ended" : "year ending")) + (x.guess ? " (check the year)" : "")),
          el("small", { class: "muted" }, "Last time: " + x.last_service + (x.last_period ? " " + x.last_period : "") + ", " + x.last_fee)),
        // the countdown starts only when the year has ended; before that a day count to a far-off deadline only confuses
        el("div", { class: "nx-due" }, x.due_now ? window.P.dueRing(x.days_left, { size: 58 }) : null,
          x.due_now ? el("div", {}, el("small", { class: "muted" }, "Due date"), el("b", {}, date(x.deadline)),
            el("small", {}, x.days_left < 0 ? Math.abs(x.days_left) + " days overdue" : x.days_left === 0 ? "Due today" : x.days_left + " days left"))
            : el("div", {}, el("small", { class: "muted" }, "Year still running"), el("b", {}, "Ends " + date(x.year_ends)), el("small", {}, "Then due by " + date(x.deadline)))),
        el("div", { class: "nx-act" },
          el("button", { class: "btn small" + (x.due_now ? " gold" : " line"), type: "button", onclick: () => window.ngPrefillQuote && window.ngPrefillQuote({ name: x.client, email: x.email, company: x.company, phone: x.phone, service: x.service, period: x.period, due_date: x.deadline, due_label: x.kind === "sa" ? "Self Assessment filing deadline" : "Companies House filing deadline" }) }, "Prepare quote"),
          el("button", { class: "btn small line", type: "button", onclick: () => window.ngOpenClient && window.ngOpenClient(x.client_id) }, "Open client"),
          el("button", { class: "btn small line", type: "button", onclick: async ev => {
            if (!confirm("Remove " + x.client + " (" + x.period + ") from Renewals?")) return;
            const b = ev.currentTarget; b.disabled = true;
            try { await api("/api/admin/renewals/skip", { method: "POST", body: { client_id: x.client_id, kind: x.kind, period: x.period } }); await load(); } catch (e) { alert(e.message); b.disabled = false; }
          } }, "Not needed")));
  }

  async function load() {
    $("jobsBox").replaceChildren(el("p", { class: "muted" }, "Loading…"));
    try { data = await api("/api/admin/jobs"); loaded = true; pipe(); nextYear(); show(); }
    catch (e) { $("jobsBox").replaceChildren(el("p", { class: "msg err" }, e.message)); }
    const n = data.items.filter(isActive).length, b = $("jobsCount");
    if (b) b.textContent = n ? "(" + n + ")" : "";
  }
  const dueTxt = j => j.days_left == null ? null : j.days_left < 0 ? Math.abs(j.days_left) + " days overdue" : j.days_left === 0 ? "due today" : j.days_left + " days left";
  const dueCls = j => j.days_left == null ? "" : j.days_left < 0 ? "jb-late" : j.days_left <= 14 ? "jb-soon" : "jb-ok";

  const isActive = j => j.stage !== "Done" && !j.monthly; // monthly clients have their own tab
  let doneFrom = ""; // set when Home opens "completed in the last 7 days"
  const lastAt = j => j.last_activity ? j.last_activity.at : j.paid_at;
  const df = window.P.dateFilter($("jobsDate"), () => show());
  function show() {
    const inStage = (j, s) => j.stage === s && (!j.monthly || s === "Done"); // finished work of a monthly client is still finished work
    const miss = j => (j.deadline_missing || []).length > 0;
    const tabs = [["active", "All open", data.items.filter(isActive).length], ["monthly", "Monthly clients", data.items.filter(j => j.monthly).length]].concat(data.items.some(miss) || tab === "nodate" ? [["nodate", "⚠ Missing deadline", data.items.filter(miss).length]] : []).concat(data.stages.map(s => [s, s, data.items.filter(j => inStage(j, s)).length]));
    $("jobsTabs").replaceChildren(...tabs.map(([k, l, n]) => el("button", { type: "button", class: "btn small" + (k === tab ? "" : " line"), style: "margin:0 6px 6px 0", onclick: () => { tab = k; doneFrom = ""; show(); } }, l + " (" + n + ")")));
    const q = $("jobsSearch").value.trim().toLowerCase();
    // whose work: everyone, one person, or jobs nobody has taken yet
    const openJobs = data.items.filter(tab === "monthly" ? j => j.monthly : isActive);
    $("jobsPeople").replaceChildren(...[["", "Everyone"], ...(data.people || []).map(p => [p, p]), ["-", "Not given to anyone"]].map(([k, l]) => el("button", { type: "button", class: "hl-tab" + (person === k ? " on" : ""), "aria-pressed": person === k ? "true" : "false", onclick: () => { person = k; show(); } },
      l + " " + openJobs.filter(j => !k || (k === "-" ? !j.assignee : j.assignee === k)).length)));
    let rows = data.items.filter(j => (!person || (person === "-" ? !j.assignee : j.assignee === person)) && (tab === "active" ? isActive(j) : tab === "monthly" ? j.monthly : tab === "nodate" ? miss(j) : inStage(j, tab)) && (!doneFrom || String(j.done_at || "") >= doneFrom) && df.ok(lastAt(j)) &&
      (!q || ["#" + j.client_no, j.client, j.company, j.email, j.service, j.invoice, j.period].join(" ").toLowerCase().includes(q)));
    const key = { recent: j => -Date.parse(lastAt(j)) || 0, name: j => String(j.client || "").toLowerCase(), promise: j => j.promise_date || "9999", due: j => j.due_date || "9999", new: j => -Date.parse(j.paid_at), old: j => Date.parse(j.paid_at) }[sort];
    rows = rows.slice().sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
    const total = rows.reduce((t, j) => t + j.amount_pence, 0);
    $("jobsSum").textContent = rows.length + " job" + (rows.length === 1 ? "" : "s") + " · £" + (total / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 }) + " paid" + (doneFrom ? " · completed in the last 7 days" : "");
    $("jobsBox").replaceChildren(...(rows.length ? rows.map(card) : [el("p", { class: "muted" }, tab === "active" ? "No open jobs. Every paid order is finished." : tab === "monthly" ? "No monthly clients yet. Open a job and press \"Move to monthly clients\"." : "Nothing here.")]));
  }

  // Statutory (HMRC, Companies House) and internal dates are kept apart. A suggested date counts only after someone confirms it.
  function deadlines(j, run) {
    if (["Done"].includes(j.stage)) return "";
    const put = (body, btn) => run(() => api("/api/admin/jobs/" + j.id + "/deadline", { method: "PUT", body }), btn);
    const sIn = el("input", { type: "date", value: j.statutory_date || "", style: "width:auto", "aria-label": "Statutory deadline" }), iIn = el("input", { type: "date", value: j.internal_date || "", style: "width:auto", "aria-label": "Internal deadline" });
    const save = (type, inp) => el("button", { class: "btn small", type: "button", onclick: ev => put({ type, date: inp.value }, ev.currentTarget) }, "Save");
    const fromWork = j.statutory_date && !j.statutory_at;
    return el("div", { class: "jb-dl" + ((j.deadline_missing || []).length ? " miss" : "") },
      el("div", { class: "jb-dl-row" }, el("b", {}, "Statutory deadline"),
        j.no_statutory ? el("span", {}, "None applies") : j.suggested_date ? el("span", {}, "Not confirmed. Suggested: ", el("b", { style: "min-width:0" }, date(j.suggested_date)), " (usual Self Assessment date) ",
          el("button", { class: "btn small gold", type: "button", onclick: ev => put({ type: "statutory", date: j.suggested_date, confirmed: true }, ev.currentTarget) }, "I checked it: confirm")) : "",
        sIn, save("statutory", sIn),
        j.no_statutory || j.statutory_date ? "" : el("button", { class: "linkbtn", type: "button", onclick: ev => { if (confirm("No HMRC or Companies House deadline applies to this job?")) put({ type: "statutory", none: true }, ev.currentTarget); } }, "None applies"),
        el("span", { class: "muted" }, fromWork ? "From the work line" : j.statutory_at ? (j.statutory_by || "").split("@")[0] + " set it " + date(j.statutory_at) : "")),
      el("div", { class: "jb-dl-row" }, el("b", {}, "Internal deadline"), iIn, save("internal", iIn), el("span", { class: "muted" }, "Our own target. The client does not see it.")));
  }

  // the money side of a job; kept between redraws so that a half-typed cost is not lost
  const costBoxes = new Map();
  function costBox(j) {
    if (costBoxes.has(j.id)) { const b = costBoxes.get(j.id); b.setCosts(j.costs || 0); return b; }
    const sum = el("summary", {}), name = c => { sum.textContent = "Costs of this job: " + window.P.gbp(c) + " · left from " + j.amount + ": " + window.P.gbp(j.amount_pence - c); }; name(j.costs || 0);
    const box = el("details", { class: "jb-steps-box", ontoggle: async ev => { if (ev.target.open && box.childNodes.length === 1) box.append(await window.P.jobCosts(j.id, load)); } }, sum); box.setCosts = name;
    costBoxes.set(j.id, box); return box;
  }
  function card(j) {
    const step = j.stage === "Done" ? STEPS.length - 1 : j.step + 1; // Paid is always done
    const bar = el("ol", { class: "jb-steps" }, STEPS.map((s, i) => el("li", { class: i < step ? "done" : i === step ? "now" : "" }, el("span", {}, i < step ? "✓" : String(i + 1)), s)));
    // the job's checklist, like a partner case: tick as items arrive, add items, fill the standard list
    const run = async (fn, btn) => { if (btn) btn.disabled = true; try { await fn(); await load(); } catch (e) { alert(e.message); if (btn) btn.disabled = false; } };
    const items = j.docs_items || [];
    const nGot = items.filter(c => c.done_at).length;
    const addIn = el("input", { type: "text", maxlength: 150, placeholder: "Type an item, e.g. Bank statements Apr–Mar", "aria-label": "New checklist item" });
    const addBtn = el("button", { class: "btn small", type: "button" }, "+ Add item");
    const doAdd = () => { if (!addIn.value.trim()) { addIn.focus(); return; } run(() => api("/api/admin/jobs/" + j.id + "/checklist", { method: "POST", body: { label: addIn.value } }), addBtn); };
    addBtn.addEventListener("click", doAdd);
    addIn.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); doAdd(); } });
    const docs = el("div", { class: "jb-ck" },
      items.length ? el("div", { class: "jb-ck-top" }, el("b", {}, nGot + " of " + items.length + " received"),
        el("span", { class: "jb-ck-bar" }, el("i", { style: "width:" + Math.round(100 * nGot / items.length) + "%" }))) : "",
      items.length ? el("ul", { class: "cx-list" }, items.map(c => el("li", { class: c.done_at ? "done" : "" },
        el("label", { class: "cx-item" }, el("input", { type: "checkbox", checked: !!c.done_at, onchange: ev => run(() => api("/api/admin/checklist/" + c.id, { method: "PUT", body: { done: !c.done_at } }), ev.target) }), el("span", {}, c.label)),
        el("span", { class: "muted cx-when" }, c.done_at ? (c.answer ? "Answered " : "Received ") + date(c.done_at) : "Missing"),
        el("button", { class: "cx-del", type: "button", title: "Remove item", "aria-label": "Remove " + c.label, onclick: ev => { if (confirm("Remove \u201c" + c.label + "\u201d?")) run(() => api("/api/admin/checklist/" + c.id, { method: "DELETE" }), ev.currentTarget); } }, "✕"),
        c.answer ? el("span", { class: "cx-answer" }, c.answer) : c.document_id ? el("a", { class: "cx-answer", href: "/api/admin/documents/" + c.document_id + "/download" }, "Open file") : null)))
        : el("p", { class: "muted" }, (j.client_uploads ? j.client_uploads + " file(s) uploaded by the client. " : "") + "No list for this job yet: press \u201cFill standard list\u201d or add items."),
      el("div", { class: "row jb-ck-add" }, addIn, addBtn),
      el("button", { class: "btn small line", type: "button", onclick: ev => run(() => api("/api/admin/jobs/" + j.id + "/checklist/standard", { method: "POST", body: {} }), ev.currentTarget) }, "Fill standard list"));
    // the order's line items as separate tasks: tick each one when it is finished
    const tks = j.tasks || [], tDone = tks.filter(t => t.done_at).length;
    const tIn = el("input", { type: "text", maxlength: 150, placeholder: "Add a task, e.g. EORI registration", "aria-label": "New task" });
    const tBtn = el("button", { class: "btn small", type: "button" }, "+ Add task");
    const tAdd = () => { if (!tIn.value.trim()) { tIn.focus(); return; } run(() => api("/api/admin/jobs/" + j.id + "/tasks", { method: "POST", body: { label: tIn.value } }), tBtn); };
    tBtn.addEventListener("click", tAdd);
    tIn.addEventListener("keydown", ev => { if (ev.key === "Enter") { ev.preventDefault(); tAdd(); } });
    const tasksBox = el("div", { class: "jb-ck" },
      tks.length ? el("div", { class: "jb-ck-top" }, el("b", {}, tDone + " of " + tks.length + " done"),
        el("span", { class: "jb-ck-bar" }, el("i", { style: "width:" + Math.round(100 * tDone / tks.length) + "%" }))) : "",
      tks.length ? el("ul", { class: "cx-list" }, tks.map(t => el("li", { class: t.done_at ? "done" : "" },
        el("label", { class: "cx-item" }, el("input", { type: "checkbox", checked: !!t.done_at, onchange: ev => run(() => api("/api/admin/jobs/tasks/" + t.id, { method: "PUT", body: { done: !t.done_at } }), ev.target) }), el("span", {}, t.label)),
        el("span", { class: "muted cx-when" }, t.done_at ? "Done " + date(t.done_at) : "To do"),
        el("button", { class: "cx-del", type: "button", title: "Remove task", "aria-label": "Remove " + t.label, onclick: ev => { if (confirm("Remove the task \u201c" + t.label + "\u201d?")) run(() => api("/api/admin/jobs/tasks/" + t.id, { method: "DELETE" }), ev.currentTarget); } }, "✕"))))
        : el("p", { class: "muted" }, "No separate tasks for this job. Add one if the order has more than one piece of work."),
      el("div", { class: "row jb-ck-add" }, tIn, tBtn));
    // the usual steps of this service; ones the portal knows about tick themselves
    const stepsBox = el("ul", { class: "cx-list" }, (j.steps || []).map(t => el("li", { class: t.done ? "done" : "" },
      el("label", { class: "cx-item" }, el("input", { type: "checkbox", checked: !!t.done, disabled: t.auto, onchange: ev => run(() => api("/api/admin/jobs/" + j.id + "/step", { method: "PUT", body: { k: t.k, done: !t.done } }), ev.target) }), el("span", {}, t.label)),
      el("span", { class: "muted cx-when" }, t.auto ? "Ticks by itself" : t.done ? (t.by ? t.by.split("@")[0] + ", " : "") + date(t.at) : "To do"))));
    const who = el("select", { "aria-label": "Who does this job", style: "width:auto", onchange: ev => run(() => api("/api/admin/jobs/" + j.id + "/assign", { method: "PUT", body: { name: ev.target.value } }), ev.target) },
      [["", "Not given to anyone"], ...(data.people || []).map(p => [p, p])].map(([v, l]) => el("option", { value: v, selected: v === (j.assignee || "") }, l)));
    const work = j.work.length ? j.work.map(w => el("div", { class: "jb-work" },
      el("span", {}, el("b", {}, w.service), w.period ? " · " + w.period : "", w.due_date ? el("span", { class: "muted" }, " · due " + date(w.due_date)) : ""),
      el("select", { "aria-label": "Status of " + w.service, onchange: async ev => {
        const sel = ev.target; sel.disabled = true;
        try { await window.P.closeJob(await api("/api/admin/services/" + w.id + "/status", { method: "PUT", body: { status: sel.value } })); await load(); }
        catch (e) { alert(e.message); sel.disabled = false; }
      } }, STATUSES.map(s => el("option", { value: s, selected: s === w.status }, s))))) : [el("p", { class: "muted" }, "No work line yet.")];
    const phone = (j.phone || "").replace(/[^\d+]/g, "").replace(/^0/, "+44");
    const waText = "Hi " + String(j.client).split(" ")[0] + ", this is NextGen Chartered Accountant. To carry on with your " + j.service + (j.period ? " (" + j.period + ")" : "") + ", we still need:\n" + j.docs_missing.map(d => "• " + d).join("\n") + "\n\nPlease upload them in your client portal (Documents tab): https://nextgenca.co.uk/portal\nThank you!";
    const remind = j.docs_missing.length ? el("div", { class: "jb-remind" },
      el("button", { class: "btn small gold", type: "button", onclick: async ev => {
        if (!confirm("Email " + j.email + " a reminder for the " + j.docs_missing.length + " missing document(s)?\n\n• " + j.docs_missing.join("\n• "))) return;
        const b = ev.currentTarget; b.disabled = true;
        try { await api("/api/admin/jobs/" + j.id + "/remind-docs", { method: "POST", body: {} }); await load(); } catch (e) { alert(e.message); b.disabled = false; }
      } }, "✉ Send reminder (" + j.docs_missing.length + " missing)"),
      phone ? el("a", { class: "btn small line", href: "https://wa.me/" + phone.replace(/\D/g, "") + "?text=" + encodeURIComponent(waText), target: "_blank", rel: "noopener" }, "WhatsApp reminder") : "",
      j.docs_reminded_n ? el("small", { class: "muted", style: "width:100%" }, "Reminded " + j.docs_reminded_n + " time" + (j.docs_reminded_n === 1 ? "" : "s") + ", last " + date(j.docs_reminded_at)) : "") : "";
    const fmt = at => at ? new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
    const timeline = el("ul", { class: "jb-tl" }, (j.timeline || []).map(t => el("li", { class: t.at ? "" : "todo" }, el("span", {}, t.at ? fmt(t.at) : "—"), t.what)));
    const pIn = el("input", { type: "date", value: j.promise_date || "", style: "width:auto", "aria-label": "Promised delivery date" });
    const pSave = el("button", { class: "btn small line", type: "button", onclick: async () => {
      try { await api("/api/admin/jobs/" + j.id + "/promise", { method: "PUT", body: { date: pIn.value } }); await load(); } catch (e) { alert(e.message); }
    } }, "Save");
    const pLeft = j.stage === "Done" ? (j.took_days != null ? "finished in " + j.took_days + " days" : "") : j.promise_left == null ? "" : j.promise_left < 0 ? Math.abs(j.promise_left) + " days late" : j.promise_left === 0 ? "due today" : j.promise_left + " days left";
    const promise = el("div", { class: "jb-promise" + (j.stage !== "Done" && j.promise_left != null && j.promise_left < 0 ? " late" : "") },
      el("b", {}, "Promised to client: "), j.promise_date ? fmt(j.promise_date) + (pLeft ? " (" + pLeft + ")" : "") : (j.promise_how || "no date set yet"),
      j.promise_date && j.promise_how ? el("span", { class: "muted" }, " · " + j.promise_how) : "",
      el("span", { class: "row", style: "gap:6px;margin-left:auto" }, pIn, pSave));
    // compact line (always shown); the full details open on click
    const isOpen = openIds.has(j.id);
    const mini = el("span", { class: "jb-mini", "aria-hidden": "true" }, STEPS.map((x, i) => el("i", { class: i < step ? "done" : i === step ? "now" : "" })));
    const nextShort = j.next.length > 110 ? j.next.slice(0, 107) + "…" : j.next;
    const summary = el("button", { type: "button", class: "jb-sum", "aria-expanded": isOpen ? "true" : "false", onclick: () => { if (openIds.has(j.id)) openIds.delete(j.id); else { openIds.add(j.id); seen(j.id); } show(); } },
      el("span", { class: "jb-sum-main" },
        el("b", {}, j.client_no ? el("span", { class: "cno", title: "Client number " + j.client_no + " (the order clients first came to us)" }, "#" + j.client_no) : null, j.client + (j.company ? " · " + j.company : "")),
        el("span", { class: "muted" }, j.service + (j.period ? " · " + j.period : "") + " · " + j.amount + " · paid " + date(j.paid_at) + ((j.tasks || []).length ? " · tasks " + (j.tasks.length - j.tasks_open) + "/" + j.tasks.length + " done" : ""))),
      el("span", { class: "jb-sum-prog" }, mini, el("small", {}, j.stage)),
      el("span", { class: "jb-sum-tags" }, j.unread ? el("span", { class: "jb-due jb-new" }, j.unread + " new message" + (j.unread > 1 ? "s" : "")) : "", j.new_docs ? el("span", { class: "jb-due jb-new" }, j.new_docs + " new document" + (j.new_docs > 1 ? "s" : "")) : "",
        j.monthly ? el("span", { class: "jb-due jb-ok" }, "Monthly client") : "", el("span", { class: "jb-due jb-person" }, j.assignee || "Not given to anyone"), data.finance && j.costs ? el("span", { class: "jb-due" }, "Costs " + window.P.gbp(j.costs) + " · left " + window.P.gbp(j.amount_pence - j.costs)) : "",
        j.promise_date && j.stage !== "Done" ? el("span", { class: "jb-due " + (j.promise_left < 0 ? "jb-late" : j.promise_left <= 3 ? "jb-soon" : "jb-ok"), title: "Promised to client" }, j.promise_left < 0 ? "Promise late" : "Promised " + date(j.promise_date)) : "",
        (j.deadline_missing || []).length ? el("span", { class: "jb-due jb-miss", title: "Missing: " + j.deadline_missing.join(" and ") + " deadline" }, "No " + j.deadline_missing.join(" / ") + " date") : "",
        j.internal_date && !["Done", "Submitted"].includes(j.stage) ? el("span", { class: "jb-due " + (j.internal_left < 0 ? "jb-late" : j.internal_left <= 3 ? "jb-soon" : "jb-ok"), title: "Our internal date" }, j.internal_left < 0 ? "Internal date passed" : "Internal " + date(j.internal_date)) : "",
        dueTxt(j) && j.stage !== "Done" ? el("span", { class: "jb-due " + dueCls(j), title: "Statutory deadline" }, dueTxt(j)) : ""),
      el("span", { class: "jb-chev" }, isOpen ? "▴" : "▾"),
      j.last_activity ? el("span", { class: "jb-sum-last" }, el("b", {}, when(j.last_activity.at)), " · " + (j.last_activity.by ? j.last_activity.by + ": " : j.last_activity.side === "client" ? "Client: " : "") + j.last_activity.text) : "",
      el("span", { class: "jb-sum-next" }, el("b", {}, "Next: "), nextShort, j.docs_reminded_n && j.stage === "Waiting for documents" ? el("span", { class: "muted" }, " · reminded " + date(j.docs_reminded_at)) : ""));
    if (!isOpen) return el("div", { class: "card jb-card jb-closed " + (j.stage === "Done" ? "jb-done" : "") }, summary);
    return el("div", { class: "card jb-card " + (j.stage === "Done" ? "jb-done" : "") }, summary,
      el("div", { class: "jb-head", style: "margin-top:12px" },
        el("div", { class: "muted" }, j.invoice + " · " + j.amount + " paid " + date(j.paid_at) + " (" + j.days_since_paid + " days ago)" + (j.paid_method ? " · " + j.paid_method : "")),
        el("div", { class: "jb-tags" }, pill(j.stage), dueTxt(j) ? el("span", { class: "jb-due " + dueCls(j), title: "Statutory deadline" }, "Deadline: " + dueTxt(j)) : "")),
      bar,
      el("div", { class: "jb-next" + (j.stage === "Done" ? " ok" : "") }, el("b", {}, "Next: "), j.next),
      promise,
      deadlines(j, run),
      el("div", { class: "jb-who" }, el("b", {}, "Done by: "), who),
      data.finance ? costBox(j) : "",
      el("details", { class: "jb-steps-box", open: openSteps.has(j.id), ontoggle: ev => { if (ev.target.open) openSteps.add(j.id); else openSteps.delete(j.id); } },
        el("summary", {}, "Steps for this job (" + (j.steps || []).filter(t => t.done).length + " of " + (j.steps || []).length + ")"), el("div", { class: "jb-ck" }, stepsBox)),
      el("div", { class: "jb-grid" },
        el("div", {}, el("small", {}, "ORDERED"), el("p", {}, el("b", {}, j.service), j.period ? " · " + j.period : ""),
          el("small", {}, "WHAT WE DELIVER"), el("p", { class: "jb-scope" }, j.scope || j.description),
          j.letter ? el("p", { class: "muted" }, "Engagement letter " + (j.letter === "signed" ? "signed " + date(j.signed_at) : j.letter)) : "",
          el("small", { style: "display:block;margin-top:10px" }, "TASKS"), tasksBox),
        el("div", {}, el("small", {}, "DOCUMENTS FROM THE CLIENT"), docs, remind,
          el("small", { style: "display:block;margin-top:10px" }, "DRAFT FOR APPROVAL"),
          el("p", {}, j.draft ? (j.draft.approved_at ? "✓ Approved " + date(j.draft.approved_at) : j.draft.changes ? "Client asked for changes" : "Sent " + date(j.draft.sent) + ", waiting") + " – " + j.draft.title : el("span", { class: "muted" }, "Not sent yet")),
          el("small", { style: "display:block;margin-top:10px" }, "WORK"), ...work)),
      el("details", { class: "jb-dates", open: true }, el("summary", {}, "Dates"), timeline),
      el("div", { class: "row", style: "gap:8px;flex-wrap:wrap;margin-top:10px" },
        j.stage !== "Done" ? el("button", { class: "btn small gold", type: "button", onclick: async ev => {
          if (!confirm("Mark the whole job " + j.invoice + " (" + j.service + ") as complete?\n\nAll its tasks are ticked, its work lines become Completed and the client sees it as done in their portal.")) return;
          const b = ev.currentTarget; b.disabled = true;
          try { await api("/api/admin/jobs/" + j.id + "/complete", { method: "POST", body: {} }); await load(); } catch (e) { alert(e.message); b.disabled = false; }
        } }, "✓ Mark job complete") : el("button", { class: "btn small line", type: "button", onclick: async () => {
          if (!confirm("Open job " + j.invoice + " again (work back to In progress)?")) return;
          try { await api("/api/admin/jobs/" + j.id + "/reopen", { method: "POST", body: {} }); await load(); } catch (e) { alert(e.message); }
        } }, "Reopen"),
        el("button", { class: "btn small line", type: "button", onclick: async ev => {
          if (!confirm(j.monthly ? "Move " + j.client + " (" + j.service + ") back to active jobs?" : "Move " + j.client + " (" + j.service + ") to Monthly clients?\n\nIt leaves the active jobs. Its work, tasks and deadlines stay as they are, and the client is not told.")) return;
          const b = ev.currentTarget; b.disabled = true;
          try { await api("/api/admin/jobs/" + j.id + "/monthly", { method: "PUT", body: { on: !j.monthly } }); await load(); } catch (e) { alert(e.message); b.disabled = false; }
        } }, j.monthly ? "Move back to active jobs" : "Move to monthly clients"),
        el("button", { class: "btn small", type: "button", onclick: () => window.ngOpenClient && window.ngOpenClient(j.client_id) }, "Open client"),
        el("a", { class: "btn small line", href: "/api/admin/invoices/" + j.id + "/view", target: "_blank", rel: "noopener" }, "Invoice / PDF"),
        el("button", { class: "btn small line", type: "button", onclick: async ev => {
          if (!confirm("Email the paid invoice " + j.invoice + " to " + j.email + "?")) return;
          const b = ev.currentTarget; b.disabled = true;
          try { await api("/api/admin/invoices/" + j.id + "/send", { method: "POST", body: {} }); b.textContent = "✓ Invoice sent"; } catch (e) { alert(e.message); b.disabled = false; }
        } }, "Send paid invoice"),
        el("a", { class: "btn small line", href: "mailto:" + j.email + "?subject=" + encodeURIComponent(j.service + (j.period ? " " + j.period : "")) }, "Email"),
        phone ? el("a", { class: "btn small line", href: "https://wa.me/" + phone.replace(/\D/g, ""), target: "_blank", rel: "noopener" }, "WhatsApp") : ""));
  }

  // opened from Home with a filter already chosen
  document.addEventListener("admin-show", ev => { const d = ev.detail; if (d.tab !== "tJobs") return; tab = d.view || "active"; doneFrom = d.doneDays ? new Date(Date.now() - d.doneDays * 864e5).toISOString().slice(0, 10) : ""; df.set(d.date || ""); $("jobsSearch").value = ""; person = ""; if (loaded) show(); });
  let t;
  $("jobsSearch").addEventListener("input", () => { clearTimeout(t); t = setTimeout(show, 200); });
  $("jobsSort").addEventListener("change", e => { sort = e.target.value; show(); });
  document.querySelector('[data-tab="tJobs"]').addEventListener("click", load);
  document.querySelector('[data-tab="tRenew"]').addEventListener("click", load);
  document.addEventListener("admin-refresh", () => load()); // also fills the count on the tab
  // first load as soon as staff are logged in (fills the count on the tab)
  const first = setInterval(() => { if (loaded) return clearInterval(first); if (!$("app").classList.contains("hide")) { loaded = true; clearInterval(first); load(); } }, 700);
})();
