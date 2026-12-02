// Face ID / fingerprint login (passkeys) for the staff, partner and associate portals.
// The page sets <body data-pk-base="/api/staff" data-pk-after="/portal-admin"> (or data-pk-after="reload").
// - Login page: a "Log in with Face ID" button (#staffPkBtn in #staffPkBox).
// - Right after a password or email-code login: NGPk.offer() asks "Turn on Face ID for next time?" once per device.
// - Settings: #staffPkManage (staff) or NGPk.manageCard() (partner / associate) lists and removes devices.
(function () {
  const { api, el, msg, date } = window.P;
  const $ = id => document.getElementById(id);
  const base = document.body.dataset.pkBase || "/api/staff";
  const after = document.body.dataset.pkAfter || "/portal-admin";
  const key = "ngPk:" + base;
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unb64u = s => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
  const can = !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  const ua = navigator.userAgent, ios = /iPhone|iPad/.test(ua) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const bio = ios ? "Face ID" : /Android/.test(ua) ? "fingerprint" : /Mac/.test(ua) ? "Touch ID" : /Windows/.test(ua) ? "Windows Hello" : "Face ID / fingerprint";
  const remember = v => { try { localStorage.setItem(key, v); } catch (e) {} };
  const remembered = () => { try { return localStorage.getItem(key); } catch (e) { return null; } };
  const go = () => { if (after === "reload") location.replace(location.pathname); else location.replace(after); };

  // ----- login page -----
  const btn = $("staffPkBtn");
  if (btn && can) {
    $("staffPkBox").classList.remove("hide");
    btn.textContent = "Log in with " + bio;
    if (remembered() === "1") btn.classList.add("gold");
    btn.addEventListener("click", async () => {
      const m = $("staffPkMsg"); msg(m, ""); btn.disabled = true;
      try {
        const o = await api(base + "/passkey/login/options", { method: "POST", body: {} });
        let a;
        try { a = await navigator.credentials.get({ publicKey: { challenge: unb64u(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: "required", allowCredentials: [] } }); }
        catch (e) { throw new Error(remembered() === "1" ? "Cancelled. Try again, or log in with your password." : bio + " is not set up on this device yet. Log in once with your password below, then tap \"Turn on " + bio + "\" when asked."); }
        await api(base + "/passkey/login/finish", { method: "POST", body: { id: a.id, clientDataJSON: b64u(a.response.clientDataJSON), authenticatorData: b64u(a.response.authenticatorData), signature: b64u(a.response.signature) } });
        remember("1");
        go();
      } catch (e) { msg(m, e.message); btn.disabled = false; }
    });
  }

  async function register() {
    const o = await api(base + "/passkey/register/options", { method: "POST", body: {} });
    const pub = Object.assign({}, o, { challenge: unb64u(o.challenge), user: Object.assign({}, o.user, { id: unb64u(o.user.id) }), excludeCredentials: o.excludeCredentials.map(c => ({ type: "public-key", id: unb64u(c.id) })) });
    let cred;
    try { cred = await navigator.credentials.create({ publicKey: pub }); }
    catch (e) { throw new Error(e && e.name === "InvalidStateError" ? "This device is already set up." : "Cancelled."); }
    await api(base + "/passkey/register/finish", { method: "POST", body: { clientDataJSON: b64u(cred.response.clientDataJSON), attestationObject: b64u(cred.response.attestationObject) } });
    remember("1");
  }

  // After a password or email-code login: offer Face ID for next time, once per device.
  // Phones only create a passkey after a tap, so this is a screen with a button.
  async function offer() {
    if (!can || remembered()) return;
    try { if (PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable && !(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) return; } catch (e) {}
    const card = (btn && btn.closest(".card")) || document.querySelector("main .card");
    if (!card) return;
    return new Promise(done => {
      const m = el("div", { role: "status" });
      const on = el("button", { class: "btn gold wide", type: "button", onclick: async () => {
        on.disabled = true; msg(m, "");
        try { await register(); msg(m, "Done. Next time just tap \"Log in with " + bio + "\".", true); setTimeout(done, 1200); }
        catch (e) { msg(m, e.message); on.disabled = false; }
      } }, "Turn on " + bio);
      const skip = el("button", { class: "btn line wide", type: "button", style: "margin-top:10px", onclick: () => { remember("skip"); done(); } }, "Not now");
      card.closest("section, .login") && card.closest("section, .login").classList.remove("hide");
      card.replaceChildren(el("h1", { style: "margin-top:0" }, "Log in faster next time?"),
        el("p", { class: "muted" }, "Turn on " + bio + " for this device. Next time you log in with your face or fingerprint, no password needed. Your fingerprint never leaves your device."),
        on, skip, m);
    });
  }

  // Device list with Add / Remove
  async function fill(box) {
    if (!can) { box.replaceChildren(el("p", { class: "muted" }, "This browser does not support Face ID / fingerprint login.")); return; }
    let items = [];
    try { items = (await api(base + "/passkey/list", { method: "POST", body: {} })).items; } catch (e) { box.replaceChildren(el("p", { class: "muted" }, e.message)); return; }
    const m = el("div", { role: "status" });
    const add = el("button", { class: "btn" + (items.length ? " line" : " gold"), type: "button", onclick: async () => {
      add.disabled = true; msg(m, "");
      try { await register(); msg(m, "Done. Next time tap \"Log in with " + bio + "\" on the login page.", true); setTimeout(() => fill(box), 1200); }
      catch (e) { msg(m, e.message); add.disabled = false; }
    } }, items.length ? "Add this device" : "Turn on " + bio + " login");
    box.replaceChildren(
      el("p", { class: "muted" }, "Log in with your face or fingerprint instead of typing your password. Your fingerprint never leaves your device. Turn it on separately on each phone or computer you use."),
      items.length ? el("ul", { class: "pk-staff" }, items.map(p => el("li", {}, el("span", {}, "✓ " + p.name, el("small", { class: "muted" }, " · added " + date(p.created_at) + (p.last_used ? " · last used " + date(p.last_used) : ""))),
        el("button", { class: "btn small danger", type: "button", onclick: async () => { if (!confirm("Remove " + p.name + "?")) return; try { await api(base + "/passkey/" + p.id + "/delete", { method: "POST", body: {} }); } catch (e) {} fill(box); } }, "Remove")))) : null,
      el("p", { style: "margin-top:10px" }, add), m);
  }
  function manageCard() {
    const box = el("div", {}, el("p", { class: "muted" }, "Loading…"));
    fill(box);
    return el("div", { class: "card" }, el("h2", {}, "Face ID / fingerprint login"), box);
  }
  if ($("staffPkManage")) {
    const wait = setInterval(() => { const app = $("app"); if (app && !app.classList.contains("hide")) { clearInterval(wait); fill($("staffPkManage")); } }, 400);
    const t = document.querySelector('[data-tab="tSettings"]'); if (t) t.addEventListener("click", () => fill($("staffPkManage")));
  }

  window.NGPk = window.NGStaffPk = { offer, manageCard };
})();
