// Admin portal as a phone app: notifications when a client writes in the portal chat,
// and links from a notification (/portal-admin?chat=<client id>&topic=…) open that chat.
(function () {
  const { api, el, msg } = window.P;
  const $ = id => document.getElementById(id);
  let reg = null;
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").then(r => { reg = r; draw(); }).catch(() => {});
  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const b64uToBytes = s => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
  async function currentSub() { try { const r = reg || await navigator.serviceWorker.ready; return await r.pushManager.getSubscription(); } catch (e) { return null; } }

  async function draw() {
    const host = $("pushStaff"); if (!host) return;
    const box = el("span", { role: "status", class: "ps-msg" });
    const line = (text, btn) => host.replaceChildren(el("span", { class: "ps-text" }, "🔔 " + text), btn || "", box);
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window))
      return line(isIOS && !standalone() ? "Phone notifications: in Safari press Share → Add to Home Screen, open NG Admin from the home screen, then turn them on here." : "This browser cannot show notifications.");
    if (Notification.permission === "denied") return line("Notifications are blocked for this site in the phone or browser settings.");
    const sub = await currentSub();
    if (sub) return line("Notifications on for this device", el("span", { class: "row" },
      el("button", { type: "button", class: "btn small line", onclick: async ev => { ev.target.disabled = true; try { await api("/api/admin/push/test", { method: "POST", body: {} }); msg(box, "Sent. It should appear in a few seconds.", true); } catch (e) { msg(box, e.message); } ev.target.disabled = false; } }, "Test"),
      el("button", { type: "button", class: "btn small line", onclick: async () => { try { await api("/api/admin/push/unsubscribe", { method: "POST", body: { endpoint: sub.endpoint } }); await sub.unsubscribe(); } catch (e) {} draw(); } }, "Turn off")));
    const btn = el("button", { type: "button", class: "btn small gold" }, "Turn on notifications");
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      try {
        const perm = await Notification.requestPermission();
        if (perm !== "granted") { msg(box, "Notifications were not allowed."); btn.disabled = false; return; }
        const r = reg || await navigator.serviceWorker.ready;
        const { key } = await api("/api/admin/push/key");
        const s = await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(key) });
        await api("/api/admin/push/subscribe", { method: "POST", body: { subscription: s.toJSON() } });
        draw();
      } catch (e) { msg(box, e.message || "Could not turn notifications on."); btn.disabled = false; }
    });
    line("Get a phone notification when a client writes", btn);
  }

  // open the chat a notification points to
  const q = new URLSearchParams(location.search), want = Number(q.get("chat"));
  if (want) {
    const go = setInterval(() => {
      if ($("app").classList.contains("hide") || !window.ngOpenChat) return;
      clearInterval(go);
      window.ngOpenChat(want, q.get("topic") || "general");
      history.replaceState(null, "", location.pathname);
    }, 500);
    setTimeout(() => clearInterval(go), 60000);
  } else if (q.has("chat")) { const go = setInterval(() => { if (!$("app").classList.contains("hide")) { clearInterval(go); document.querySelector('[data-tab="tChats"]').click(); history.replaceState(null, "", location.pathname); } }, 500); }
  draw();
})();
