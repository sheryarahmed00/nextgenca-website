// Client portal extras: install as an app, phone notifications, Face ID / fingerprint login,
// dark mode, progress tracker, deadline countdown, review request and Refer a friend.
(function () {
  const { api, el, msg, date } = window.P;
  const $ = id => document.getElementById(id);
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const store = {
    get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} },
  };
  const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const standalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;

  // ---------- dark mode ----------
  function applyTheme(t) {
    const dark = t === "dark" || (t !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    const b = $("themeBtn"); if (b) { b.textContent = dark ? "☀️" : "🌙"; b.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode"); }
    const meta = document.querySelector('meta[name="theme-color"]'); if (meta) meta.content = dark ? "#070f1e" : "#0b1b34";
  }
  applyTheme(store.get("ngTheme"));
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyTheme(store.get("ngTheme")));
  if ($("themeBtn")) $("themeBtn").addEventListener("click", () => { const t = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; store.set("ngTheme", t); applyTheme(t); });

  // ---------- referral code from a friend's link ----------
  const refParam = new URLSearchParams(location.search).get("ref");
  if (refParam && /^[A-Za-z0-9]{5,12}$/.test(refParam)) { store.set("ngRef", refParam.toUpperCase()); store.set("ngRefAt", String(Date.now())); }
  function ref() {
    const r = store.get("ngRef"), at = Number(store.get("ngRefAt")) || 0;
    return r && Date.now() - at < 90 * 864e5 ? r : ""; // a link counts for 90 days
  }
  if (ref() && $("refNote")) $("refNote").classList.remove("hide");

  // ---------- app (service worker + install) ----------
  // installing is handled by /pwa.js (also on every website page); this file shows its button in the portal
  let swReg = null;
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").then(r => { swReg = r; }).catch(() => {});
  const canInstall = () => !!(window.NGPwa && window.NGPwa.canInstall());
  window.addEventListener("ng-install-change", () => { refreshAccount(); installBanner(); });
  // banner at the top of the login page and the dashboard while the app can be installed
  function installBanner() {
    const host = $("installBanner"); if (!host) return;
    if (!canInstall() || standalone()) { host.replaceChildren(); return; }
    host.replaceChildren(el("div", { class: "install-banner" }, el("img", { src: "/img/icon-192.png", alt: "" }),
      el("div", {}, el("b", {}, "Get the NextGen app"), el("small", {}, "One tap from your home screen. Notifications and Face ID / fingerprint login.")),
      el("button", { class: "btn gold small", type: "button", onclick: () => window.NGPwa.install() }, "Install")));
  }

  function installBlock() {
    if (standalone()) return el("div", { class: "acc-row ok" }, el("span", { class: "acc-ic" }, "📱"), el("div", {}, el("b", {}, "App installed"), el("small", {}, "You are using the NextGen app.")));
    if (canInstall()) return el("div", { class: "acc-row" }, el("span", { class: "acc-ic" }, "📱"), el("div", {}, el("b", {}, "Install the NextGen app"), el("small", {}, "Opens straight to your portal from your home screen.")),
      el("button", { class: "btn gold small", type: "button", onclick: () => window.NGPwa.install() }, "Install"));
    if (isIOS) return el("div", { class: "acc-row" }, el("span", { class: "acc-ic" }, "📱"), el("div", {}, el("b", {}, "Install the NextGen app on iPhone"),
      el("small", {}, "In Safari tap the Share button ", el("span", { class: "ios-share", "aria-hidden": "true" }, "⬆︎"), " then \"Add to Home Screen\". Open NextGen from your home screen to get notifications.")));
    return el("div", { class: "acc-row" }, el("span", { class: "acc-ic" }, "📱"), el("div", {}, el("b", {}, "Install the NextGen app"), el("small", {}, "In Chrome or Edge open the menu (⋮) and choose \"Install app\" or \"Add to Home screen\".")));
  }

  // ---------- notifications ----------
  const b64uToBytes = s => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
  async function currentSub() { try { const r = swReg || await navigator.serviceWorker.ready; return await r.pushManager.getSubscription(); } catch (e) { return null; } }
  async function pushBlock() {
    const box = el("div", { role: "status" });
    const row = (title, sub, btn) => el("div", { class: "acc-row" }, el("span", { class: "acc-ic" }, "🔔"), el("div", {}, el("b", {}, title), el("small", {}, sub)), btn || "", box);
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
      return row("Notifications", isIOS && !standalone() ? "On iPhone, install the app first (see above), then turn notifications on from the app." : "This browser cannot show notifications.");
    if (Notification.permission === "denied") return row("Notifications are blocked", "Allow notifications for nextgenca.co.uk in your phone or browser settings, then come back here.");
    const sub = await currentSub();
    if (sub) return row("Notifications are on", "You get a message on this device when there is news about your work.",
      el("span", { class: "row" },
        el("button", { class: "btn line small", type: "button", onclick: async ev => { ev.target.disabled = true; try { await api("/api/portal/push/test", { method: "POST" }); msg(box, "Test sent. It should arrive in a few seconds.", true); } catch (e) { msg(box, e.message); } ev.target.disabled = false; } }, "Send a test"),
        el("button", { class: "btn line small", type: "button", onclick: async () => { try { await api("/api/portal/push/unsubscribe", { method: "POST", body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); } catch (e) {} refreshAccount(); } }, "Turn off")));
    return row("Turn on notifications", "Get a message on this phone when your invoice is ready, we need a document, or your work is done.",
      el("button", { class: "btn gold small", type: "button", onclick: ev => enablePush(ev.target, box) }, "Turn on"));
  }
  async function enablePush(btn, box) {
    btn.disabled = true;
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { msg(box, "Notifications were not allowed."); btn.disabled = false; return; }
      const reg = swReg || await navigator.serviceWorker.ready;
      const { key } = await api("/api/portal/push/key");
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
      await api("/api/portal/push/subscribe", { method: "POST", body: { subscription: sub.toJSON() } });
      store.set("ngPushAsked", "1");
      refreshAccount();
    } catch (e) { msg(box, e.message || "Could not turn notifications on."); btn.disabled = false; }
  }

  // ---------- Face ID / fingerprint (passkeys) ----------
  const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const canPasskey = () => !!(window.PublicKeyCredential && navigator.credentials && navigator.credentials.create);
  const bioName = () => isIOS ? "Face ID or Touch ID" : /Android/.test(navigator.userAgent) ? "fingerprint or face unlock" : /Mac/.test(navigator.userAgent) ? "Touch ID" : /Windows/.test(navigator.userAgent) ? "Windows Hello" : "Face ID / fingerprint";

  async function addPasskey(box) {
    const o = await api("/api/portal-auth/passkey/register/options", { method: "POST", body: {} });
    const pub = Object.assign({}, o, {
      challenge: b64uToBytes(o.challenge),
      user: Object.assign({}, o.user, { id: b64uToBytes(o.user.id) }),
      excludeCredentials: o.excludeCredentials.map(c => ({ type: "public-key", id: b64uToBytes(c.id) })),
    });
    let cred;
    try { cred = await navigator.credentials.create({ publicKey: pub }); }
    catch (e) { throw new Error(e && e.name === "InvalidStateError" ? "This device is already set up." : "Cancelled. You can try again any time."); }
    await api("/api/portal-auth/passkey/register/finish", { method: "POST", body: { id: cred.id, clientDataJSON: b64u(cred.response.clientDataJSON), attestationObject: b64u(cred.response.attestationObject) } });
    store.set("ngPasskey", "1");
  }
  async function passkeyBlock() {
    const box = el("div", { role: "status" });
    if (!canPasskey()) return el("div", { class: "acc-row" }, el("span", { class: "acc-ic" }, "🔐"), el("div", {}, el("b", {}, "Face ID / fingerprint login"), el("small", {}, "This browser does not support it. Use Safari on iPhone or Chrome on Android.")));
    let items = [];
    try { items = (await api("/api/portal-auth/passkey/list")).items; } catch (e) {}
    const list = items.length ? el("ul", { class: "pk-list" }, items.map(p => el("li", {}, el("span", {}, "✓ " + p.name, el("small", { class: "muted" }, " · added " + date(p.created_at) + (p.last_used ? " · last used " + date(p.last_used) : ""))),
      el("button", { class: "linkbtn", type: "button", onclick: async () => { if (!confirm("Remove " + p.name + "? You will log in with your password on it again.")) return; try { await api("/api/portal-auth/passkey/" + p.id + "/delete", { method: "POST", body: {} }); } catch (e) {} refreshAccount(); } }, "Remove")))) : null;
    return el("div", { class: "acc-row" + (items.length ? " ok" : "") }, el("span", { class: "acc-ic" }, "🔐"),
      el("div", {}, el("b", {}, items.length ? "Log in with " + bioName() : "Log in with " + bioName()),
        el("small", {}, items.length ? "No password or code needed on these devices:" : "Skip the password. Your face or fingerprint never leaves your phone."), list),
      el("button", { class: items.length ? "btn line small" : "btn gold small", type: "button", onclick: async ev => {
        ev.target.disabled = true; msg(box, "");
        try { await addPasskey(); msg(box, "Done. Next time tap \"Log in with " + bioName() + "\".", true); setTimeout(refreshAccount, 1200); }
        catch (e) { msg(box, e.message); ev.target.disabled = false; }
      } }, items.length ? "Add this device" : "Turn on"), box);
  }

  // Right after a password login: offer Face ID for next time (once per device). Needs a tap, so it is a screen with a button.
  async function offerPasskey() {
    if (!canPasskey() || store.get("ngPasskey")) return;
    try { if (PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable && !(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable())) return; } catch (e) {}
    try { if ((await api("/api/portal-auth/passkey/list")).items.length) { store.set("ngPasskey", "1"); return; } } catch (e) { return; }
    const card = document.querySelector("#stepEmail .card"); if (!card) return;
    ["stepCode", "stepSecure", "stepQuote", "dash"].forEach(x => $(x) && $(x).classList.add("hide")); $("stepEmail").classList.remove("hide");
    return new Promise(done => {
      const m = el("div", { role: "status" });
      const on = el("button", { class: "btn gold wide", type: "button", onclick: async () => {
        on.disabled = true; msg(m, "");
        try { await addPasskey(); store.set("ngNudge", "1"); msg(m, "Done. Next time just tap \"Log in with " + bioName() + "\".", true); setTimeout(done, 1200); }
        catch (e) { msg(m, e.message); on.disabled = false; }
      } }, "Turn on " + bioName());
      const skip = el("button", { class: "btn line wide", type: "button", style: "margin-top:10px", onclick: () => { store.set("ngPasskey", "skip"); done(); } }, "Not now");
      card.replaceChildren(el("div", { class: "nudge-ic", style: "font-size:2.4rem" }, "🔐"), el("h1", {}, "Log in faster next time?"),
        el("p", { class: "muted" }, "Turn on " + bioName() + " for this phone. Next time you log in with your face or fingerprint: no password needed. Your fingerprint never leaves your phone."),
        on, skip, m);
    });
  }

  // login screen button
  async function passkeyLogin(btn, box) {
    btn.disabled = true; msg(box, "");
    try {
      const o = await api("/api/portal-auth/passkey/login/options", { method: "POST", body: {} });
      let a;
      try { a = await navigator.credentials.get({ publicKey: { challenge: b64uToBytes(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: "required", allowCredentials: [] } }); }
      catch (e) { throw new Error(store.get("ngPasskey") === "1" ? "Cancelled. Try again, or log in with your password below." : bioName() + " login is not set up on this phone yet. Log in once with your password below, then tap \"Turn on\" when asked."); }
      const r = await api("/api/portal-auth/passkey/login/finish", { method: "POST", body: { id: a.id, clientDataJSON: b64u(a.response.clientDataJSON), authenticatorData: b64u(a.response.authenticatorData), signature: b64u(a.response.signature) } });
      store.set("ngPasskey", "1");
      location.replace("/portal");
      return r;
    } catch (e) { msg(box, e.message); btn.disabled = false; }
  }
  if ($("pkLoginBtn") && canPasskey()) {
    $("pkLoginBox").classList.remove("hide");
    $("pkLoginBtn").textContent = "Log in with " + bioName();
    $("pkLoginBtn").addEventListener("click", ev => passkeyLogin(ev.currentTarget, $("pkLoginMsg")));
    if (store.get("ngPasskey") === "1") $("pkLoginBox").classList.add("preferred");
  }

  // ---------- Account tab ----------
  async function refreshAccount() {
    const host = $("accountBox"); if (!host || !window.__ngLogged) return;
    const theme = el("div", { class: "acc-row" }, el("span", { class: "acc-ic" }, "🌗"), el("div", {}, el("b", {}, "Appearance"), el("small", {}, "Light, dark, or follow your phone.")),
      el("select", { "aria-label": "Appearance", style: "width:auto", onchange: ev => { store.set("ngTheme", ev.target.value); applyTheme(ev.target.value); } },
        [["auto", "Same as phone"], ["light", "Light"], ["dark", "Dark"]].map(([v, t]) => el("option", { value: v, selected: (store.get("ngTheme") || "auto") === v ? "" : null }, t))));
    host.replaceChildren(installBlock(), await pushBlock(), await passkeyBlock(), theme);
  }

  // ---------- Refer a friend ----------
  async function loadReferral() {
    const host = $("referBox"); if (!host) return;
    let r;
    try { r = await api("/api/portal/referral"); } catch (e) { host.replaceChildren(el("p", { class: "muted" }, e.message)); return; }
    const copyBtn = el("button", { class: "btn gold", type: "button", onclick: () => { navigator.clipboard && navigator.clipboard.writeText(r.link); copyBtn.textContent = "✓ Copied"; setTimeout(() => copyBtn.textContent = "Copy link", 1500); } }, "Copy link");
    const text = "I use NextGen Chartered Accountant for my accounts and tax – quick, online and good value. Sign up with my link: " + r.link;
    const share = navigator.share ? el("button", { class: "btn line", type: "button", onclick: () => navigator.share({ title: "NextGen Chartered Accountant", text, url: r.link }).catch(() => {}) }, "Share…") : null;
    const wa = el("a", { class: "btn wa-btn", href: "https://wa.me/?text=" + encodeURIComponent(text), target: "_blank", rel: "noopener" }, "Share on WhatsApp");
    const hero = el("div", { class: "ref-hero" },
      el("div", { class: "ref-big" }, r.percent + "%", el("small", {}, "cashback")),
      el("div", {}, el("h2", {}, "Refer a friend, earn " + r.percent + "% cashback"),
        el("p", {}, "Share your link. When a friend signs up with it and pays their first invoice, you get " + r.percent + "% of that invoice paid to your bank. No limit on how many friends."),
        el("div", { class: "ref-link" }, el("code", {}, r.link)), el("div", { class: "row" }, copyBtn, share, wa),
        el("p", { class: "muted", style: "font-size:.8rem;margin-top:10px" }, "Your code: ", el("b", {}, r.code), ". Friends can also give us this code if they call or email.")));
    const kpi = el("div", { class: "stats ref-stats" },
      el("div", { class: "stat" }, el("b", {}, String(r.items.length)), el("span", {}, "Friends referred")),
      el("div", { class: "stat" }, el("b", {}, gbp(r.earned_pence)), el("span", {}, "Earned, to be paid")),
      el("div", { class: "stat" }, el("b", {}, gbp(r.paid_pence)), el("span", {}, "Paid to you")));
    const people = r.items.length ? window.P.table([["Friend", x => el("b", {}, x.name)], ["Since", x => date(x.since)], ["Status", x => window.P.pill(x.status)], ["Cashback", x => x.reward_pence ? gbp(x.reward_pence) : "–"]], r.items, "")
      : el("p", { class: "muted" }, "No friends yet. Share your link to start earning.");
    // bank details for the payout
    const pm = el("div", { role: "status" });
    const f = el("form", { class: "grid3", novalidate: true },
      el("div", {}, el("label", {}, "Name on account"), el("input", { name: "name", maxlength: 80, autocomplete: "name", value: r.payout ? r.payout.name : "" })),
      el("div", {}, el("label", {}, "Sort code"), el("input", { name: "sort_code", inputmode: "numeric", placeholder: "12-34-56", maxlength: 8 })),
      el("div", {}, el("label", {}, "Account number"), el("input", { name: "account", inputmode: "numeric", maxlength: 8, placeholder: r.payout ? r.payout.account : "8 digits" })));
    const save = el("button", { class: "btn", type: "button", onclick: async () => {
      const fd = new FormData(f); save.disabled = true;
      try { await api("/api/portal/referral/payout", { method: "POST", body: Object.fromEntries(fd) }); msg(pm, "Saved. We pay earned cashback by bank transfer, usually within 7 days.", true); setTimeout(loadReferral, 1500); }
      catch (e) { msg(pm, e.message); } save.disabled = false;
    } }, r.payout ? "Update bank details" : "Save bank details");
    const payout = el("div", { class: "card" }, el("h3", {}, "Where should we pay your cashback?"),
      r.payout ? el("p", { class: "muted" }, "Saved: " + r.payout.name + " · account " + r.payout.account + ". Change them below if needed.") : el("p", { class: "muted" }, "Add your UK bank details once. We pay earned cashback by bank transfer."), f, el("p", { style: "margin-top:12px" }, save), pm);
    const terms = el("details", { class: "ref-terms" }, el("summary", {}, "How it works"),
      el("ol", {}, el("li", {}, "Share your link or code."), el("li", {}, "Your friend signs up and pays their first invoice."), el("li", {}, "You earn " + r.percent + "% of that first invoice (excluding any card fee), shown above as Earned."), el("li", {}, "We pay it to your bank, usually within 7 days, and email you.")),
      el("p", { class: "muted" }, "Your friend must be new to NextGen, and you cannot refer yourself. We tell your friend that you referred them. If their first invoice is refunded, the cashback is cancelled."));
    host.replaceChildren(el("div", { class: "card ref-card" }, hero), kpi, el("div", { class: "card" }, el("h3", {}, "Your friends"), people), payout, terms);
  }

  // ---------- after the dashboard loads ----------
  const STEPS = [["Documents received", ["Under review"]], ["Working on it", ["In progress"]], ["Filed", ["Submitted"]], ["Completed", ["Completed"]]];
  function stepIndex(status) { const i = STEPS.findIndex(s => s[1].includes(status)); return i; }
  function daysTo(d) { const t = new Date(); const a = Date.UTC(t.getFullYear(), t.getMonth(), t.getDate()); return Math.round((Date.parse(String(d).slice(0, 10) + "T00:00:00Z") - a) / 864e5); }

  function tracker(s) {
    const now = stepIndex(s.status), waiting = ["Not started", "Waiting for client"].includes(s.status);
    const left = s.due_date && now < 2 ? daysTo(s.due_date) : null;
    return el("div", { class: "trk" },
      el("div", { class: "trk-head" }, el("div", {}, el("b", {}, s.service), s.period ? el("span", { class: "muted" }, " · " + s.period) : null),
        left !== null ? el("span", { class: "due-chip " + (left < 0 ? "late" : left <= 14 ? "soon" : left <= 45 ? "mid" : "") }, left < 0 ? "Overdue" : left === 0 ? "Due today" : left + " days left") : null),
      waiting ? el("p", { class: "trk-wait" }, "⏳ Waiting for you: " + (s.status === "Waiting for client" ? "please send what we asked for." : "please upload your documents.")) : null,
      el("ol", { class: "trk-steps" }, STEPS.map(([label], i) => el("li", { class: i < now || (i === now && i === 3) ? "done" : i === now ? "now" : "" }, el("span", {}, label)))),
      el("div", { class: "trk-foot muted" }, [s.notes, s.updated_at ? "Updated " + date(s.updated_at) : null, s.completed_date ? "Completed " + date(s.completed_date) : null, s.fee].filter(Boolean).join(" · ")));
  }

  function afterDash(data) {
    window.__ngLogged = true;
    const c = data.client || {};
    // progress tracker in place of the plain table
    // (work already shown step by step in the tracker above is not repeated here)
    const above = new Set((data.tracker || []).flatMap(t => t.service_ids || [])), rest = data.services.filter(x => !above.has(x.id));
    if ($("servicesBox")) $("servicesBox").replaceChildren(...(data.services.length ? rest.map(tracker) : [el("p", { class: "muted" }, "Nothing here yet. Once you submit your documents, your work shows here and you can follow every step.")]));
    // deadline countdown
    const due = data.services.filter(s => s.due_date && !["Submitted", "Completed"].includes(s.status)).map(s => Object.assign({ left: daysTo(s.due_date) }, s)).sort((a, b) => a.left - b.left);
    const short = s => { const t = String(s.service || "");
      if (/^annual accounts|accounts filing/i.test(t)) return "Accounts"; if (/confirmation statement/i.test(t)) return "Confirmation statement";
      if (/corporation tax payment/i.test(t)) return "Corporation tax payment"; if (/ct600|corporation tax return/i.test(t)) return "Corporation tax return";
      return t.length > 28 ? t.slice(0, 27) + "…" : t; };
    // all deadlines as round clocks side by side, soonest first
    $("deadlineBox").replaceChildren(...(due.length ? [el("h2", { class: "sec-title" }, "Your deadlines"), el("div", { class: "dl-rings card" }, due.map(s => el("div", { class: "dl-ring-one", title: (s.due_label || s.service) + " · due " + date(s.due_date) },
      window.P.dueRing(s.left, { size: 76 }), el("b", {}, short(s)), el("span", { class: "muted" }, date(s.due_date)))))] : []));
    // review request after finished work (once per device unless they ask to be reminded)
    const finished = data.services.some(s => ["Completed", "Submitted"].includes(s.status));
    const rv = store.get("ngReview");
    const cards = [];
    if (finished && rv !== "done" && !(rv && Date.now() - Number(rv) < 14 * 864e5) && c.stage === "active") {
      const card = el("div", { class: "card nudge review-nudge" }, el("div", { class: "nudge-ic" }, "⭐"),
        el("div", {}, el("h3", {}, "Happy with our work?"), el("p", { class: "muted" }, "A short review helps other people find an accountant they can trust. It takes one minute."),
          el("div", { class: "row" },
            el("a", { class: "btn gold small", href: "https://share.google/Knub9YY8K1jrWxVF2", target: "_blank", rel: "noopener", onclick: () => { store.set("ngReview", "done"); } }, "Review on Google"),
            el("a", { class: "btn line small", href: "https://www.trustpilot.com/evaluate/nextgenca.co.uk", target: "_blank", rel: "noopener", onclick: () => { store.set("ngReview", "done"); } }, "Review on Trustpilot"),
            el("button", { class: "linkbtn", type: "button", onclick: () => { store.set("ngReview", String(Date.now())); card.remove(); } }, "Later"))));
      cards.push(card);
    }
    // one-time nudge for Face ID login and notifications
    if (c.stage === "active" && !store.get("ngNudge") && (canPasskey() || "PushManager" in window)) {
      const card = el("div", { class: "card nudge" }, el("div", { class: "nudge-ic" }, "✨"),
        el("div", {}, el("h3", {}, "Make your portal faster"), el("p", { class: "muted" }, "Turn on " + bioName() + " login and phone notifications in one minute."),
          el("div", { class: "row" }, el("button", { class: "btn gold small", type: "button", onclick: () => { store.set("ngNudge", "1"); card.remove(); openTab("tAccount"); } }, "Set up"),
            el("button", { class: "linkbtn", type: "button", onclick: () => { store.set("ngNudge", "1"); card.remove(); } }, "Not now"))));
      cards.push(card);
    }
    $("nudgeBox").replaceChildren(...cards);
    refreshAccount();
  }
  function openTab(id) { const b = document.querySelector('#dash [data-tab="' + id + '"]'); if (b) { b.click(); b.scrollIntoView({ behavior: "smooth", block: "start" }); } }
  document.addEventListener("click", ev => {
    const t = ev.target.closest && ev.target.closest('#dash [data-tab]');
    if (!t) return;
    if (t.dataset.tab === "tRefer") loadReferral();
    if (t.dataset.tab === "tAccount") refreshAccount();
  });

  installBanner();
  window.NG = { afterDash, ref, openTab, offerPasskey };
})();
