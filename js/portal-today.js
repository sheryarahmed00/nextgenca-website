// Admin "To do" tab: what clients have just done that needs a person. Also referral cashback to pay (Settings tab).
(function () {
  const { api, el, msg, date, table } = window.P;
  const $ = id => document.getElementById(id);
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const open = (id, pane) => window.NGAdmin && window.NGAdmin.open(id, pane);
  const when = at => { const d = new Date(at), n = new Date(); return d.toDateString() === n.toDateString() ? "Today " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : date(at); };

  // Only what a client has just done: paid, uploaded ID, approved a draft or asked for changes. The rest is in Jobs.
  const TYPES = {
    says_paid: ["💷", "Check payment", "billing"], paid: ["✅", "Open", "overview"], id: ["🪪", "See ID", "docs"], id_review: ["🪪", "Check ID", "overview"],
    approved: ["👍", "Open", "docs"], changes: ["✏️", "Open", "docs"], letter: ["📮", "See letter", "docs"],
  };
  async function loadTodo() {
    const box = $("todoBox"); if (!box) return;
    let t;
    try { t = await api("/api/admin/todo"); } catch (e) { box.replaceChildren(el("p", { class: "muted" }, e.message)); return; }
    $("todoCount").textContent = t.items.length ? "(" + t.items.length + ")" : "";
    const act = (label, fn) => el("button", { class: "btn small gold", type: "button", onclick: async ev => { const b = ev.currentTarget; b.disabled = true; try { await fn(); await loadTodo(); } catch (e) { alert(e.message); b.disabled = false; } } }, label);
    box.replaceChildren(...(t.items.length ? [el("div", { class: "td-list" }, t.items.map(x => {
      const [icon, go, pane] = TYPES[x.type];
      return el("div", { class: "td-item td-do" },
        el("span", { class: "td-ic", "aria-hidden": "true" }, icon),
        el("span", { class: "td-txt" }, el("b", {}, x.client_no ? el("span", { class: "cno" }, "#" + x.client_no) : null, x.name), el("span", { class: "td-what" }, x.title), el("small", {}, x.sub + " · " + when(x.at))),
        el("span", { class: "td-act" }, el("button", { class: "btn small line", type: "button", onclick: () => open(x.client_id, pane) }, go),
          x.type === "id" ? act("ID looks fine", () => api("/api/admin/clients/" + x.client_id + "/id-checked", { method: "POST" })) : x.key ? act("Done", () => api("/api/admin/todo/seen", { method: "POST", body: { key: x.key } })) : null));
    }))] : [el("p", { class: "td-clear" }, "Nothing waiting. All clear.")]));
  }
  window.ngLoadTodo = loadTodo;

  async function loadReferrals() {
    const box = $("refAdminBox"); if (!box) return;
    let r;
    try { r = await api("/api/admin/referrals"); } catch (e) { box.replaceChildren(el("p", { class: "muted" }, e.message)); return; }
    // one line per referrer with cashback still to pay
    const owed = {};
    r.items.filter(x => x.status === "earned").forEach(x => { const o = owed[x.referrer_id] = owed[x.referrer_id] || { id: x.referrer_id, name: x.referrer_name, pence: 0, n: 0, bank: x.payout_account ? x.payout_name + " · " + x.payout_sort + " · " + x.payout_account : "" }; o.pence += x.reward_pence; o.n++; });
    const toPay = Object.values(owed);
    const m = el("div", { role: "status" });
    box.replaceChildren(
      el("p", { class: "muted" }, "Cashback is " + r.percent + "% of a referred friend's first paid invoice (change it in Settings). Pay it by bank transfer, then press Paid: the client is emailed."),
      el("h3", {}, "To pay"),
      table([
        ["Client", x => el("a", { href: "#", onclick: ev => { ev.preventDefault(); open(x.id); } }, x.name)],
        ["Cashback", x => el("b", {}, gbp(x.pence) + (x.n > 1 ? " (" + x.n + " friends)" : ""))],
        ["Pay to", x => x.bank || el("span", { class: "muted" }, "No bank details yet")],
        ["", x => el("button", { class: "btn small", type: "button", disabled: !x.bank ? "" : null, onclick: async ev => {
          if (!confirm("Mark " + gbp(x.pence) + " cashback to " + x.name + " as paid by bank transfer? They will be emailed.")) return;
          ev.target.disabled = true;
          try { await api("/api/admin/referrals/" + x.id + "/paid", { method: "POST", body: { method: "Bank transfer" } }); msg(m, "Marked paid.", true); loadReferrals(); } catch (e) { msg(m, e.message); ev.target.disabled = false; }
        } }, "Paid")],
      ], toPay, "Nothing to pay."), m,
      el("details", { style: "margin-top:12px" }, el("summary", {}, "All referrals (" + (r.items.length + r.waiting.length) + ")"),
        table([
          ["Referred", x => x.referred_name], ["By", x => x.referrer_name], ["First invoice", x => x.invoice_pence ? gbp(x.invoice_pence) : "Not paid yet"],
          ["Cashback", x => x.reward_pence ? gbp(x.reward_pence) : "–"], ["Status", x => x.status === "paid" ? "Paid " + date(x.paid_at) : x.status === "earned" ? "To pay" : "Waiting for first payment"],
        ], r.items.concat(r.waiting.map(w => ({ referred_name: w.name, referrer_name: w.referrer_name, status: "waiting" }))), "No referrals yet.")));
  }

  function loadAll() { loadTodo(); loadReferrals(); }
  document.addEventListener("admin-refresh", loadAll);
  const tab = document.querySelector('[data-tab="tSignups"]');
  if (tab) tab.addEventListener("click", loadAll);
  // first load once the admin page is open
  const wait = setInterval(() => { if (!document.getElementById("app").classList.contains("hide")) { clearInterval(wait); loadAll(); } }, 400);
})();
