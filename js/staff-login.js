// The staff login page can be installed as the NG Admin app (manifest-admin), so register the app's service worker here too.
if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
(function () {
  const { api, msg, busy } = window.P;
  const f = document.getElementById("staffForm");
  const m = f.querySelector(".m");
  f.addEventListener("submit", async e => {
    e.preventDefault();
    const username = f.username.value.trim(), password = f.password.value;
    if (!username || !password) { msg(m, "Enter your username and password."); return; }
    busy(f, true);
    try {
      await api("/api/staff/login", { method: "POST", body: { username, password } });
      if (window.NGStaffPk) await window.NGStaffPk.offer();
      location.replace("/portal-admin");
    } catch (err) {
      msg(m, err.message);
      f.password.value = "";
      busy(f, false);
    }
  });

  // Email-code login that stays on the staff side
  const cf = document.getElementById("codeLogin"), cm = cf.querySelector(".m");
  let sent = false;
  document.getElementById("showCode").addEventListener("click", e => { e.preventDefault(); cf.classList.remove("hide"); cf.email.focus(); });
  cf.addEventListener("submit", async e => {
    e.preventDefault(); msg(cm, "");
    const email = cf.email.value.trim();
    if (!email) { msg(cm, "Enter your staff email."); return; }
    busy(cf, true);
    try {
      if (!sent) {
        await api("/api/portal/login/request", { method: "POST", body: { email } });
        sent = true; cf.email.readOnly = true;
        document.getElementById("sCodeBox").classList.remove("hide"); document.getElementById("sCodeBtn").textContent = "Log in";
        msg(cm, "If this is a staff email, a 6-digit code is on its way. It expires in 10 minutes.", true);
        cf.code.focus();
      } else {
        const r = await api("/api/portal/login/verify", { method: "POST", body: { email, code: cf.code.value.trim() } });
        if (r.role === "admin") { if (window.NGStaffPk) await window.NGStaffPk.offer(); location.replace("/portal-admin"); return; }
        try { await api("/api/portal/logout", { method: "POST" }); } catch (x) {}
        msg(cm, "This email is not a staff account. Clients log in at nextgenca.co.uk/portal.");
      }
    } catch (err) { msg(cm, err.message); }
    busy(cf, false);
  });
})();
