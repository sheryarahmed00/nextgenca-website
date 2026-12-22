// Admin extras: search across everything and the Automation settings. (?today=1 from the morning notification opens the To do tab.)
(function () {
  const { api, el, msg } = window.P;
  const $ = id => document.getElementById(id);
  const tab = id => { const b = document.querySelector('[data-tab="' + id + '"]'); if (b) b.click(); };

  // ----- search everything
  const box = $("gSearch"), res = $("gResults");
  const ICON = { client: "👤 Client", invoice: "🧾 Invoice", quote: "📄 Quote", enquiry: "✉ Enquiry" };
  let timer = null, seq = 0;
  function go(x) {
    res.classList.add("hide"); box.value = ""; box.blur();
    if (x.type === "client") window.ngOpenClient(x.id);
    else if (x.type === "invoice") window.ngOpenClient(x.client_id, "billing");
    else if (x.type === "quote") tab("tQuotes");
    else if (x.type === "enquiry") { tab("tEnquiries"); const s = $("enqSearch"); if (s) { s.value = x.ref; s.dispatchEvent(new Event("input", { bubbles: true })); } }
  }
  async function run() {
    const q = box.value.trim(), mine = ++seq;
    if (q.length < 2) { res.classList.add("hide"); return; }
    let items = [];
    try { items = (await api("/api/admin/search?q=" + encodeURIComponent(q))).items; } catch (e) { return; }
    if (mine !== seq) return;
    res.replaceChildren(...(items.length ? items.map(x => el("button", { type: "button", class: "gres", role: "option", onclick: () => go(x) },
      el("small", { class: "gres-kind" }, ICON[x.type] || x.type), el("b", {}, x.title), x.sub ? el("small", { class: "muted" }, x.sub) : null))
      : [el("p", { class: "muted", style: "padding:10px 12px;margin:0" }, "Nothing found for “" + q + "”.")]));
    res.classList.remove("hide");
  }
  if (box) {
    box.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(run, 250); });
    box.addEventListener("keydown", ev => { if (ev.key === "Escape") { res.classList.add("hide"); box.blur(); } if (ev.key === "Enter") { const f = res.querySelector(".gres"); if (f) f.click(); } });
    document.addEventListener("click", ev => { if (!ev.target.closest(".gsearch")) res.classList.add("hide"); });
  }

  // ----- Automation settings
  async function loadAuto() {
    if (!$("autoCard")) return;
    try {
      const st = await api("/api/admin/settings");
      $("autoQuote").checked = st.auto_quote === "1"; $("autoQuoteDays").value = st.auto_quote_days || "2, 5, 9";
      $("autoChecklist").checked = st.auto_checklist === "1"; $("aiDocs").checked = st.ai_docs !== "0"; $("digestOn").checked = st.digest_on !== "0"; $("reviewUrl").value = st.google_review_url || "";
    } catch (e) {}
  }
  if ($("autoSave")) {
    $("autoSave").addEventListener("click", async () => {
      try {
        await api("/api/admin/settings", { method: "PUT", body: { auto_quote: $("autoQuote").checked ? "1" : "0", auto_quote_days: $("autoQuoteDays").value || "2,5,9", auto_checklist: $("autoChecklist").checked ? "1" : "0", ai_docs: $("aiDocs").checked ? "1" : "0", digest_on: $("digestOn").checked ? "1" : "0", google_review_url: $("reviewUrl").value.trim() } });
        msg($("autoMsg"), "Saved.", true);
      } catch (e) { msg($("autoMsg"), e.message); }
    });
    $("digestNow").addEventListener("click", async ev => {
      ev.target.disabled = true;
      try { const r = await api("/api/admin/digest/send", { method: "POST", body: {} }); msg($("autoMsg"), "Sent to " + r.sent + " phone" + (r.sent === 1 ? "" : "s") + ".", true); } catch (e) { msg($("autoMsg"), e.message); }
      ev.target.disabled = false;
    });
    const ts = document.querySelector('[data-tab="tSettings"]'); if (ts) ts.addEventListener("click", loadAuto);
  }

  const wait = setInterval(() => {
    const app = $("app"); if (!app || app.classList.contains("hide")) return;
    clearInterval(wait); loadAuto();
    if (/[?&]today=1/.test(location.search)) { tab("tSignups"); history.replaceState(null, "", location.pathname); }
  }, 500);
})();
