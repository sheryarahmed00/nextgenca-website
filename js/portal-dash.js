// Admin Home: today's figures, what needs a person, and what happened last. Every figure opens the records behind it.
(function () {
  const { api, el, when } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("tHome")) return;
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const tab = id => { const b = document.querySelector('[data-tab="' + id + '"]'); if (b) b.click(); };
  const client = (id, pane) => { if (id && window.NGAdmin) window.NGAdmin.open(id, pane); };
  const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
  let loaded = false;

  // a tab with its own filters already set
  const go = (id, opts) => { tab(id); document.dispatchEvent(new CustomEvent("admin-show", { detail: Object.assign({ tab: id }, opts) })); };

  // ---------- the list behind a figure ----------
  let listData = null, listState = "";
  const df = window.P.dateFilter(null, () => drawList());
  async function openList(what, date, state) {
    const box = $("homeList"); box.classList.remove("hide"); listState = state || "";
    box.replaceChildren(el("p", { class: "muted" }, "Loading…")); box.scrollIntoView({ behavior: "smooth", block: "start" });
    try { listData = await api("/api/admin/home/list?what=" + what); df.set(date || ""); drawList(); } catch (e) { box.replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  function drawList() {
    const d = listData, states = [...new Set(d.items.map(x => x.state).filter(Boolean))], inDate = d.items.filter(x => df.ok(x.at));
    const rows = inDate.filter(x => !listState || (listState === "new" ? x.fresh : listState === "review" ? x.review : x.state === listState)), sum = rows.reduce((t, x) => t + (x.amount || 0), 0);
    const chips = states.length ? [["", "All"], ["review", "To approve"], ...states.map(s => [s, s])] : d.items.some(x => "fresh" in x) ? [["", "All"], ["new", "New"]] : [];
    $("homeList").replaceChildren(
      el("div", { class: "hm-top" }, el("h2", {}, d.title), el("span", { class: "row", style: "gap:8px;flex-wrap:wrap" }, df.node, el("button", { class: "btn small line", type: "button", onclick: () => $("homeList").classList.add("hide") }, "Close"))),
      chips.length ? el("div", { class: "hl-tabs" }, chips.map(([k, l]) => el("button", { type: "button", class: "hl-tab" + (listState === k ? " on" : ""), onclick: () => { listState = k; drawList(); } }, l + " " + (k === "new" ? inDate.filter(x => x.fresh).length : k === "review" ? inDate.filter(x => x.review).length : k ? inDate.filter(x => x.state === k).length : inDate.length)))) : "",
      el("p", { class: "muted" }, plural(rows.length, "record") + (sum ? " · " + gbp(sum) : "")),
      rows.length && d.title === "Recent activity" ? grouped(rows.slice(0, 200)) : rows.length ? el("div", { class: "hm-rows" }, rows.slice(0, 200).map(x => (x.review ? P_ID : line)(x, x.title, x.sub, x.amount ? gbp(x.amount) : "", x.fresh ? "New" : ""))) : el("p", { class: "muted" }, "Nothing in these dates."),
      rows.length > 200 ? el("p", { class: "muted" }, "Showing the latest 200. Choose dates to see older ones.") : "");
  }
  // one line: who, what, when. The whole line opens the client.
  const line = (x, what, sub, right, flag) => el("button", { type: "button", class: "hm-row", disabled: !x.client_id, onclick: () => client(x.client_id, x.pane) },
    el("span", { class: "hm-main" }, el("b", {}, x.client_no ? el("span", { class: "cno" }, "#" + x.client_no) : null, x.name || "No name", flag ? el("span", { class: "hm-new" }, flag) : null), el("span", {}, what), sub ? el("small", { class: "muted" }, sub) : null),
    el("span", { class: "hm-when" }, right ? el("b", {}, right) : null, el("small", {}, when(x.at))));

  // everything one client did, under their name once. Newest client first; three lines, the rest on a press.
  const grouped = items => {
    const G = new Map(); for (const x of items) { const k = x.client_id ? "c" + x.client_id : "n" + (x.name || ""); if (!G.has(k)) G.set(k, []); G.get(k).push(x); }
    return el("div", { class: "hm-rows" }, [...G.values()].map(r => {
      const x = r[0], one = y => el("li", {}, el("span", {}, y.title, y.sub ? el("small", { class: "muted" }, " " + y.sub) : null), el("small", { class: "hm-t" }, when(y.at))), ul = el("ul", { class: "hm-acts" }, r.slice(0, 3).map(one));
      return el("div", { class: "hm-group" }, el("button", { type: "button", class: "hm-row", disabled: !x.client_id, onclick: () => client(x.client_id, x.pane) }, el("b", {}, x.client_no ? el("span", { class: "cno" }, "#" + x.client_no) : null, x.name || "No name"), r.length > 1 ? el("small", { class: "muted" }, (r.length >= 15 ? "15+ updates" : plural(r.length, "update"))) : null), ul,
        r.length > 3 ? el("button", { type: "button", class: "linkbtn hm-more", onclick: ev => { ul.append(...r.slice(3).map(one)); ev.currentTarget.remove(); } }, "Show " + (r.length - 3) + " more") : null);
    }));
  };

  // an ID waiting for a person: the row opens the photos with Approve and Reject right under it
  const P_ID = (x, what, sub) => {
    const box = el("div", { class: "id-box hide" }), b = line(x, what, sub, "", "Check now"); const c = b.cloneNode(true); c.disabled = false; c.setAttribute("aria-expanded", "false");
    c.addEventListener("click", () => { const shut = box.classList.toggle("hide"); c.setAttribute("aria-expanded", String(!shut)); if (!shut && !box.childNodes.length) window.P.idCheck(box, x.client_id, () => { load(); }); });
    const w = el("div", { "data-id-client": String(x.client_id) }, c, box); return w;
  };
  // from To do or Needs attention: straight to this client's ID
  document.addEventListener("check-id", async e => { tab("tHome"); await openList("kyc", "", "review"); const w = document.querySelector('[data-id-client="' + Number(e.detail) + '"]'); if (w) { w.querySelector(".id-box").classList.contains("hide") && w.querySelector("button").click(); w.scrollIntoView({ block: "start" }); } else client(Number(e.detail), "overview"); });

  // ---------- the page ----------
  function draw(d) {
    const f = d.figures, m = x => x.p ? gbp(x.p) : "";
    const fig = (n, label, sub, fn, hot) => el("button", { type: "button", class: "hm-fig" + (hot ? " hot" : ""), onclick: fn }, el("b", {}, String(n)), el("span", {}, label), el("small", {}, sub || "\u00a0"));
    $("homeToday").replaceChildren(
      fig(f.enquiries.n, "New enquiries", f.enquiries.from.map(([s, n]) => s + " " + n).join(" · "), () => go("tCrm", { view: "today_new" })),
      fig(f.quotes.n, "Quotes sent", m(f.quotes), () => go("tQuotes", { date: "today", view: "all" })),
      fig(f.accepted.n, "Quotes accepted", m(f.accepted), () => openList("accepted", "today")),
      fig(f.payments.n, "Payments received", m(f.payments), () => openList("payments", "today")));
    $("homeAdd").onclick = () => go("tCrm", { add: true }); $("homeWa").onclick = () => go("tCrm", { add: "wa" });
    $("homeNow").replaceChildren(
      fig(f.messages.n, "Unread messages", f.messages.c ? "from " + plural(f.messages.c, "client") : "", () => tab("tChats"), f.messages.n),
      fig(f.docs.n, "New documents", f.docs.c ? "from " + plural(f.docs.c, "client") : "", () => openList("docs", "", f.docs.n ? "new" : ""), f.docs.n),
      fig(f.kyc, "ID checks to approve", "", () => openList("kyc", "", f.kyc ? "review" : ""), f.kyc),
      fig(f.approvals, "Drafts with clients", "waiting for approval", () => openList("approvals")),
      fig(f.unpaid.n, "Unpaid invoices", m(f.unpaid), () => openList("unpaid")),
      fig(f.pending.n, "Open quotes", m(f.pending), () => go("tQuotes", { date: "", view: "waiting" })),
      fig(f.active, "Active jobs", f.monthly ? "+ " + plural(f.monthly, "monthly client job") : "", () => go("tJobs", { date: "", view: "active" })),
      fig(f.done, "Jobs completed", "last 7 days", () => go("tJobs", { date: "", view: "Done", doneDays: 7 })));
    const act = { card: "See invoices", unpaid: "See invoices", order: "See orders", system: "Open" };
    const need = d.need.map(x => el("div", { class: "td-item" }, el("span", { class: "td-txt" }, el("b", {}, x.title), el("small", {}, x.sub + (x.at ? " · " + when(x.at) : ""))),
      el("span", { class: "td-act" }, el("button", { class: "btn small line", type: "button", onclick: () => /^t[A-Z]/.test(x.go) ? tab(x.go) : openList(x.go) }, act[x.type] || "Open"))));
    const todo = d.todo.slice(0, 6).map(x => el("div", { class: "td-item" }, el("span", { class: "td-txt" }, el("b", {}, x.client_no ? el("span", { class: "cno" }, "#" + x.client_no) : null, x.name), el("span", { class: "td-what" }, x.title), el("small", {}, x.sub + " · " + when(x.at))),
      el("span", { class: "td-act" }, el("button", { class: "btn small line", type: "button", onclick: () => ["id", "id_review"].includes(x.type) ? document.dispatchEvent(new CustomEvent("check-id", { detail: x.client_id })) : tab("tSignups") }, ["id", "id_review"].includes(x.type) ? "Check ID" : "Deal with it"))));
    $("homeNeed").replaceChildren(...(need.length + todo.length ? [el("div", { class: "td-list" }, need, todo), d.todo.length > 6 ? el("button", { class: "linkbtn", type: "button", onclick: () => tab("tSignups") }, "See all " + d.todo.length + " in To do") : ""] : [el("p", { class: "td-clear" }, "Nothing waiting. All clear.")]));
    $("homeRecent").replaceChildren(...(d.recent.length ? [grouped(d.recent.map(e => ({ ...e, title: e.text, sub: [e.by, e.service].filter(Boolean).join(" · ") }))), el("button", { class: "linkbtn", type: "button", onclick: () => openList("activity") }, "See more activity")] : [el("p", { class: "muted" }, "Nothing yet.")]));
  }
  async function load() {
    try { draw(await api("/api/admin/home")); loaded = true; } catch (e) { $("homeToday").replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  document.querySelector('[data-tab="tHome"]').addEventListener("click", load);
  // the page refreshes every minute; Home joins in while it is on screen
  document.addEventListener("admin-refresh", () => { if (loaded && !$("tHome").classList.contains("hide")) load(); });
  const first = setInterval(() => { if (!$("app").classList.contains("hide")) { clearInterval(first); load(); } }, 300);

  // ---------- Didit in Settings ----------
  const kb = $("kycStatus");
  if (kb) document.querySelector('[data-tab="tSettings"]').addEventListener("click", async () => {
    kb.replaceChildren(el("p", { class: "muted" }, "Loading…"));
    try {
      const [k, l] = await Promise.all([api("/api/admin/kyc-status"), api("/api/admin/home/list?what=kyc")]);
      const n = s => l.items.filter(x => x.state === s).length;
      kb.replaceChildren(
        el("p", {}, el("b", {}, k.balance == null ? "Balance not available" + (k.error ? " (" + k.error + ")" : "") : "Didit balance: $" + k.balance.toFixed(2)), k.left == null ? "" : " · about " + k.left + " checks left at $" + k.price.toFixed(2)),
        k.paused ? el("p", { class: "msg" }, "The automatic check is paused after a problem at Didit. Clients upload a photo instead. It starts again by itself.") : el("p", { class: "muted" }, "The automatic check is on. Automatic top-up is not used."),
        el("p", { class: "row", style: "gap:6px;flex-wrap:wrap" }, ["Passed", "Failed", "Flagged", "Pending", "Not finished"].map(s => el("button", { type: "button", class: "hl-tab", onclick: () => { tab("tHome"); openList("kyc", "", s); } }, s + " " + n(s)))));
    } catch (e) { kb.replaceChildren(el("p", { class: "msg err" }, e.message)); }
  });
})();
