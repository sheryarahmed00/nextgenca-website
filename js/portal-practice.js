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
    const from = Math.max(0, m.months.findIndex(x => x.pence)), months = m.months.slice(Math.min(from, 6)); // no long run of empty months
    const max = Math.max(1, ...months.map(x => x.pence));
    const bars = el("div", { class: "rp-bars" }, months.map(x => {
      const nm = new Date(x.month + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
      return el("div", { class: "rp-bar", title: nm + " " + x.month.slice(0, 4) + ": " + gbp(x.pence) + ", " + x.n + " payments" },
        el("small", {}, x.pence ? short(x.pence) : ""), el("i", { style: "height:" + (x.pence ? Math.max(3, Math.round(130 * x.pence / max)) : 0) + "px" }), el("span", {}, nm));
    }));
    // by service: each line opens to the clients and work behind it; the service can be corrected there
    const open = money.open || (money.open = new Set());
    const part = x => { const sel = el("select", { "aria-label": "Service of " + x.number + ", " + x.client, onchange: async () => { sel.disabled = true; try { await api("/api/admin/reports/service/" + x.invoice_id, { method: "PUT", body: { line: x.line, group: sel.value } }); await loadReports(); } catch (e) { alert(e.message); sel.disabled = false; } } }, m.groups.map(g => el("option", { value: g, selected: g === x.group }, g)));
      return el("div", { class: "rp-part" }, el("div", {}, x.client_no ? el("span", { class: "cno" }, "#" + x.client_no) : null, el("b", {}, x.client), el("small", {}, x.label), el("small", { class: "muted" }, x.number + " · " + date(x.at) + (x.title && x.label !== x.title ? " · order: " + x.title : ""))), el("b", {}, gbp(x.pence)), sel); };
    const services = el("div", { class: "rp-serv" }, el("h3", {}, "By service"), el("p", { class: "muted" }, "Worked out from what each order includes, not from its title. An order with several priced lines is split between services. Open a service to see the clients; change the service there if it is wrong."),
      ...m.services.map(x => { const d = el("details", { open: open.has(x.name) }, el("summary", {}, el("span", {}, x.name, el("small", { class: "muted" }, " " + x.clients + " client" + (x.clients === 1 ? "" : "s"))), el("b", {}, short(x.pence) + " · " + Math.round(100 * x.pence / (m.total || 1)) + "%"), el("em", { style: "width:" + Math.max(1, Math.round(100 * x.pence / (m.services[0].pence || 1))) + "%" })), ...x.items.map(part)); d.addEventListener("toggle", () => { if (d.open) open.add(x.name); else open.delete(x.name); }); return d; }));
    const clients = el("div", {}, el("h3", {}, "Top clients"), el("ul", { class: "rp-list" }, m.clients.map(x => el("li", {}, el("span", {}, x.client_no ? el("span", { class: "cno" }, "#" + x.client_no) : null, x.name, el("small", { class: "muted", style: "display:block" }, x.services.map(s => s.name + " " + short(s.pence)).join(" · "))), el("b", {}, short(x.pence))))));
    const list = (title, rows, unit) => el("div", {}, el("h3", {}, title), rows.length ? el("ul", { class: "rp-list" }, rows.slice(0, 10).map(x => el("li", {},
      el("span", {}, x.name, el("small", { class: "muted" }, " " + (unit === "clients" ? x.clients + " client" + (x.clients === 1 ? "" : "s") : x.n + " payment" + (x.n === 1 ? "" : "s")))),
      el("b", {}, short(x.pence)), el("em", { style: "width:" + Math.max(1, Math.round(100 * x.pence / (rows[0].pence || 1))) + "%" })))) : el("p", { class: "muted" }, "Nothing yet."));
    $("moneyBox").replaceChildren(el("p", {}, el("b", { class: "rp-total" }, gbp(m.total)), " received in the last 12 months"), bars,
      services, el("div", { class: "rp-cols" }, clients, list("Where clients came from", m.sources, "clients")));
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
