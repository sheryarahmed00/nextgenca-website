// Admin: Reports tab (money in, Making Tax Digital list), the tax bill card in a client's Work tab,
// and "What is this?" (AI) for files a client uploaded.
(function () {
  const { api, el, date } = window.P;
  const $ = id => document.getElementById(id);
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const short = p => "£" + Math.round(p / 100).toLocaleString("en-GB");

  // ---------- reports ----------
  async function loadReports() {
    if (!$("moneyBox")) return;
    let r; try { r = await api("/api/admin/reports"); } catch (e) { $("moneyBox").replaceChildren(el("p", { class: "msg err" }, e.message)); return; }
    money(r.money); mtd(r.mtd);
  }
  function money(m) {
    const many = (n, w) => n + " " + w + (n === 1 ? "" : "s"), pct = p => { const v = 100 * p / (m.total || 1); return v && v < 1 ? "<1%" : Math.round(v) + "%"; };
    const bar = (p, max) => el("span", { class: "rt-bar", "aria-hidden": "true" }, el("i", { style: "width:" + Math.max(1, Math.round(100 * p / (max || 1))) + "%" }));
    const no = n => n ? el("span", { class: "cno" }, "#" + n) : null;
    const head = (cls, ...c) => el("div", { class: "rt-row rt-head " + cls }, ...c.map((t, i) => el("span", { class: i ? "rt-n" : "" }, t)));
    // figures at the top
    const first = m.months.findIndex(x => x.pence), months = first < 0 ? [] : m.months.slice(first), now = m.months[m.months.length - 1], last = m.months[m.months.length - 2], orders = m.months.reduce((t, x) => t + x.n, 0);
    const mon = (x, y) => new Date(x.month + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "long", year: y ? "numeric" : undefined, timeZone: "UTC" });
    const kpi = (n, label, sub) => el("div", { class: "rp-kpi" }, el("span", {}, label), el("b", {}, n), el("small", {}, sub));
    const kpis = el("div", { class: "rp-kpis" }, kpi(short(m.total), "Total received", "last 12 months"), kpi(short(now.pence), mon(now), last && last.pence ? short(last.pence) + " in " + mon(last) : many(now.n, "payment")),
      kpi(String(orders), "Paid orders", "last 12 months"), kpi(orders ? short(m.total / orders) : "£0", "Average order", "per payment"));
    const top = Math.max(1, ...months.map(x => x.pence));
    const byMonth = el("section", {}, el("h3", {}, "By month"), head("rt-4", "Month", "Payments", "", "Received"), ...months.slice().reverse().map(x => el("div", { class: "rt-row rt-4" }, el("span", {}, mon(x, true)), el("span", { class: "rt-n rt-m" }, String(x.n)), bar(x.pence, top), el("b", { class: "rt-n" }, short(x.pence)))));
    // by service: each line opens to the clients and work behind it; the service can be corrected there
    const open = money.open || (money.open = new Set());
    const part = x => { const sel = el("select", { "aria-label": "Service of " + x.number + ", " + x.client, onchange: async () => { sel.disabled = true; try { await api("/api/admin/reports/service/" + x.invoice_id, { method: "PUT", body: { line: x.line, group: sel.value } }); await loadReports(); } catch (e) { alert(e.message); sel.disabled = false; } } }, m.groups.map(g => el("option", { value: g, selected: g === x.group }, g)));
      return el("div", { class: "rp-part" }, el("div", { class: "rp-who" }, el("b", {}, no(x.client_no), x.client), el("span", {}, x.label), el("small", {}, x.number + " · " + date(x.at))), sel, el("b", { class: "rt-n" }, gbp(x.pence))); };
    const services = el("section", { class: "rp-serv" }, el("h3", {}, "By service"), head("rt-6", "Service", "Clients", "Orders", "", "Share", "Revenue"),
      ...m.services.map(x => { const d = el("details", { open: open.has(x.name) }, el("summary", { class: "rt-row rt-6" }, el("span", { class: "rt-name" }, x.name), el("span", { class: "rt-n rt-m" }, String(x.clients)), el("span", { class: "rt-n rt-m" }, String(x.n)), bar(x.pence, m.services[0].pence), el("span", { class: "rt-n rt-share" }, pct(x.pence)), el("b", { class: "rt-n" }, short(x.pence))),
        el("div", { class: "rp-parts" }, ...x.items.map(part))); d.addEventListener("toggle", () => { if (d.open) open.add(x.name); else open.delete(x.name); }); return d; }),
      el("div", { class: "rt-row rt-6 rt-total" }, el("span", {}, "Total"), el("span", { class: "rt-m" }), el("span", { class: "rt-m" }), el("span", { class: "rt-bar" }), el("span", { class: "rt-n rt-share" }, "100%"), el("b", { class: "rt-n" }, short(m.total))),
      el("p", { class: "rp-note" }, "Based on what each order includes, not its title. Open a service to see its clients or to move an order to another service."));
    const clients = el("section", {}, el("h3", {}, "Top clients"), head("rt-3", "Client", "Services", "Revenue"), ...m.clients.map(x => el("div", { class: "rt-row rt-3" }, el("b", { class: "rp-cl" }, no(x.client_no), x.name),
      el("span", { class: "rp-tags" }, x.services.map(v => el("span", {}, v.name, x.services.length > 1 ? el("b", {}, " " + short(v.pence)) : ""))), el("b", { class: "rt-n" }, short(x.pence)))));
    const sources = el("section", {}, el("h3", {}, "Where clients came from"), head("rt-4", "Source", "Clients", "", "Revenue"), ...m.sources.map(x => el("div", { class: "rt-row rt-4" }, el("span", {}, x.name), el("span", { class: "rt-n rt-m" }, String(x.clients)), bar(x.pence, m.sources[0].pence), el("b", { class: "rt-n" }, short(x.pence)))));
    $("moneyBox").replaceChildren(...(m.total ? [kpis, el("div", { class: "rp-two" }, byMonth, sources), services, clients] : [el("p", { class: "muted" }, "No payments in the last 12 months.")]));
  }
  const MTD = { now: ["Must be on MTD now", "red"], soon: ["Must join", "amber"], ask: ["Income not filled in", "none"], no: ["Below the limit so far", "green"] };
  function mtd(d) {
    const cell = (x, y) => {
      const i = el("input", { inputmode: "decimal", placeholder: "£", value: x.income[y] != null ? String(x.income[y] / 100) : "", "aria-label": x.name + " income " + y + "/" + String(y + 1).slice(2) });
      i.addEventListener("change", async () => { i.disabled = true; try { await api("/api/admin/mtd", { method: "PUT", body: { client_id: x.client_id, year: y, income: i.value } }); await loadReports(); } catch (e) { alert(e.message); i.disabled = false; } });
      return el("label", { class: "mt-in" }, el("small", {}, y + "/" + String(y + 1).slice(2)), i);
    };
    $("mtdBox").replaceChildren(d.items.length ? el("div", {}, d.items.map(x => el("div", { class: "nx-row" },
      el("div", { class: "nx-main" }, el("b", {}, x.client_no ? el("span", { class: "cno" }, "#" + x.client_no) : null, x.name),
        el("div", {}, el("i", { class: "hl-dot " + MTD[x.status][1] }), MTD[x.status][0] + (x.status === "soon" ? " from " + date(x.start) : x.status === "now" ? " (since " + date(x.start) + ")" : ""))),
      el("div", { class: "mt-ins" }, [2024, 2025].map(y => cell(x, y))),
      el("div", { class: "nx-act" }, ["now", "soon"].includes(x.status) ? el("button", { class: "btn small gold", type: "button", onclick: () => window.ngPrefillQuote({ name: x.name, email: x.email, company: x.company, phone: x.phone, service: "Making Tax Digital" }) }, "Prepare quote") : null,
        el("button", { class: "btn small line", type: "button", onclick: () => window.ngOpenClient(x.client_id) }, "Open client"))))) : el("p", { class: "muted" }, "No Self Assessment clients yet."));
  }

  // ---------- tax bill, in the client's Work tab ----------
  function taxCard(clientId) {
    const box = el("div"), m = el("div", { role: "status" });
    const y = new Date().getMonth() === 0 ? new Date().getFullYear() : new Date().getFullYear() + 1;
    const f = el("form", { novalidate: true }, el("div", { class: "grid2" },
      el("div", {}, el("label", {}, "Tax"), el("select", { name: "kind" }, [["sa", "Self Assessment"], ["ct", "Corporation tax"], ["vat", "VAT"], ["other", "Other HMRC payment"]].map(([k, l]) => el("option", { value: k }, l)))),
      el("div", {}, el("label", {}, "What the client sees"), el("input", { name: "label", maxlength: 100, placeholder: "e.g. Self Assessment 2025/26" })),
      el("div", {}, el("label", {}, "Amount (£)"), el("input", { name: "amount", inputmode: "decimal", placeholder: "1240.50" })),
      el("div", {}, el("label", {}, "Due date"), el("input", { name: "due_date", type: "date", value: y + "-01-31" }))),
      el("p", { style: "margin-top:12px" }, el("button", { class: "btn small", type: "submit" }, "Show it to the client")), m);
    const load = async () => {
      let r; try { r = await api("/api/admin/clients/" + clientId + "/tax-bills"); } catch (e) { return; }
      box.replaceChildren(...r.items.map(b => el("div", { class: "nx-row" }, el("div", { class: "nx-main" }, el("b", {}, gbp(b.amount_pence) + " · " + b.label), el("div", { class: "muted" }, "Due " + date(b.due_date) + (b.client_paid_at ? " · client says paid " + date(b.client_paid_at) : ""))),
        el("button", { class: "btn small line", type: "button", onclick: async () => { if (!confirm("Remove this from the client's portal?")) return; await api("/api/admin/tax-bills/" + b.id, { method: "DELETE" }); load(); } }, "Remove"))));
    };
    f.addEventListener("submit", async ev => { ev.preventDefault(); window.P.msg(m, "");
      try { await api("/api/admin/clients/" + clientId + "/tax-bills", { method: "POST", body: Object.fromEntries(new FormData(f)) }); f.elements.amount.value = ""; window.P.msg(m, "The client now sees this in their portal. No email was sent.", true); load(); } catch (e) { window.P.msg(m, e.message); } });
    load();
    return el("div", { class: "card" }, el("h2", {}, "Tax to pay HMRC"), el("p", { class: "muted" }, "Shows the client how much to pay, by when, and the GOV.UK link. For payments on account, add 31 January and 31 July as two bills."), box, f);
  }

  // ---------- AI: what is this file ----------
  const SKIP = /passport|driving\s*licen[cs]e|\bbrp\b|residence permit|e-?visa|\bvisa\b|id card|identity|proof of (id|address)|photo id/i;
  let reads = null, readsFor = 0, on = true;
  const getReads = id => { if (readsFor !== id || !reads) { readsFor = id; reads = api("/api/admin/clients/" + id + "/doc-reads").then(r => { on = r.on; return new Map(r.items.map(x => [x.document_id, x])); }).catch(() => new Map()); } return reads; };
  function docHint(clientId, x) {
    if (x.uploaded_by === "firm" || /^kyc|payment_proof/.test(x.category || "") || SKIP.test(x.title + " " + x.filename) || !/\.(pdf|jpe?g|png|webp|csv|xlsx|docx)$/i.test(x.filename)) return null;
    const box = el("div", { class: "doc-hint" });
    const draw = r => {
      if (r && r.status === "ok") box.replaceChildren(el("span", {}, "✨ Looks like: ", el("b", {}, r.kind + (r.tax_year ? ", " + r.tax_year : ""))),
        r.item_id ? el("button", { class: "btn small line", type: "button", onclick: async ev => { ev.currentTarget.disabled = true; try { await api("/api/admin/documents/" + x.id + "/match", { method: "POST", body: { item_id: r.item_id } }); reads = null; draw(Object.assign({}, r, { item_id: null })); box.append(el("small", {}, " Ticked.")); } catch (e) { alert(e.message); } } }, "Tick “" + r.item_label + "”") : "");
      else if (on) box.replaceChildren(el("button", { class: "btn small line", type: "button", onclick: async ev => {
        const b = ev.currentTarget; b.disabled = true; b.textContent = "Reading…";
        try { await api("/api/admin/documents/" + x.id + "/read", { method: "POST", body: {} }); reads = null; draw((await getReads(clientId)).get(x.id)); } catch (e) { b.textContent = e.message; }
      } }, "✨ What is this?"));
    };
    getReads(clientId).then(m => draw(m.get(x.id)));
    return box;
  }
  window.NGPractice = { taxCard, docHint, forget: () => { reads = null; } };
  const tab = document.querySelector('[data-tab="tReports"]'); if (tab) tab.addEventListener("click", loadReports);
})();
