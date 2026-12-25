// Admin Settings: automatic reminders (chasers) – switch and days.
(function () {
  const { api, msg } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("chaseCard")) return;
  async function load() {
    try {
      const st = await api("/api/admin/settings");
      $("chaseOn").checked = st.chase_on === "1";
      $("chaseDays").value = st.chase_days || "3, 7, 14";
    } catch (e) { msg($("chaseMsg"), e.message); }
  }
  $("chaseSave").addEventListener("click", async () => {
    try { await api("/api/admin/settings", { method: "PUT", body: { chase_on: $("chaseOn").checked ? "1" : "0", chase_days: $("chaseDays").value } }); msg($("chaseMsg"), $("chaseOn").checked ? "Saved. Reminders go out every day from 8am." : "Saved. Automatic reminders are off.", true); load(); }
    catch (e) { msg($("chaseMsg"), e.message); }
  });
  const tab = document.querySelector('[data-tab="tSettings"]'); if (tab) tab.addEventListener("click", load);
})();
