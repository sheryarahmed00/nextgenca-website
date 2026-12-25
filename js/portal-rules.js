// Admin Settings: which deadlines a job must have, and the ID check rules.
(function () {
  const { api, el, msg } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("dlRules")) return;
  let boxes = {};
  async function load() {
    try {
      const [st, j] = await Promise.all([api("/api/admin/settings"), api("/api/admin/jobs/deadline-rules")]);
      boxes = {};
      const box = (k, f, v) => { const i = el("input", { type: "checkbox", checked: !!v, style: "width:auto", "aria-label": j.rules[k].label + ": " + f }); (boxes[k] = boxes[k] || {})[f] = i; return i; };
      $("dlRules").replaceChildren(el("table", { class: "dl-rules" }, el("thead", {}, el("tr", {}, el("th", {}, "Kind of work"), el("th", {}, "Statutory"), el("th", {}, "Internal"))),
        el("tbody", {}, Object.entries(j.rules).map(([k, r]) => el("tr", {}, el("td", {}, r.label), el("td", {}, box(k, "statutory", r.statutory)), el("td", {}, box(k, "internal", r.internal)))))));
      $("kycWait").checked = st.kyc_wait === "1"; $("diditLow").value = st.didit_low || "5"; $("obV2").checked = st.onboarding_v2 === "1"; $("obCond").value = st.letter_condition || "";
    } catch (e) { $("dlRules").replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  $("dlSave").addEventListener("click", async () => {
    const v = Object.fromEntries(Object.entries(boxes).map(([k, b]) => [k, { statutory: b.statutory.checked, internal: b.internal.checked }]));
    try { await api("/api/admin/settings", { method: "PUT", body: { deadline_rules: JSON.stringify(v) } }); msg($("dlMsg"), "Saved.", true); document.dispatchEvent(new Event("admin-refresh")); } catch (e) { msg($("dlMsg"), e.message); }
  });
  $("kycSave").addEventListener("click", async () => {
    try { await api("/api/admin/settings", { method: "PUT", body: { kyc_wait: $("kycWait").checked ? "1" : "0", didit_low: $("diditLow").value || "5", onboarding_v2: $("obV2").checked ? "1" : "0", letter_condition: $("obCond").value } }); msg($("kycMsg2"), "Saved.", true); } catch (e) { msg($("kycMsg2"), e.message); }
  });
  const tab = document.querySelector('[data-tab="tSettings"]'); if (tab) tab.addEventListener("click", load);
})();
