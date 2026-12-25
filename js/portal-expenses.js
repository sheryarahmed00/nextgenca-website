// Expenses, job costs and profit and loss (admin, Finance tab; also the "Costs" part of each job card). The server decides who may do what.
(function () {
  const P = window.P, { api, el, msg, date } = P, $ = id => document.getElementById(id);
  const gbp = P.gbp = p => (p < 0 ? "−£" : "£") + (Math.abs(p) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const who = s => /^sheryar/i.test(s) ? "Sheryar" : /^fiza/i.test(s) ? "Fiza" : s;
  const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 6e4).toISOString().slice(0, 10), today = () => iso(new Date());
  const FROM = { business: "Business account", sheryar: "Sheryar's own money", fiza: "Fiza's own money" };
  let E = null, role = null, per = "month", own = ["", ""], cat = "", q = "", limit = 40;
  const owner = () => role === "owner", post = (p, b) => api("/api/admin/finance/expenses" + p, { method: "POST", body: b });
  const getE = async force => { if (!E || force) { E = await api("/api/admin/finance/expenses"); role = E.role; } return E; };

  // ---------- the form: used on the Expenses page, on a job card, and to copy an earlier cost ----------
  function form(job, done, from) {
    const f = from || {}, I = (a, v) => { const i = el("input", a); if (v) i.value = v; return i; };
    const day = I({ type: "date", "aria-label": "Date", max: today() }, today()), amount = I({ inputmode: "decimal", placeholder: "£ Amount", "aria-label": "Amount" }, f.pence ? (f.pence / 100).toFixed(2) : ""), sup = I({ placeholder: "Paid to, e.g. Didit", "aria-label": "Paid to", maxlength: 100, list: "expSup" }, f.supplier), what = I({ placeholder: "What for (optional)", "aria-label": "What for", maxlength: 300 }, f.what);
    const kind = el("select", { "aria-label": "Kind of cost" }, el("option", { value: "" }, "Kind of cost"), E.categories.map(c => el("option", { value: c }, c))), pay = el("select", { "aria-label": "Whose money" }, Object.entries(FROM).map(([k, l]) => el("option", { value: k }, l)));
    const jb = el("select", { "aria-label": "Job" }, el("option", { value: "" }, "General cost, not for one job"), E.jobs.map(j => el("option", { value: j.id }, j.label))), rec = el("input", { type: "file", accept: "image/*,.pdf,.heic", "aria-label": "Receipt" }), out = el("div", { role: "status" });
    kind.value = f.category || ""; pay.value = f.paid_from || localGet() || "business"; jb.value = String(job || f.invoice_id || "");
    const b = el("button", { class: "btn gold", type: "button" }, "Save cost");
    const send = async again => {
      b.disabled = true; msg(out, ""); const d = new FormData();
      for (const [k, v] of Object.entries({ day: day.value, amount: amount.value, supplier: sup.value, what: what.value, category: kind.value, paid_from: pay.value, invoice_id: job || jb.value })) d.append(k, v); if (rec.files[0]) d.append("receipt", rec.files[0]); if (again) d.append("again", "1");
      try { await api("/api/admin/finance/expenses", { method: "POST", body: d }); localSet(pay.value); await getE(true); await done("Saved."); }
      catch (e) { b.disabled = false; if (e.status === 409) out.replaceChildren(el("p", { class: "msg err" }, e.message + " Is this a second one? "), el("button", { class: "btn small line", type: "button", onclick: () => send(true) }, "Yes, save it too")); else msg(out, e.message); }
    };
    b.addEventListener("click", () => send(false));
    return el("div", { class: "exp-form" }, el("datalist", { id: "expSup" }, [...new Set(E.items.map(x => x.supplier))].slice(0, 60).map(s => el("option", { value: s }))), amount, day, sup, kind, pay, job ? null : jb, what, el("label", { class: "exp-rec" }, el("span", {}, "Receipt (photo or PDF)"), rec), el("div", {}, b), out);
  }
  const localGet = () => { try { return localStorage.getItem("expFrom") || ""; } catch (e) { return ""; } }, localSet = v => { try { localStorage.setItem("expFrom", v); } catch (e) {} };
  function reason(label, path, done) {
    const s = el("span", { class: "fin-undo" }), b = el("button", { class: "linkbtn", type: "button", onclick: () => { const r = el("input", { placeholder: "Reason", "aria-label": "Reason", maxlength: 300 }), o = el("span", {}); s.replaceChildren(r, el("button", { class: "btn small line", type: "button", onclick: async () => { try { await post(path, { reason: r.value }); await getE(true); await done("Cancelled. The line stays on record."); } catch (e) { msg(o, e.message); } } }, label), o); r.focus(); } }, label); s.append(b); return s;
  }
  function line(e, done, copy) {
    return el("div", { class: "hm-row exp-row" + (e.cancelled ? " off" : "") }, el("span", { class: "hm-main" }, el("b", {}, e.supplier), el("span", {}, e.category + (e.what ? " · " + e.what : "")), el("small", { class: "muted" }, (e.number ? e.number + " · " + e.client : "General cost") + " · " + FROM[e.paid_from] + " · added by " + who(e.by)), e.cancelled ? el("small", {}, "Cancelled: " + e.cancelled.reason) : null,
      el("span", { class: "exp-act" }, e.receipt ? el("a", { href: "/api/admin/finance/expenses/" + e.id + "/receipt" }, "Receipt") : el("small", { class: "muted" }, "No receipt"), copy && !e.cancelled ? el("button", { class: "linkbtn", type: "button", onclick: () => copy(e) }, "Copy") : "", owner() && !e.cancelled ? reason("Cancel", "/" + e.id + "/cancel", done) : "")),
      el("span", { class: "hm-when" }, el("b", {}, gbp(e.pence)), el("small", {}, date(e.day))));
  }

  // ---------- periods ----------
  const PER = [["month", "This month"], ["last", "Last month"], ["tax", "This tax year"], ["all", "All time"], ["own", "Choose dates"]];
  function range() { const n = new Date(), y = n.getFullYear(), m = n.getMonth(); return per === "month" ? [iso(new Date(y, m, 1)), ""] : per === "last" ? [iso(new Date(y, m - 1, 1)), iso(new Date(y, m, 0))] : per === "tax" ? [iso(new Date(today().slice(5) >= "04-06" ? y : y - 1, 3, 6)), ""] : per === "own" ? own : ["", ""]; }
  function periods(redraw) {
    const a = el("input", { type: "date", "aria-label": "From", style: "width:auto" }), b = el("input", { type: "date", "aria-label": "To", style: "width:auto" }); a.value = own[0]; b.value = own[1];
    const ch = () => { own = [a.value, b.value]; redraw(); }; a.addEventListener("change", ch); b.addEventListener("change", ch);
    return el("div", { class: "hl-tabs" }, PER.map(([k, l]) => el("button", { type: "button", class: "hl-tab" + (per === k ? " on" : ""), onclick: () => { per = k; redraw(); } }, l)), per === "own" ? el("span", { class: "df-own" }, a, el("span", { class: "muted" }, "to"), b) : "");
  }

  // ---------- expenses ----------
  async function expenses(note) {
    const box = $("finExp"); if (!E) box.replaceChildren(el("p", { class: "muted" }, "Loading…"));
    try { await getE(note !== undefined); } catch (e) { return box.replaceChildren(el("p", { class: "msg err" }, e.message)); }
    const [f, t] = range(), hit = E.items.filter(e => (!f || e.day >= f) && (!t || e.day <= t) && (!cat || e.category === cat) && (!q || [e.supplier, e.category, e.what, e.number, e.client, (e.pence / 100).toFixed(2)].join(" ").toLowerCase().includes(q))), live = hit.filter(e => !e.cancelled);
    const s = el("input", { placeholder: "Search supplier, job, client, amount", "aria-label": "Search expenses" }); s.value = q; let tm; s.addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(async () => { q = s.value.trim().toLowerCase(); await expenses(); const n = $("finExp").querySelector("[aria-label='Search expenses']"); n.focus(); n.setSelectionRange(n.value.length, n.value.length); }, 250); });
    const c = el("select", { "aria-label": "Kind of cost filter" }, el("option", { value: "" }, "All kinds"), E.categories.map(x => el("option", { value: x }, x))); c.value = cat; c.addEventListener("change", () => { cat = c.value; expenses(); });
    const add = el("div", { class: "card" }), put = from => add.replaceChildren(el("h2", {}, from ? "Copy a cost" : "Add a cost"), el("p", { class: "muted" }, "Choose the job if it was for one client. If you paid with your own money, choose that: the business then owes it to you."), form(null, expenses, from)); put();
    box.replaceChildren(add, owner() ? owed() : "", el("div", { class: "card" }, el("h2", {}, "Expenses"), periods(() => { limit = 40; expenses(); }), el("div", { class: "fin-filters" }, s, c), el("p", { class: "muted", id: "expCount" }, live.length + (live.length === 1 ? " cost" : " costs") + " · " + gbp(live.reduce((a, e) => a + e.pence, 0))),
      hit.length ? el("div", { class: "hm-rows" }, hit.slice(0, limit).map(e => line(e, expenses, x => { put(x); add.scrollIntoView({ behavior: "smooth" }); }))) : el("p", { class: "muted" }, E.items.length ? "Nothing in this period." : "No cost added yet."), hit.length > limit ? el("p", {}, el("button", { class: "btn small line", type: "button", onclick: () => { limit += 100; expenses(); } }, "Show more")) : ""));
    msg($("finMain"), typeof note === "string" ? note : "", true);
  }
  function owed() {
    const ppl = Object.entries(E.owed).filter(([k, v]) => v || E.back.some(b => b.person === k)); if (!ppl.length) return "";
    return el("div", { class: "card" }, el("h2", {}, "Own money, to pay back"), ppl.map(([k, v]) => {
      const am = el("input", { inputmode: "decimal", placeholder: "£", "aria-label": "Amount paid back", style: "max-width:110px" }), d = el("input", { type: "date", "aria-label": "Date paid back", style: "width:auto" }), o = el("div", {}); am.value = v > 0 ? (v / 100).toFixed(2) : ""; d.value = today();
      return el("div", { class: "fin-sync" }, el("div", {}, el("b", {}, who(k)), el("b", {}, gbp(v) + " still to pay back")), v > 0 ? el("p", { class: "row fin-hand" }, am, d, el("button", { class: "btn small", type: "button", onclick: async ev => { ev.currentTarget.disabled = true; try { await post("/payback", { person: k, amount: am.value, day: d.value }); await expenses("Written down. The portal does not move any money."); } catch (e) { msg(o, e.message); } } }, "Write down that it was paid back")) : "", o,
        el("ul", { class: "fin-hist" }, E.back.filter(b => b.person === k).map(b => el("li", { class: b.cancelled ? "off" : "" }, el("span", {}, el("b", {}, gbp(b.pence)), " paid back on " + date(b.day) + (b.cancelled ? " · cancelled: " + b.cancelled.reason : "")), b.cancelled ? "" : reason("Cancel", "/payback/" + b.id + "/cancel", expenses)))));
    }));
  }

  // ---------- profit and loss ----------
  async function pl(note) {
    const box = $("finPL"); box.dataset.on = "1"; if (!box.childNodes.length) box.append(el("p", { class: "muted" }, "Loading…"));
    const [f, t] = range(); let d; try { d = await api("/api/admin/finance/expenses/profit?from=" + f + "&to=" + t); } catch (e) { return box.replaceChildren(el("p", { class: "msg err" }, e.message)); }
    const fig = (n, l, s, go, hot) => el("button", { type: "button", class: "hm-fig" + (hot ? " hot" : ""), onclick: go }, el("b", {}, n), el("span", {}, l), el("small", {}, s || "\u00a0")), to = id => () => { const x = $(id); x && x.scrollIntoView({ behavior: "smooth", block: "start" }); };
    const row = (g, neg) => el("button", { type: "button", class: "pl-line", disabled: !g.own, onclick: () => { cat = g.key; q = ""; open("finExp"); } }, el("span", {}, g.key, el("small", { class: "muted" }, " " + g.n + (g.n === 1 ? " entry" : " entries"))), el("b", {}, gbp(neg ? -g.pence : g.pence))), tot = (l, v, c) => el("div", { class: "pl-line pl-tot " + (c || "") }, el("span", {}, l), el("b", {}, gbp(v)));
    const debt = (d.owed.sheryar || 0) + (d.owed.fiza || 0), jobs = d.jobs, best = [...jobs];
    box.replaceChildren(el("div", { class: "card hm-card" }, el("div", { class: "hm-top" }, el("h2", {}, "Profit and loss"), el("button", { class: "btn small line", type: "button", onclick: ev => csv(ev.currentTarget, f, t) }, "Download CSV")), periods(pl),
        el("div", { class: "hm-figs" }, fig(gbp(d.income), "Income", "Money received", to("plState")), fig(gbp(d.costs), "Costs", "All costs", to("plState")), fig(gbp(d.profit), "Profit", d.income > 0 ? Math.round(100 * d.profit / d.income) + "% of income · before tax" : "Before tax", to("plJobs"), 1), fig(gbp(debt), "Own money, to pay back", d.owed.sheryar ? "Sheryar " + gbp(d.owed.sheryar) : "", () => open("finExp")))),
      d.feesUnknown ? el("p", { class: "fin-banner" }, el("b", {}, "Stripe fees are missing for " + d.feesUnknown + " card payment" + (d.feesUnknown === 1 ? "" : "s") + ". "), "They come in by themselves when Stripe is connected under Payments. Until then the real profit is a little lower.") : "",
      el("div", { class: "hm-two" }, el("div", { class: "card", id: "plState" }, el("h2", {}, "Statement"), el("h3", { class: "fin-h" }, "Income"), d.in.length ? d.in.map(g => row(g)) : el("p", { class: "muted" }, "No income in this period."), tot("Total income", d.income), el("h3", { class: "fin-h" }, "Costs"), d.out.length ? d.out.map(g => row(g, 1)) : el("p", { class: "muted" }, "No cost in this period."), tot("Total costs", -d.costs), tot("Profit before tax", d.profit, "pl-end"), el("p", { class: "muted" }, "Counted on the day money was received or spent. Outsourced work marked Paid, client cashback and Stripe fees are added by themselves, so do not add them again. Tax and money taken out for yourself are not included.")),
        el("div", { class: "card" }, el("h2", {}, "By month"), P.table([["Month", m => new Date(m.month + "-01").toLocaleDateString("en-GB", { month: "short", year: "numeric" })], ["Income", m => gbp(m.income)], ["Costs", m => gbp(m.costs)], ["Profit", m => el("b", {}, gbp(m.income - m.costs))]], d.months, "Nothing yet."))),
      el("div", { class: "card", id: "plJobs" }, el("h2", {}, "Profit per job"), el("p", { class: "muted" }, "Jobs paid in this period, latest first. General costs of " + gbp(d.general) + " are not spread over the jobs."),
        best.length ? el("div", { class: "hm-rows" }, best.map(j => { const h = el("div", { class: "pl-job hide" }), b = el("button", { type: "button", class: "hm-row", onclick: async () => { h.classList.toggle("hide"); if (!h.childNodes.length) h.append(await costs(j.id)); } }, el("span", { class: "hm-main" }, el("b", {}, j.client_no ? el("span", { class: "cno" }, "#" + j.client_no) : null, j.client), el("span", {}, j.service), el("small", { class: "muted" }, j.number + " · paid " + date(j.day))), el("span", { class: "hm-when" }, el("b", {}, gbp(j.profit)), el("small", {}, gbp(j.income) + (j.costs ? " − " + gbp(j.costs) + " costs" : ", no cost yet")))); return el("div", {}, b, h); })) : el("p", { class: "muted" }, "No paid job in this period.")));
    msg($("finMain"), typeof note === "string" ? note : "", true);
  }
  async function csv(b, f, t) {
    b.disabled = true; try { const r = await fetch("/api/admin/finance/expenses/export", { method: "POST", headers: { "x-portal": "1", "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ from: f, to: t }) }); if (!r.ok) throw new Error("The file could not be made."); const u = URL.createObjectURL(await r.blob()), a = el("a", { href: u, download: "NextGen profit and loss.csv" }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); } catch (e) { msg($("finMain"), e.message); } b.disabled = false;
  }

  // ---------- the costs of one job (job card and profit list) ----------
  async function costs(id, changed) {
    const box = el("div", { class: "job-costs" }, el("p", { class: "muted" }, "Loading…"));
    const draw = async note => {
      try { await getE(note !== undefined); } catch (e) { return box.replaceChildren(el("p", { class: "msg err" }, e.message)); }
      const L = E.items.filter(e => e.invoice_id === id), sum = L.filter(e => !e.cancelled).reduce((a, e) => a + e.pence, 0), o = el("div", { role: "status" }), d = el("details", { class: "fin-more" }, el("summary", {}, "+ Add a cost for this job"), form(id, draw));
      box.replaceChildren(L.length ? el("div", { class: "hm-rows" }, L.map(e => line(e, draw))) : el("p", { class: "muted" }, "No cost added for this job yet."), L.length ? el("p", {}, el("b", {}, "Costs added: " + gbp(sum))) : "", d, o);
      if (typeof note === "string") { msg(o, note, true); if (changed) changed(sum); }
    };
    await draw(); return box;
  }
  P.jobCosts = costs;

  // ---------- switching ----------
  function open(id) {
    for (const x of ["finPL", "finExp", "finPay"]) $(x).classList.toggle("hide", x !== id); document.querySelectorAll("#finSwitch [data-fin]").forEach(b => b.classList.toggle("on", b.dataset.fin === id)); msg($("finMain"), "");
    if (id === "finPL") pl(); else if (id === "finExp") { E = null; expenses(); } else document.dispatchEvent(new Event("fin-payments"));
  }
  if (!$("finSwitch")) return;
  let last = "";
  document.addEventListener("admin-meta", e => { role = e.detail && e.detail.finance; if (role && role !== "owner") document.querySelector('[data-fin="finPL"]').remove(); });
  document.querySelectorAll("#finSwitch [data-fin]").forEach(b => b.addEventListener("click", () => open(last = b.dataset.fin)));
  document.querySelector('[data-tab="tFinance"]').addEventListener("click", () => open(last || (owner() ? "finPL" : "finExp")));
})();
