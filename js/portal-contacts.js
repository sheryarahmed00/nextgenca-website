// Admin portal: Contacts tab — one address book of everyone we have a name, email or number for.
(function () {
  const { api, el, msg, date, table } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("contactBox")) return;
  const TYPES = ["All", "Client", "Enquiry", "Partner applicant", "Partner", "Associate", "Saved"];
  let items = [], tab = "All", loaded = false;

  async function load() {
    try { items = (await api("/api/admin/contacts")).items; loaded = true; show(); }
    catch (e) { $("contactBox").replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  function filtered() {
    const q = $("contactSearch").value.trim().toLowerCase(), qd = q.replace(/\D/g, "");
    return items.filter(x => (tab === "All" || x.types.includes(tab)) &&
      (!q || (x.name || "").toLowerCase().includes(q) || (x.email || "").includes(q) || (x.company || "").toLowerCase().includes(q) || (qd.length > 2 && (x.phone || "").replace(/\D/g, "").includes(qd))));
  }
  function show() {
    $("contactTabs").replaceChildren(...TYPES.map(t => el("button", { type: "button", class: "btn small" + (t === tab ? "" : " line"), style: "margin:0 6px 6px 0",
      onclick: () => { tab = t; show(); } }, (t === "Saved" ? "Saved by hand" : t) + " (" + (t === "All" ? items.length : items.filter(x => x.types.includes(t)).length) + ")")));
    const rows = filtered();
    $("contactBox").replaceChildren(table([
      ["Name", x => el("span", {}, el("b", {}, x.name || "—"), x.company ? el("div", { class: "muted" }, x.company) : "", x.note ? el("div", { class: "muted" }, x.note) : "")],
      ["Email", x => x.email ? el("a", { href: "mailto:" + x.email }, x.email) : ""],
      ["Phone", x => x.phone ? el("a", { href: "tel:" + x.phone.replace(/[^\d+]/g, "") }, x.phone) : ""],
      ["Type", x => el("span", {}, x.types.map(t => el("span", { class: "pill", style: "margin:0 4px 4px 0;display:inline-block" }, t === "Saved" ? "Saved" : t)), x.status ? el("div", { class: "muted" }, "Enquiry: " + x.status) : "")],
      ["Added", x => date(x.last_at)],
      ["", x => el("span", { class: "row", style: "gap:6px;flex-wrap:nowrap" },
        x.client_id ? el("button", { class: "btn small", type: "button", onclick: () => window.ngOpenClient && window.ngOpenClient(x.client_id) }, "Open client") : "",
        x.contact_id ? el("button", { class: "btn line small", type: "button", onclick: () => form(x) }, "Edit") : "",
        x.contact_id ? el("button", { class: "btn danger small", type: "button", onclick: async () => {
          if (!confirm("Delete the saved contact " + (x.name || x.email) + "?")) return;
          try { await api("/api/admin/contacts/" + x.contact_id, { method: "DELETE" }); load(); } catch (e) { alert(e.message); }
        } }, "Delete") : "")],
    ], rows, "No contacts found."));
  }
  function form(x) {
    const box = $("contactForm"), m = el("div", { class: "m", role: "status" });
    const inp = (n, l, v, a) => el("div", {}, el("label", {}, l), el("input", Object.assign({ name: n, value: v || "" }, a || {})));
    const f = el("form", { novalidate: true, class: "card", style: "background:#faf8f3;margin:12px 0" },
      el("h3", { style: "margin-top:0" }, x ? "Edit contact" : "Add contact"),
      el("div", { class: "grid2" }, inp("name", "Name *", x && x.name), inp("email", "Email", x && x.email, { type: "email" }), inp("phone", "Phone", x && x.phone, { inputmode: "tel" }), inp("company", "Company", x && x.company)),
      el("label", {}, "Note"), el("input", { name: "note", value: x ? x.note || "" : "", placeholder: "e.g. met at networking event, wants VAT help" }),
      el("p", { class: "row", style: "margin-top:10px;gap:8px" }, el("button", { class: "btn gold", type: "submit" }, "Save contact"),
        el("button", { class: "btn line", type: "button", onclick: () => box.classList.add("hide") }, "Close")), m);
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); msg(m, "");
      try { await api("/api/admin/contacts" + (x ? "/" + x.contact_id : ""), { method: x ? "PUT" : "POST", body: Object.fromEntries(new FormData(f)) }); box.classList.add("hide"); load(); }
      catch (e) { msg(m, e.message); }
    });
    box.replaceChildren(f); box.classList.remove("hide"); f.querySelector("input").focus();
  }
  function csv() {
    const q = v => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const lines = [["Name", "Email", "Phone", "Company", "Type", "Note"].map(q).join(",")]
      .concat(filtered().map(x => [x.name, x.email, x.phone, x.company, x.types.join(" / "), x.note].map(q).join(",")));
    const a = el("a", { href: URL.createObjectURL(new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv" })), download: "nextgen-contacts.csv" });
    document.body.append(a); a.click(); a.remove();
  }
  let t;
  $("contactSearch").addEventListener("input", () => { clearTimeout(t); t = setTimeout(show, 200); });
  $("contactAdd").addEventListener("click", () => form(null));
  $("contactCsv").addEventListener("click", csv);
  document.querySelector('[data-tab="tContacts"]').addEventListener("click", () => load());
  document.addEventListener("admin-refresh", () => { if (loaded) load(); });
})();
