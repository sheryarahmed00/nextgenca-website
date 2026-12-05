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
  // "Keep this computer signed in": shown only to the people the server allows
  api("/api/staff/me").then(r => {
    try { if (r.keep) localStorage.setItem("ng_keep", "1"); else localStorage.removeItem("ng_keep"); } catch (e) {}
    const card = document.getElementById("keepCard"), box = document.getElementById("keepOn");
    if (!card || !r.canKeep) return;
    card.classList.remove("hide"); box.checked = !!r.keep;
    box.addEventListener("change", async () => {
      const km = document.getElementById("keepMsg");
      try {
        const k = await api("/api/staff/keep", { method: "POST", body: { on: box.checked } });
        try { if (k.keep) localStorage.setItem("ng_keep", "1"); else localStorage.removeItem("ng_keep"); } catch (e) {}
        msg(km, k.keep ? "On. This computer stays signed in until you log out." : "Off. The usual 5-minute log-out applies again.", true);
      } catch (e) { box.checked = !box.checked; msg(km, e.message); }
    });
  }).catch(() => {});
  const t = document.querySelector('[data-tab="tSettings"]'); if (t) t.addEventListener("click", draw);
  const wait = setInterval(() => { const app = document.getElementById("app"); if (app && !app.classList.contains("hide")) { clearInterval(wait); draw(); } }, 500);
})();
