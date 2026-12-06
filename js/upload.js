// Secure upload page for a second person (see functions/_shared/upload-links.js). Upload only: nothing of the client is shown.
(function () {
  const token = new URLSearchParams(location.search).get("t") || "";
  // keep the token out of the address bar, history and any later Referer
  try { if (token) history.replaceState(null, "", "/upload"); } catch (e) {}
  const app = document.getElementById("app");
  const el = (tag, attrs, ...kids) => { const n = document.createElement(tag); for (const [k, v] of Object.entries(attrs || {})) { if (v == null) continue; if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (k === "class") n.className = v; else n.setAttribute(k, v); } for (const c of kids.flat()) if (c != null) n.append(c.nodeType ? c : String(c)); return n; };
  const fmt = d => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
  const api = async (path, opts = {}) => {
    const r = await fetch("/api/upload-link/" + path, Object.assign({ credentials: "omit", cache: "no-store" }, opts, { headers: Object.assign({ "x-upload-token": token, "x-portal": "1" }, opts.headers || {}) }));
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || "Something went wrong. Please try again.");
    return j;
  };
  let info;
  async function load() {
    try { info = await api("info"); } catch (e) { app.replaceChildren(el("div", { class: "card" }, el("h1", {}, "Link not available"), el("p", {}, e.message), el("p", {}, "Email ", el("a", { href: "mailto:info@nextgenca.co.uk" }, "info@nextgenca.co.uk"), " and we will help."))); return; }
    render();
  }
  function render() {
    const sentBox = el("div", {});
    const showSent = () => sentBox.replaceChildren(info.sent.length ? el("div", {}, info.sent.map(s => el("div", { class: "ul-row" }, el("span", {}, s.title.replace(/^From [^:]+: /, "")), el("span", { class: "ok" }, "✓ Received " + fmt(s.created_at))))) : el("p", { class: "muted" }, "Nothing sent yet."));
    showSent();
    const progress = el("div", {});
    const input = el("input", { type: "file", multiple: "multiple", style: "display:none", accept: ".pdf,.jpg,.jpeg,.png,.heic,.heif,.webp,.xlsx,.xls,.docx,.doc,.csv,.txt,.zip" });
    const drop = el("div", { class: "ul-drop", role: "button", tabindex: "0", onclick: () => input.click(), onkeydown: e => { if (e.key === "Enter" || e.key === " ") input.click(); } },
      el("b", {}, "Tap to choose files, or drop them here"), el("span", { class: "muted" }, "PDF, photos, Excel, Word, CSV, or a ZIP of these · up to 20 MB each"));
    ["dragover", "dragenter"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.add("on"); }));
    ["dragleave", "drop"].forEach(t => drop.addEventListener(t, e => { e.preventDefault(); drop.classList.remove("on"); }));
    drop.addEventListener("drop", e => send([...e.dataTransfer.files]));
    input.addEventListener("change", () => { send([...input.files]); input.value = ""; });
    async function send(list) {
      for (const f of list) {
        const row = el("div", { class: "ul-row" }, el("span", {}, f.name), el("span", { class: "muted" }, "Sending…"));
        progress.append(row);
        try {
          const fd = new FormData(); fd.append("file", f); fd.append("title", f.name);
          await api("file", { method: "POST", body: fd });
          row.lastChild.replaceWith(el("span", { class: "ok" }, "✓ Sent"));
          info.sent.push({ title: f.name, created_at: new Date().toISOString() });
        } catch (e) { row.lastChild.replaceWith(el("span", { class: "err" }, e.message)); }
      }
      showSent();
    }
    const nTitle = el("input", { maxlength: "80", placeholder: "e.g. Corporation Tax UTR / Companies House authentication code" });
    const nText = el("textarea", { maxlength: "4000", placeholder: "Type the information here" });
    const nMsg = el("p", { class: "muted" });
    const nBtn = el("button", { class: "btn", type: "button", onclick: async () => {
      nBtn.disabled = true; nMsg.textContent = "Sending…";
      try { await api("note", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: nTitle.value, text: nText.value }) });
        info.sent.push({ title: nTitle.value || "Note", created_at: new Date().toISOString() }); showSent(); nTitle.value = ""; nText.value = ""; nMsg.textContent = "✓ Sent securely."; }
      catch (e) { nMsg.textContent = e.message; }
      nBtn.disabled = false;
    } }, "Send note securely");
    app.replaceChildren(
      el("div", { class: "card" },
        el("h1", {}, "Send documents to NextGen"),
        el("p", {}, "Hello " + info.name.split(/\s+/)[0] + ". This secure link is for ", el("b", {}, info.company), info.service ? " – " + info.service : "", info.quote ? " (" + info.quote + ")" : "", "."),
        info.checklist.length ? el("div", {}, el("p", { style: "margin:10px 0 0" }, el("b", {}, "What we need:")), el("ul", { class: "ul-list" }, info.checklist.map(x => el("li", {}, x)))) : null,
        el("div", { class: "ul-lock" }, el("span", {}, "🔒"), el("span", {}, "This page is for sending only. Files go straight to NextGen's secure storage. You will see only what you have sent here. The link works until " + fmt(info.expires_at) + "."))),
      el("div", { class: "card" }, el("h2", {}, "1. Upload files"), drop, input, progress),
      el("div", { class: "card" }, el("h2", {}, "2. Or type information securely"), el("p", { class: "muted" }, "For details such as the Corporation Tax UTR or the Companies House authentication code, so they do not need to go by email."),
        el("label", {}, "What is it"), nTitle, el("label", {}, "Information"), nText, el("p", { style: "margin-top:10px" }, nBtn), nMsg),
      el("div", { class: "card" }, el("h2", {}, "Sent so far"), sentBox));
  }
  load();
})();
