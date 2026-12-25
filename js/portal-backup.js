// Admin Settings: the nightly backup. The password never leaves this browser: it only locks the private key.
(function () {
  const { api, el, msg, date, busy } = window.P;
  const box = document.getElementById("backupBox");
  if (!box) return;
  const b64 = u => { const a = new Uint8Array(u); let s = ""; for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode.apply(null, a.subarray(i, i + 8192)); return btoa(s); };
  const ROUNDS = 1000000;
  async function makeKey(password) {
    const pair = await crypto.subtle.generateKey({ name: "RSA-OAEP", modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["encrypt", "decrypt"]);
    const pub = await crypto.subtle.exportKey("jwk", pair.publicKey), priv = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
    const salt = crypto.getRandomValues(new Uint8Array(24)), iv = crypto.getRandomValues(new Uint8Array(12));
    const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(password.normalize("NFKC")), "PBKDF2", false, ["deriveKey"]);
    const aes = await crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations: ROUNDS }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt"]);
    return { pub: { kty: "RSA", n: pub.n, e: pub.e }, wrapped: { salt: b64(salt), iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, aes, priv)), rounds: ROUNDS } };
  }
  function form(first) {
    const p1 = el("input", { type: "password", autocomplete: "new-password", maxlength: "200", id: "bkP1" }), p2 = el("input", { type: "password", autocomplete: "new-password", maxlength: "200", id: "bkP2" });
    const ok = el("input", { type: "checkbox", id: "bkOk", style: "width:auto" }), m = el("div", { class: "m", role: "status" });
    const f = el("form", { novalidate: "" },
      el("label", { for: "bkP1" }, "Backup password (at least 14 characters)"), p1,
      el("label", { for: "bkP2" }, "The same password again"), p2,
      el("label", { class: "row", style: "gap:8px;font-weight:700;margin-top:12px" }, ok, " I have saved it in my password manager. If it is lost, nobody can open the backup."),
      el("p", { style: "margin-top:12px" }, el("button", { class: "btn", type: "submit" }, first ? "Set the backup password" : "Set a new password")), m);
    f.addEventListener("submit", async e => {
      e.preventDefault();
      if (p1.value.length < 14) return msg(m, "Please use at least 14 characters. Three or four random words work well.");
      if (p1.value !== p2.value) return msg(m, "The two passwords are not the same.");
      if (!ok.checked) return msg(m, "Please save the password first, then tick the box.");
      busy(f, true); msg(m, "Making your key… this takes a few seconds.", true);
      try { await api("/api/admin/backup", { method: "PUT", body: await makeKey(p1.value) }); p1.value = p2.value = ""; await load(); }
      catch (err) { msg(m, err.message); busy(f, false); }
    });
    return f;
  }
  async function load() {
    try {
      const s = await api("/api/admin/backup"), l = s.last, out = [];
      if (!s.set) { box.replaceChildren(el("p", { class: "pill" }, "Not set up"), s.owner ? form(true) : el("p", { class: "muted" }, "Only Sheryar can set this up.")); return; }
      out.push(el("p", {}, el("b", {}, s.lastOk ? "Last complete backup: " + new Date(s.lastOk).toLocaleString("en-GB", { timeZone: "Europe/London", dateStyle: "medium", timeStyle: "short" }) : s.connected ? "The first backup is running" : "Password set. Waiting for Google Drive to connect.")));
      if (l) out.push(el("p", { class: "muted" }, l.files + " files saved" + (l.left ? ", " + l.left + " still to copy" : "") + (l.site ? " · website code " + l.site : "") + (l.note && !l.ok ? " · " + l.note : "")));
      if (l && l.warn) out.push(el("p", { class: "msg err" }, l.warn));
      if (s.owner) {
        const m = el("div", { class: "m", role: "status" });
        out.push(el("details", { style: "margin-top:10px" }, el("summary", {}, "Change the password or reconnect"),
          el("p", { class: "muted" }, "A new password starts a new backup from the beginning. The old one still opens with the old password."), form(false),
          el("button", { class: "btn line", type: "button", style: "margin-top:12px", onclick: async () => { if (!confirm("Let the backup script connect again? Do this only if it was set up again in Google.")) return; try { await api("/api/admin/backup", { method: "POST" }); msg(m, "Open for 24 hours.", true); } catch (e) { msg(m, e.message); } } }, "Reconnect Google Drive"), m));
      }
      box.replaceChildren(...out);
    } catch (e) { box.replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  const tab = document.querySelector('[data-tab="tSettings"]'); if (tab) tab.addEventListener("click", load);
})();
