// Admin Settings: automatic reminders (chasers) – switch, days, preview of who is waiting, send now.
(function () {
  const { api, el, msg, date, table } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("chaseCard")) return;
  async function load() {
    try {
      const [st, p] = await Promise.all([api("/api/admin/settings"), api("/api/admin/chase")]);
      $("chaseOn").checked = st.chase_on === "1";
      $("chaseDays").value = (p.days || [3, 7, 14]).join(", ");
      const rows = p.clients.flatMap(c => c.items.map((it, i) => ({ c, it, first: i === 0, due: c.due.find(x => x.item === it.item) })));
      $("chaseList").replaceChildren(table([
        ["Client", r => r.first ? el("span", {}, el("b", {}, r.c.name), el("div", { class: "muted" }, r.c.email), r.c.paused ? el("div", { class: "pill" }, "Reminders off") : "") : ""],
        ["Waiting for", r => r.it.label],
        ["Since", r => date(r.it.since) + " (" + r.it.age + " day" + (r.it.age === 1 ? "" : "s") + ")"],
        ["Next reminder", r => r.c.paused ? "Off for this client" : r.due ? el("b", {}, "Today (" + r.due.step + "-day)") : nextStep(r.it.age, p.days)],
      ], rows, "Nobody is waiting. Every client is up to date."));
    } catch (e) { $("chaseList").replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  const nextStep = (age, days) => { const n = days.find(d => d > age); return n ? "In " + (n - age) + " day" + (n - age === 1 ? "" : "s") : "All sent"; };
  $("chaseSave").addEventListener("click", async () => {
    try { await api("/api/admin/settings", { method: "PUT", body: { chase_on: $("chaseOn").checked ? "1" : "0", chase_days: $("chaseDays").value } }); msg($("chaseMsg"), $("chaseOn").checked ? "Saved. Reminders go out every day from 8am." : "Saved. Automatic reminders are off.", true); load(); }
    catch (e) { msg($("chaseMsg"), e.message); }
  });
  $("chaseSend").addEventListener("click", async () => {
    if (!confirm("Email every client marked \"Today\" in the list now?")) return;
    try { const r = await api("/api/admin/chase/run", { method: "POST" }); msg($("chaseMsg"), r.sent + " reminder email(s) sent.", true); load(); }
    catch (e) { msg($("chaseMsg"), e.message); }
  });
  const tab = document.querySelector('[data-tab="tSettings"]'); if (tab) tab.addEventListener("click", load);
})();
