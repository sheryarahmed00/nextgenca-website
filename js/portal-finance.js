// Finance & reconciliation (admin). What a person may do is decided by the server; this page only hides what would be refused.
(function () {
  const { api, el, msg, when } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("tFinance")) return;
  const gbp = p => (p < 0 ? "−£" : "£") + (Math.abs(p) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const cash = (p, c) => c === "GBP" ? gbp(p) : (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 }) + " " + c;
  const who = s => /^sheryar/i.test(s) ? "Sheryar" : /^fiza/i.test(s) ? "Fiza" : s === "auto" ? "Automatic" : s;
  let D = null, view = "all", openId = 0, limit = 50;
  const owner = () => D && D.role === "owner";
  document.addEventListener("admin-meta", e => { if (e.detail && e.detail.finance) $("finTabBtn").classList.remove("hide"); });

  const VIEWS = {
    all: ["All transactions", () => true], received: ["Money received", t => t.counts && t.currency === "GBP"], net: ["Payments, refunds, disputes and fees", t => t.currency === "GBP" && (t.counts || t.kind === "refund" || t.kind === "dispute" || t.views.includes("fees"))],
    matched: ["Matched payments"], suggested: ["Suggested matches"], unmatched: ["Unmatched payments"], part: ["Partial payments"], over: ["Overpayments"], dup: ["Duplicate payments"], refunds: ["Refunds"], disputes: ["Disputes and chargebacks"],
    fees: ["Stripe processing fees"], payouts: ["Stripe payouts"], failed: ["Failed payments"], due: ["Outstanding invoices"],
  };
  const inView = t => VIEWS[view][1] ? VIEWS[view][1](t) : t.views.includes(view);
  const df = window.P.dateFilter($("finDate"), () => { limit = 50; list(); });

  function figs() {
    const f = D.figures, F = (v, n, label, sub, hot) => el("button", { type: "button", class: "hm-fig" + (hot ? " hot" : "") + (view === v ? " fin-on" : ""), "data-view": v, onclick: () => show(v) }, el("b", {}, n), el("span", {}, label), el("small", {}, sub || "\u00a0"));
    const N = (v, label, hot) => F(v, String(f[v].n), label, f[v].p ? gbp(f[v].p) : "", hot && f[v].n);
    $("finFigs").replaceChildren(
      el("div", { class: "hm-figs" }, F("received", gbp(f.received.p), "Money received", f.received.n + " payments" + (f.received.other ? " + " + f.received.other + " in another currency" : "")), F("net", gbp(f.net.p), "After fees and refunds", "Payouts are not counted"), F("fees", gbp(f.fees.p), "Stripe fees", f.fees.n + " lines"), F("due", gbp(f.outstanding.p), "Outstanding invoices", f.outstanding.n + (f.outstanding.n === 1 ? " invoice" : " invoices") + (f.said.n ? " · " + f.said.n + " client says paid" : ""))),
      el("h3", { class: "fin-h" }, "To review"),
      el("div", { class: "hm-figs" }, N("suggested", "Suggested matches", 1), N("unmatched", "Unmatched", 1), N("dup", "Duplicates", 1), N("over", "Overpayments", 1)),
      el("h3", { class: "fin-h" }, "Records"),
      el("div", { class: "hm-figs" }, N("matched", "Matched"), N("part", "Partial payments"), N("refunds", "Refunds"), N("disputes", "Disputes", 1), N("payouts", "Stripe payouts"), N("failed", "Failed payments"), F("all", String(f.all.n), "All transactions")));
  }
  function show(v, keep) { view = v; limit = 50; openId = 0; if (!keep) { $("finSearch").value = ""; df.set(""); $("finClient").value = ""; $("finMethod").value = ""; } figs(); list(); $("finListCard").scrollIntoView({ behavior: "smooth", block: "start" }); }

  const pick = () => {
    const q = $("finSearch").value.trim().toLowerCase().replace(/^£/, ""), c = Number($("finClient").value), m = $("finMethod").value;
    return D.items.filter(t => inView(t) && df.ok(t.at) && (!c || t.client_ids.includes(c)) && (!m || t.method === m) && (!q || [t.payer, t.client, t.ref, t.ext, t.detail, t.method, (t.gross / 100).toFixed(2), t.alloc.map(a => a.number + " " + a.client).join(" "), t.suggest.map(x => x.number + " " + x.client).join(" ")].join(" ").toLowerCase().includes(q)));
  };
  function list() {
    $("finTitle").textContent = VIEWS[view][0]; $("finMethod").classList.toggle("hide", view === "due");
    $("finExport").classList.toggle("hide", !owner() || view === "due");
    if (view === "due") return due();
    const rows = pick(), sum = rows.filter(t => t.currency === "GBP").reduce((a, t) => a + t.gross, 0);
    $("finList").replaceChildren(el("p", { class: "muted", id: "finCount" }, rows.length + (rows.length === 1 ? " record" : " records") + (view === "all" || view === "fees" || view === "net" ? "" : " · " + gbp(sum))),
      rows.length ? el("div", { class: "hm-rows" }, rows.slice(0, limit).map(line)) : el("p", { class: "muted" }, D.items.length ? "Nothing here." : "The ledger is empty. It fills when Stripe or Wise is connected, or when a statement file is uploaded."),
      rows.length > limit ? el("p", {}, el("button", { class: "btn small line", type: "button", onclick: () => { limit += 100; list(); } }, "Show more")) : "");
  }
  const TONE = { Matched: "ok", "Exact match": "ok", "Arrived in Wise": "ok", Suggested: "wait", "Part payment": "wait", Overpaid: "wait", Unmatched: "bad", Duplicate: "bad", Failed: "bad", Dispute: "bad", "Payout failed": "bad" };
  const pillOf = t => el("span", { class: "fin-pill " + (TONE[t.status] || "") }, t.status);
  function line(t) {
    const on = openId === t.id;
    const btn = el("button", { type: "button", class: "hm-row fin-row", "aria-expanded": on ? "true" : "false", onclick: () => { openId = on ? 0 : t.id; list(); } },
      el("span", { class: "hm-main" }, el("b", {}, t.client || t.payer || (t.kind === "payout" ? "Payout to the bank" : t.method || "Stripe")), el("span", {}, pillOf(t), t.disputed ? el("span", { class: "fin-pill bad" }, "Disputed") : "", t.refund ? el("span", { class: "fin-pill" }, t.refund) : "", " ", t.alloc.filter(a => !a.reverses && !a.undone).map(a => a.number).join(", ") || t.ref || t.detail || "No reference"), t.why ? el("small", { class: "muted" }, t.why) : null),
      el("span", { class: "hm-when" }, el("b", {}, cash(t.gross, t.currency)), el("small", {}, when(t.at)), el("small", {}, (t.provider === "wise" ? "Wise" : t.account === "stripe-old" ? "Stripe (previous)" : "Stripe") + (t.method && t.method !== "Bank transfer" ? " · " + t.method : ""))));
    return on ? el("div", { class: "fin-open" }, btn, detail(t)) : btn;
  }
  const act = async (b, f) => { b.disabled = true; msg($("finMsg"), ""); try { const r = await f(); await load(true); if (r) msg($("finMsg"), r, true); } catch (e) { msg($("finMsg"), e.message); b.disabled = false; $("finMsg").scrollIntoView({ block: "center" }); } };
  const post = (p, body) => api("/api/admin/finance/" + p, { method: "POST", body });
  const saved = () => D.mode === "live" ? "Saved." : "Saved in the ledger. Preview: no invoice was changed and no email was sent.";

  function detail(t) {
    const kv = (k, v) => v ? el("div", {}, el("small", { class: "muted" }, k), el("span", {}, v)) : null, box = el("div", { class: "fin-detail" });
    box.append(el("div", { class: "fin-kv" }, kv("Paid", cash(t.gross, t.currency)), kv("Card fee paid by the client", t.surcharge ? gbp(t.surcharge) : ""), kv("Processing fee", t.fee == null ? "Not known" : cash(t.fee, t.currency)), kv("Net", t.net == null ? "" : cash(t.net, t.currency)), kv("Payer", t.payer), kv("Reference", t.ref), kv("Date", when(t.at)), kv("Transaction ID", t.ext), kv("Refund", t.refund ? t.refund + " " + gbp(t.refunded) : ""), kv("Dispute", t.disputed), kv("Details", t.detail && !t.detail.startsWith("pi_") ? t.detail : "")));
    if (t.twin) box.append(el("p", {}, "It looks like a payment that is already in the ledger. Is it a second, separate payment?"), el("p", {}, el("button", { class: "btn small", type: "button", onclick: ev => act(ev.currentTarget, async () => { await post("not-twin", { tx: t.id }); return "Marked as a separate payment."; }) }, "Yes, two payments")));
    // confirmed so far
    if (t.alloc.length) box.append(el("h4", {}, "Matches"), el("ul", { class: "fin-hist" }, t.alloc.map(a => el("li", { class: a.undone || a.reverses ? "off" : "" }, el("span", {}, el("b", {}, gbp(a.pence)), " " + (a.reverses ? "Reversal of " : "") + a.number + " · " + a.client, el("small", { class: "muted" }, " " + who(a.by) + ", " + when(a.at) + (a.reason ? " · " + a.reason : ""))), !a.reverses && !a.undone && owner() ? undo({ entry: a.id }) : ""))));
    if (t.payout) box.append(el("p", {}, "Linked to Stripe payout " + t.payout.ext + " by " + who(t.payout.by) + ". ", owner() ? undo({ link: t.payout.link }) : ""));
    // payout link
    if (!t.payout && t.payouts.length) box.append(el("h4", {}, "Stripe payout"), el("div", {}, t.payouts.map(p => el("p", { class: "row fin-sg" }, el("span", {}, p.ext + " · " + when(p.at) + (p.sure ? " · number agrees" : "")), el("button", { class: "btn small gold", type: "button", onclick: ev => act(ev.currentTarget, async () => { await post("link", { tx: t.id, payout: p.id }); return "Linked as a transfer. It is not income."; }) }, "This is the payout")))));
    // matching
    if (t.kind === "payment" && t.state === "succeeded" && t.currency === "GBP" && t.left > 0 && !t.views.includes("payouts")) {
      if (t.suggest.length) box.append(el("h4", {}, t.exact ? "Exact match" : "Suggestions"), el("div", {}, t.suggest.map(x => el("p", { class: "row fin-sg" }, el("span", {}, el("b", {}, x.number), " " + x.client + " · " + gbp(x.pence), el("small", { class: "muted" }, " " + x.why)), el("button", { class: "btn small gold", type: "button", onclick: ev => act(ev.currentTarget, async () => { await post("match", { tx: t.id, parts: [{ invoice_id: x.invoice_id, pence: x.pence }] }); return saved(); }) }, "Confirm " + gbp(x.pence))))));
      box.append(byHand(t));
    }
    const nt = el("input", { placeholder: "Internal note", "aria-label": "Internal note", maxlength: 1000 });
    box.append(el("h4", {}, "Notes"), t.notes.length ? el("ul", { class: "fin-hist" }, t.notes.map(n => el("li", {}, el("span", {}, n.text, el("small", { class: "muted" }, " " + who(n.by) + ", " + when(n.at)))))) : "", el("p", { class: "row fin-hand" }, nt, el("button", { class: "btn small line", type: "button", onclick: ev => act(ev.currentTarget, async () => { await post("note", { tx: t.id, text: nt.value }); return "Note saved."; }) }, "Add note")));
    return box;
  }
  function undo(what) {
    const s = el("span", {}), b = el("button", { class: "linkbtn", type: "button", onclick: () => { const r = el("input", { placeholder: "Reason", "aria-label": "Reason for the reversal", maxlength: 300 }); s.replaceChildren(r, el("button", { class: "btn small line", type: "button", onclick: ev => act(ev.currentTarget, async () => { await post("reverse", { ...what, reason: r.value }); return "Reversed. The first entry stays on record."; }) }, "Reverse")); r.focus(); } }, "Reverse"); s.className = "fin-undo"; s.append(b); return s;
  }
  // one payment over one or more invoices
  function byHand(t) {
    const open = D.invoices.filter(i => i.status !== "cancelled" && i.got < i.pence), lines = el("div", {}), left = el("small", { class: "muted" });
    const add = () => {
      const sel = el("select", { "aria-label": "Invoice" }, el("option", { value: "" }, "Choose an invoice"), open.map(i => el("option", { value: i.id }, i.number + " · " + i.client + " · " + gbp(i.pence - i.got) + (i.status === "paid" ? " (already marked paid)" : " open")))), am = el("input", { inputmode: "decimal", "aria-label": "Amount in pounds", placeholder: "£", style: "max-width:110px" });
      sel.addEventListener("change", () => { const i = open.find(x => x.id === Number(sel.value)); if (i) am.value = (Math.min(i.pence - i.got, Math.max(0, t.left - total(am))) / 100).toFixed(2); count(); }); am.addEventListener("input", count);
      lines.append(el("p", { class: "row fin-hand fin-part" }, sel, am));
    };
    const parts = () => [...lines.querySelectorAll(".fin-part")].map(p => ({ invoice_id: Number(p.querySelector("select").value), pence: Math.round(Number(p.querySelector("input").value.replace(/[£,\s]/g, "")) * 100), el: p.querySelector("input") }));
    const total = not => parts().filter(p => p.el !== not).reduce((a, p) => a + (p.pence || 0), 0), count = () => { left.textContent = gbp(t.left - total()) + " left to match"; };
    add(); count();
    return el("details", { class: "fin-more" }, el("summary", {}, "Match by hand"), lines, el("p", { class: "row" }, el("button", { class: "linkbtn", type: "button", onclick: add }, "+ Another invoice"), left), el("p", {}, el("button", { class: "btn small", type: "button", onclick: ev => act(ev.currentTarget, async () => { const p = parts().filter(x => x.invoice_id); await post("match", { tx: t.id, parts: p.map(({ invoice_id, pence }) => ({ invoice_id, pence })) }); return saved(); }) }, "Save match")));
  }
  const owed = i => D.mode === "live" ? Math.max(0, i.pence - i.got) : i.pence;
  function due() {
    const q = $("finSearch").value.trim().toLowerCase(), c = Number($("finClient").value), rows = D.invoices.filter(i => i.status === "unpaid" && df.ok(i.at) && (!c || i.client_id === c) && (!q || [i.number, i.client, i.service, (i.pence / 100).toFixed(2)].join(" ").toLowerCase().includes(q))).sort((a, b) => String(b.at).localeCompare(String(a.at)));
    $("finList").replaceChildren(el("p", { class: "muted", id: "finCount" }, rows.length + (rows.length === 1 ? " record" : " records") + " · " + gbp(rows.reduce((a, i) => a + owed(i), 0))),
      rows.length ? el("div", { class: "hm-rows" }, rows.map(i => el("button", { type: "button", class: "hm-row", onclick: () => window.NGAdmin && window.NGAdmin.open(i.client_id, "billing") }, el("span", { class: "hm-main" }, el("b", {}, i.client_no ? el("span", { class: "cno" }, "#" + i.client_no) : null, i.client), el("span", {}, i.number + " · " + i.service), i.said ? el("small", {}, el("span", { class: "fin-pill wait" }, "Client says paid"), " " + when(i.said) + ". Not confirmed by the bank.") : null), el("span", { class: "hm-when" }, el("b", {}, gbp(owed(i))), i.got ? el("small", {}, gbp(i.got) + (D.mode === "live" ? " received" : " matched in preview")) : null, el("small", {}, when(i.at)))))) : el("p", { class: "muted" }, "No unpaid invoice."));
  }

  // ---------- connections ----------
  function sync() {
    const box = $("finSync"), kids = [];
    for (const s of D.sync) {
      const L = s.last, state = !s.ready ? "Not connected" : !L ? "Ready, not read yet" : L.ok ? "Last read " + when(L.okAt) : "Last try failed " + when(L.at);
      kids.push(el("div", { class: "fin-sync" }, el("div", {}, el("b", {}, s.name), el("span", { class: "fin-pill " + (!s.ready ? "wait" : L && !L.ok ? "bad" : "ok") }, state)), el("small", { class: "muted" }, !s.ready ? s.why : L && !L.ok ? L.error + (L.okAt ? " Last good read: " + when(L.okAt) + "." : "") : s.refs && s.refs.deposits ? s.refs.withRef + " of " + s.refs.deposits + " deposits carried an invoice number" : s.once ? "Read once, for history" : "Read every hour"),
        owner() && s.ready && !(s.once && s.done) ? el("p", {}, el("button", { class: "btn small line", type: "button", onclick: ev => act(ev.currentTarget, async () => { const r = await post("sync/" + s.key, {}); return r.added + " new transactions, " + r.seen + " read." + (r.more ? " There is more: press again." : ""); }) }, s.once ? "Read history" : "Sync now")) : ""));
    }
    if (owner()) {
      const f = el("input", { type: "file", accept: ".csv,text/csv", "aria-label": "Wise statement (CSV)" }), out = el("div", {});
      const send = async ok => { const fd = new FormData(); if (!f.files[0]) return; fd.append("file", f.files[0]); if (ok) fd.append("confirm", "1"); out.replaceChildren(el("p", { class: "muted" }, "Reading the file…"));
        try { const r = await api("/api/admin/finance/import", { method: "POST", body: fd }); if (r.ok) { await load(true); msg($("finMsg"), r.added + " payments added, " + r.known + " were already known.", true); return; }
          out.replaceChildren(el("p", {}, r.incoming + " incoming payments, " + gbp(r.total) + ", " + when(r.from) + " to " + when(r.to) + ". " + r.withRef + " with an invoice number. " + r.out + " other lines are left out."), el("p", {}, el("button", { class: "btn small gold", type: "button", onclick: ev => { ev.currentTarget.disabled = true; send(true); } }, "Add to the ledger")));
        } catch (e) { msg(out, e.message); } };
      f.addEventListener("change", () => send(false));
      kids.push(el("div", { class: "fin-sync" }, el("div", {}, el("b", {}, "Wise statement file (CSV)")), el("small", { class: "muted" }, D.imports.length ? "Last file: " + D.imports[0].name + ", " + when(D.imports[0].at) : "Brings the client's reference. The file is checked first; nothing is added until you confirm."), f, out));
      const auto = el("input", { type: "checkbox", checked: D.auto, id: "finAuto" }), ro = el("input", { type: "checkbox", checked: D.wiseReadOnly, id: "finRO" });
      const put = (k, i) => act(i, async () => { await api("/api/admin/finance/settings", { method: "PUT", body: { [k]: i.checked } }); return "Setting saved."; });
      auto.addEventListener("change", () => put("auto", auto)); ro.addEventListener("change", () => put("wise_readonly", ro));
      kids.push(el("div", { class: "fin-sync" }, el("b", {}, "Settings"), el("label", { class: "fin-check" }, auto, el("span", {}, "Match exact payments automatically", el("small", { class: "muted" }, "Invoice number, pounds, full open amount and one unpaid invoice must all agree." + (D.mode === "preview" ? " In preview this stays in the ledger only." : "")))), el("label", { class: "fin-check" }, ro, el("span", {}, "I created the Wise token as Read only", el("small", { class: "muted" }, "Wise is not read until you confirm this.")))));
    }
    box.replaceChildren(...kids);
  }
  async function cmp() {
    const box = $("finCompare"); box.replaceChildren(el("p", { class: "muted" }, "Loading…"));
    try {
      const c = await api("/api/admin/finance/compare");
      box.replaceChildren(el("p", {}, el("b", {}, c.paid.matched + " of " + c.paid.n), " paid invoices (" + gbp(c.paid.p) + ") are matched to money received. " + c.unpaid.n + " unpaid (" + gbp(c.unpaid.p) + ")."),
        el("div", { class: "fin-kv" }, Object.entries(c.by).map(([k, v]) => el("div", {}, el("small", { class: "muted" }, k), el("span", {}, v.matched + " of " + v.n + " · " + gbp(v.p))))),
        c.items.length ? el("div", { class: "hm-rows fin-cmp" }, c.items.map(i => el("button", { type: "button", class: "hm-row", onclick: () => window.NGAdmin && window.NGAdmin.open(i.client_id, "billing") }, el("span", { class: "hm-main" }, el("b", {}, i.number + " · " + i.client), el("span", {}, i.what), el("small", { class: "muted" }, i.method)), el("span", { class: "hm-when" }, el("b", {}, gbp(i.pence)), el("small", {}, when(i.paid_at)))))) : el("p", { class: "td-clear" }, "No difference."),
        el("p", { class: "muted" }, "This list only reports. It changes no invoice."));
    } catch (e) { box.replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  async function load(quiet) {
    if (!quiet) msg($("finMsg"), "");
    try {
      D = await api("/api/admin/finance");
      $("finTop").replaceChildren(D.mode === "preview" ? el("p", { class: "fin-banner" }, el("b", {}, "Preview mode. "), "Matches are saved in the ledger only. No invoice changes and no client gets an email.") : "");
      const cl = [...new Map(D.invoices.map(i => [i.client_id, i.client])).entries()].sort((a, b) => a[1].localeCompare(b[1])), c = $("finClient").value, m = $("finMethod").value;
      $("finClient").replaceChildren(el("option", { value: "" }, "All clients"), ...cl.map(([id, n]) => el("option", { value: id }, n))); $("finClient").value = c;
      $("finMethod").replaceChildren(el("option", { value: "" }, "All methods"), ...[...new Set(D.items.map(t => t.method).filter(Boolean))].sort().map(x => el("option", { value: x }, x))); $("finMethod").value = m;
      figs(); list(); sync(); cmp();
    } catch (e) { $("finFigs").replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  let t; $("finSearch").addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => D && list(), 200); });
  $("finClient").addEventListener("change", () => D && list()); $("finMethod").addEventListener("change", () => D && list());
  $("finRefresh").addEventListener("click", () => load());
  $("finExport").addEventListener("click", async ev => {
    const b = ev.currentTarget; b.disabled = true;
    try { const r = await fetch("/api/admin/finance/export", { method: "POST", headers: { "x-portal": "1", "content-type": "application/json" }, credentials: "same-origin", body: JSON.stringify({ ids: pick().map(x => x.id) }) }); if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || "The file could not be made."); const u = URL.createObjectURL(await r.blob()), a = el("a", { href: u, download: "NextGen transactions.csv" }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 5000); } catch (e) { msg($("finMsg"), e.message); }
    b.disabled = false;
  });
  document.querySelector('[data-tab="tFinance"]').addEventListener("click", () => load());
})();
