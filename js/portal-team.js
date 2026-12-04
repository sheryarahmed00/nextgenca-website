// Settings → Staff logins: everyone who can log in, and "Reset login" (hold to confirm) for anyone but yourself.
(function () {
  const { api, el, msg } = window.P;
  const box = document.getElementById("teamBox"); if (!box) return;
  async function draw() {
    let items;
    try { items = (await api("/api/staff/team")).items; } catch (e) { box.replaceChildren(el("p", { class: "muted" }, e.message)); return; }
    const m = el("div", { role: "status" });
    box.replaceChildren(el("ul", { class: "team-list" }, items.map(t => el("li", {},
      el("div", {}, el("b", {}, t.email + (t.you ? " (you)" : "")),
        el("small", { class: "muted" }, (t.hasPassword ? "Username " + t.username + " · password set" : "No password – logs in with an email code") + " · Face ID on " + t.passkeys + " device" + (t.passkeys === 1 ? "" : "s"))),
      t.you ? "" : window.P.holdButton("Hold to reset login", async () => {
        try { await api("/api/staff/team/reset", { method: "POST", body: { email: t.email } }); msg(m, "Reset. " + t.email + " has been emailed how to log in with a code and turn Face ID on again.", true); draw(); }
        catch (e) { msg(m, e.message); }
      }, { working: "Resetting…" })))), m);
  }
  const t = document.querySelector('[data-tab="tSettings"]'); if (t) t.addEventListener("click", draw);
  const wait = setInterval(() => { const app = document.getElementById("app"); if (app && !app.classList.contains("hide")) { clearInterval(wait); draw(); } }, 500);
})();
