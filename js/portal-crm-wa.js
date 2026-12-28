// CRM: update from WhatsApp. Choose a screenshot of the chat list, look at what was read, press Add. Nothing is saved before that.
(function () {
  const P = window.P, { api, msg, when } = P, el = (t, a, ...k) => P.el(t, a, ...k.flat(9));
  // phone screenshots are tall: cut them into overlapping pieces so the small text stays readable
  async function pieces(file) {
    const b = await createImageBitmap(file), out = [], h = Math.min(b.height, Math.round(b.width * 1.15)), n = b.height > h * 1.15 ? Math.ceil((b.height - h * 0.14) / (h * 0.86)) : 1, step = n > 1 ? (b.height - h) / (n - 1) : 0;
    for (let i = 0; i < Math.min(n, 4); i++) { const ph = n > 1 ? h : b.height, k = Math.min(1, 1200 / Math.max(b.width, ph)), c = document.createElement("canvas"); c.width = Math.round(b.width * k); c.height = Math.round(ph * k); c.getContext("2d").drawImage(b, 0, Math.round(step * i), b.width, ph, 0, 0, c.width, c.height); out.push(c.toDataURL("image/jpeg", 0.86)); }
    return out;
  }
  P.crmWhatsApp = (root, C) => {
    const box = el("div", {}), out = el("div", { role: "status" }), file = el("input", { type: "file", accept: "image/*", multiple: true, class: "hide", "aria-label": "WhatsApp screenshot" }), pick = C.btn("Choose a screenshot", () => file.click(), "gold");
    async function read(files) {
      files = [...files].filter(f => /^image\//.test(f.type)).slice(0, 3); if (!files.length) return msg(out, "Choose a picture."); pick.disabled = true; out.replaceChildren(el("p", { class: "muted" }, "Reading the screenshot. This takes about half a minute…")); box.replaceChildren();
      try { const imgs = []; for (const f of files) imgs.push(...await pieces(f)); const r = await api("/api/admin/crm/whatsapp", { method: "POST", body: { images: imgs.slice(0, 8) } }); out.replaceChildren(); show(r); } catch (e) { msg(out, e.message || "This picture could not be opened."); }
      pick.disabled = false; file.value = "";
    }
    file.addEventListener("change", () => read(file.files));
    root.addEventListener("paste", e => { const f = [...(e.clipboardData ? e.clipboardData.files : [])]; if (f.length) { e.preventDefault(); read(f); } });
    function show(r) {
      const use = r.items.filter(x => ["new", "lead"].includes(x.is)), rest = r.items.filter(x => !["new", "lead"].includes(x.is));
      if (!r.items.length) return box.replaceChildren(el("p", { class: "msg err" }, "No chats could be read. Take the screenshot in WhatsApp on the Chats page and try again."));
      const rows = use.map(x => { const on = el("input", { type: "checkbox", checked: true, "aria-label": "Use " + (x.name || x.phone) }), n = C.input(x.name, { "aria-label": "Name", placeholder: "Name" }), p = C.input(x.phone, { type: "tel", "aria-label": "Phone", placeholder: "Phone (optional)" }), t = C.area(x.text, { rows: 2, "aria-label": "Last message" }), w = C.sel([["client", "They wrote"], ["us", "We wrote"]], x.us ? "us" : "client", "Who wrote last");
        const row = el("div", { class: "crm-call wa-row" }, el("label", { class: "check" }, on, el("b", {}, x.name || x.phone), el("span", { class: "crm-tag " + (x.is === "new" ? "green" : "blue") }, x.is === "new" ? "New" : "New message · " + x.stage), el("small", { class: "muted" }, when(x.at))), el("div", { class: "crm-line" }, n, p, w), t, x.is === "new" ? el("button", { type: "button", class: "linkbtn", onclick: async ev => { ev.currentTarget.disabled = true; try { await api("/api/admin/crm/whatsapp/hide", { method: "POST", body: { name: x.name, phone: x.phone } }); row.remove(); rows.splice(rows.indexOf(o), 1); } catch (e) { msg(out, e.message); } } }, "Not an enquiry: never show this chat") : null), o = { row, get: () => (on.checked ? { name: n.value, phone: p.value, text: t.value, us: w.value === "us", at: x.at } : null) }; return o; });
      const add = C.btn("Add the ticked ones", async () => { const items = rows.map(o => o.get()).filter(Boolean); if (!items.length) return msg(out, "Tick at least one."); add.disabled = true; try { const z = await api("/api/admin/crm/whatsapp/add", { method: "POST", body: { items } }); await C.load(true); box.replaceChildren(el("p", { class: "msg ok" }, C.pl(z.added, "new enquiry") + " added" + (z.updated ? ", " + z.updated + " updated" : "") + "."), el("p", { class: "row", style: "gap:8px" }, C.btn("See the enquiries", () => C.go("list")), C.btn("Another screenshot", () => { box.replaceChildren(); file.click(); }))); out.replaceChildren(); } catch (e) { msg(out, e.message); add.disabled = false; } }, "gold");
      box.replaceChildren(el("p", {}, use.length ? "Please check the names and numbers. The reading can be wrong. Untick what is not an enquiry." : "Nothing new in this screenshot."), ...rows.map(o => o.row), use.length ? el("p", {}, add) : "", rest.length ? el("p", { class: "muted" }, "Already here: " + rest.map(x => (x.name || x.phone) + (x.is === "client" ? " (client" + (x.client_no ? " #" + x.client_no : "") + ")" : "")).join(", ") + ".") : "", r.failed ? el("p", { class: "muted" }, "One part of the picture could not be read. Try that part again.") : "");
    }
    root.append(el("div", { class: "card", id: "crmWa" }, el("h2", {}, "Update from WhatsApp"), el("ol", { class: "wa-steps" }, el("li", {}, "Open WhatsApp on the Chats page and take a screenshot."), el("li", {}, "Press the button and choose it. Up to 3 at once."), el("li", {}, "Check the list and press Add.")), el("p", { class: "row", style: "gap:8px;flex-wrap:wrap" }, pick, C.btn("Write one in by hand", () => C.go("add")), C.btn("Back", () => C.go("over"))), el("p", { class: "muted" }, "Use NextGen’s WhatsApp only. The screenshot is read once and not kept. Nothing is sent to anybody."), file, out, box));
  };
})();
