// Staff: log in to the admin dashboard with Face ID / fingerprint, and manage those devices in Settings.
(function () {
  const { api, el, msg, date } = window.P;
  const $ = id => document.getElementById(id);
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = s => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
  const can = !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  const ua = navigator.userAgent, ios = /iPhone|iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const bio = ios ? "Face ID" : /Android/.test(ua) ? "fingerprint" : /Mac/.test(ua) ? "Touch ID" : /Windows/.test(ua) ? "Windows Hello" : "Face ID / fingerprint";
  const remember = v => { try { localStorage.setItem("ngStaffPk", v); } catch (e) {} };
  const remembered = () => { try { return localStorage.getItem("ngStaffPk"); } catch (e) { return null; } };

  // ----- login page -----
  const btn = $("staffPkBtn");
  if (btn && can) {
    $("staffPkBox").classList.remove("hide");
    btn.textContent = "Log in with " + bio;
    btn.addEventListener("click", async () => {
      const m = $("staffPkMsg"); msg(m, ""); btn.disabled = true;
      try {
        const o = await api("/api/staff/passkey/login/options", { method: "POST", body: {} });
        let a;
        try { a = await navigator.credentials.get({ publicKey: { challenge: unb64u(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: "required", allowCredentials: [] } }); }
        catch (e) { throw new Error("Cancelled. Try again, or use your username and password."); }
        await api("/api/staff/passkey/login/finish", { method: "POST", body: { id: a.id, clientDataJSON: b64u(a.response.clientDataJSON), authenticatorData: b64u(a.response.authenticatorData), signature: b64u(a.response.signature) } });
        remember("1");
        location.replace("/portal-admin");
      } catch (e) { msg(m, e.message); btn.disabled = false; }
    });
    if (remembered()) btn.classList.add("gold");
  }

  // ----- admin Settings: my devices -----
  async function manage() {
    const box = $("staffPkManage"); if (!box) return;
    if (!can) { box.replaceChildren(el("p", { class: "muted" }, "This browser does not support Face ID / fingerprint login.")); return; }
    let items = [];
    try { items = (await api("/api/staff/passkey/list")).items; } catch (e) { box.replaceChildren(el("p", { class: "muted" }, e.message)); return; }
    const m = el("div", { role: "status" });
    const add = el("button", { class: "btn" + (items.length ? " line" : ""), type: "button", onclick: async () => {
      add.disabled = true; msg(m, "");
      try {
        const o = await api("/api/staff/passkey/register/options", { method: "POST", body: {} });
        const pub = Object.assign({}, o, { challenge: unb64u(o.challenge), user: Object.assign({}, o.user, { id: unb64u(o.user.id) }), excludeCredentials: o.excludeCredentials.map(c => ({ type: "public-key", id: unb64u(c.id) })) });
        let cred;
        try { cred = await navigator.credentials.create({ publicKey: pub }); }
        catch (e) { throw new Error(e && e.name === "InvalidStateError" ? "This device is already set up." : "Cancelled."); }
        await api("/api/staff/passkey/register/finish", { method: "POST", body: { clientDataJSON: b64u(cred.response.clientDataJSON), attestationObject: b64u(cred.response.attestationObject) } });
        remember("1"); msg(m, "Done. Next time press \"Log in with " + bio + "\" on the staff login page.", true); setTimeout(manage, 1200);
      } catch (e) { msg(m, e.message); add.disabled = false; }
    } }, items.length ? "Add this device" : "Turn on " + bio + " login");
    box.replaceChildren(
      el("p", { class: "muted" }, "Log in to this dashboard with your face or fingerprint instead of typing your password. Your fingerprint never leaves your device. Turn it on separately on each phone or computer you use."),
      items.length ? el("ul", { class: "pk-staff" }, items.map(p => el("li", {}, el("span", {}, "✓ " + p.name, el("small", { class: "muted" }, " · added " + date(p.created_at) + (p.last_used ? " · last used " + date(p.last_used) : ""))),
        el("button", { class: "btn small danger", type: "button", onclick: async () => { if (!confirm("Remove " + p.name + "?")) return; try { await api("/api/staff/passkey/" + p.id + "/delete", { method: "POST", body: {} }); } catch (e) {} manage(); } }, "Remove")))) : null,
      el("p", { style: "margin-top:10px" }, add), m);
  }
  if ($("staffPkManage")) {
    const wait = setInterval(() => { const app = $("app"); if (app && !app.classList.contains("hide")) { clearInterval(wait); manage(); } }, 400);
    const t = document.querySelector('[data-tab="tSettings"]'); if (t) t.addEventListener("click", manage);
  }
})();
