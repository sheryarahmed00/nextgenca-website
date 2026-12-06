// Admin "To do" tab: the Today list (everything waiting on a person) and referral cashback to pay.
(function () {
  const { api, el, msg, date, table } = window.P;
  const $ = id => document.getElementById(id);
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const open = id => window.NGAdmin && window.NGAdmin.open(id);
  const days = d => { const t = new Date(); const a = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()); return Math.round((Date.parse(String(d).slice(0, 10) + "T00:00:00Z") - a) / 864e5); };
  const ago = d => { const n = -days(d); return n <= 0 ? "today" : n === 1 ? "1 day ago" : n + " days ago"; };

  function group(icon, title, items, line, tone) {
    if (!items.length) return null;
    return el("div", { class: "td-group " + (tone || "") },
      el("h3", {}, el("span", {}, icon), " " + title, el("span", { class: "count" }, items.length)),
      el("div", { class: "td-list" }, items.map(x => {
        const [main, sub, clientId, extra] = line(x);
        return el(clientId ? "button" : "div", { class: "td-item", type: clientId ? "button" : null, onclick: clientId ? () => open(clientId) : null }, el("span", {}, el("b", {}, main), sub ? el("small", {}, sub) : null), extra || null);
      })));
  }

  // short name for a deadline, so a client's deadlines fit side by side
  const short = x => {
    const k = String(x.ch_key || "").split(":")[0], s = String(x.service || "");
    if (k === "accounts" || /^annual accounts/i.test(s)) return "Accounts";
    if (k === "cs" || /confirmation statement/i.test(s)) return "Confirmation";
    if (k === "ct_pay" || /corporation tax payment/i.test(s)) return "CT payment";
    if (k === "ct600" || /ct600/i.test(s)) return "CT600";
    if (/self assessment/i.test(s)) return "Self Assessment";
    if (/vat/i.test(s)) return "VAT";
    if (/payroll|rti/i.test(s)) return "Payroll";
    return s.length > 16 ? s.slice(0, 15) + "…" : s;
  };
  // one line per client: every open deadline as a round clock, soonest first
  function deadlineGroup(list) {
    if (!list.length) return null;
    const by = new Map();
    for (const x of list) { if (!by.has(x.client_id)) by.set(x.client_id, { name: x.name, id: x.client_id, items: [] }); by.get(x.client_id).items.push(x); }
    const rows = [...by.values()].map(c => (c.items.sort((a, b) => a.due_date < b.due_date ? -1 : 1), Object.assign(c, { next: days(c.items[0].due_date) }))).sort((a, b) => a.next - b.next);
    const hot = rows.some(c => c.next <= 14);
    return el("div", { class: "td-group " + (hot ? "hot" : "") },
      el("h3", {}, el("span", {}, "⏰"), " Deadlines in the next 30 days", el("span", { class: "count" }, rows.length)),
      el("div", { class: "td-list" }, rows.map(c => el("button", { class: "td-item td-dl", type: "button", onclick: () => open(c.id) },
        el("span", { class: "td-dl-who" }, el("b", {}, c.name),
          el("small", {}, (c.next < 0 ? "Overdue by " + (-c.next) + " days" : c.next === 0 ? "Next one due today" : "Next one in " + c.next + " day" + (c.next === 1 ? "" : "s")) + " · " + c.items.length + " deadline" + (c.items.length === 1 ? "" : "s"))),
        el("span", { class: "td-dl-rings" }, c.items.map(x => el("span", { class: "td-dl-one", title: (x.due_label || x.service) + " · " + date(x.due_date) + " · " + x.status },
          window.P.dueRing(days(x.due_date), { size: 48 }), el("b", {}, short(x)), el("small", {}, date(x.due_date)))))))));
  }

  async function loadToday() {
    const box = $("todayBox"); if (!box) return;
    let t;
    try { t = await api("/api/admin/today"); } catch (e) { box.replaceChildren(el("p", { class: "muted" }, e.message)); return; }
    const groups = [
      group("💷", "Client says paid – check the bank", t.saysPaid, x => [x.name + " · " + x.number, gbp(x.amount_pence), x.client_id], "hot"),
      group("🪪", "ID to check", t.idCheck, x => [x.name, "Signed up " + ago(x.created_at), x.client_id], "hot"),
      group("💬", "Unread client messages", t.chats, x => [x.name, x.n + " new message" + (x.n > 1 ? "s" : ""), x.client_id], "hot"),
      deadlineGroup(t.deadlines),
      group("📂", "Documents in – start the work", t.toStart, x => [x.name + " · " + x.service, "Waiting " + ago(x.updated_at), x.client_id]),
      group("✏️", "Client asked for changes", t.changes, x => [x.name, x.title, x.client_id]),
      group("🛒", "New orders", t.orders, x => [x.name + " · " + x.service, "Placed " + ago(x.created_at), x.client_id]),
      group("🧾", "Unpaid invoices over 3 days", t.overdue, x => [x.name + " · " + x.number, gbp(x.amount_pence) + " · sent " + ago(x.created_at), x.client_id,
        x.phone && window.P.waNumber(x.phone) ? el("a", { class: "btn small wa-inv", target: "_blank", rel: "noopener", onclick: ev => ev.stopPropagation(),
          href: window.P.waLink(x.phone, "Hi " + (String(x.name).split(/\s+/)[0]) + ", a friendly reminder that invoice " + x.number + " for " + gbp(x.amount_pence) + " is waiting in your NextGen client portal: https://nextgenca.co.uk/portal\n\nThank you,\nTeam NextGen Chartered Accountant") }, "WhatsApp") : null]),
      group("🪪", "Stuck at the ID step (2+ days)", t.stuckKyc, x => [x.name, "Signed up " + ago(x.created_at), x.client_id,
        x.phone && window.P.waNumber(x.phone) ? el("a", { class: "btn small wa-inv", target: "_blank", rel: "noopener", onclick: ev => ev.stopPropagation(),
          href: window.P.waLink(x.phone, "Hi " + (String(x.name).split(/\s+/)[0]) + ", please complete your quick ID check in your NextGen client portal so we can start your work: https://nextgenca.co.uk/portal\n\nThank you,\nTeam NextGen Chartered Accountant") }, "WhatsApp") : null]),
      group("📞", "Leads to follow up (no change for 2+ days)", t.leads, x => [(x.name || x.email) + (x.service ? " · " + x.service : ""), x.status + " · " + ago(x.since), null,
        el("button", { class: "btn small line", type: "button", onclick: () => { const b = document.querySelector('[data-tab="tEnquiries"]'); if (b) b.click(); } }, "Open")]),
      group("🎁", "Referral cashback to pay", t.payouts, x => [x.name + " · " + gbp(x.pence), x.payout_account ? "Bank: " + x.payout_name + " · " + x.payout_sort + " · " + x.payout_account : "Waiting for the client to add bank details", x.client_id]),
    ].filter(Boolean);
    $("todayWhen").textContent = "Updated " + new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    box.replaceChildren(...(groups.length ? groups : [el("p", { class: "td-clear" }, "🎉 Nothing waiting. All clear.")]));
  }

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
          try { await api("/api/admin/referrals/" + x.id + "/paid", { method: "POST", body: { method: "Bank transfer" } }); msg(m, "Marked paid.", true); loadReferrals(); loadToday(); } catch (e) { msg(m, e.message); ev.target.disabled = false; }
        } }, "Paid")],
      ], toPay, "Nothing to pay."), m,
      el("details", { style: "margin-top:12px" }, el("summary", {}, "All referrals (" + (r.items.length + r.waiting.length) + ")"),
        table([
          ["Referred", x => x.referred_name], ["By", x => x.referrer_name], ["First invoice", x => x.invoice_pence ? gbp(x.invoice_pence) : "Not paid yet"],
          ["Cashback", x => x.reward_pence ? gbp(x.reward_pence) : "–"], ["Status", x => x.status === "paid" ? "Paid " + date(x.paid_at) : x.status === "earned" ? "To pay" : "Waiting for first payment"],
        ], r.items.concat(r.waiting.map(w => ({ referred_name: w.name, referrer_name: w.referrer_name, status: "waiting" }))), "No referrals yet.")));
  }

  function loadAll() { loadToday(); loadReferrals(); }
  document.addEventListener("admin-refresh", loadAll);
  const tab = document.querySelector('[data-tab="tSignups"]');
  if (tab) tab.addEventListener("click", loadAll);
  // first load once the admin page is open
  const wait = setInterval(() => { if (!document.getElementById("app").classList.contains("hide")) { clearInterval(wait); loadAll(); } }, 400);
})();
