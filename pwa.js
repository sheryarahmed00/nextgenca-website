// Ad source tracking: when a visitor arrives from an ad link (utm_source or gclid),
// remember it for 60 days so the enquiry form can say the lead came from the ad.
(function () {
  try {
    var q = new URLSearchParams(location.search);
    var src = q.get("utm_source"), gclid = q.get("gclid");
    if (!src && !gclid) return;
    var label = gclid && !src ? "google_ads" : src;
    var v = [label, q.get("utm_campaign"), q.get("utm_term")].filter(Boolean).join(" / ").slice(0, 150);
    localStorage.setItem("ng_ad_src", JSON.stringify({ v: v, t: Date.now() }));
  } catch (e) {}
})();
// NextGen app: makes every page installable (Chrome shows "Install" in the address bar)
// and shows an "Install NextGen app" button when the browser allows installing.
// The installed app opens the client portal.
(function () {
  if (!("serviceWorker" in navigator)) return;
  navigator.serviceWorker.register("/sw.js").catch(function () {});
  var evt = null, pill = null;
  var standalone = function () { return window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true; };
  var store = { get: function (k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: function (k, v) { try { localStorage.setItem(k, v); } catch (e) {} } };

  function install() {
    if (!evt) return Promise.resolve(false);
    var e = evt; evt = null;
    e.prompt();
    return e.userChoice.then(function (c) { hide(); fire(); return c && c.outcome === "accepted"; });
  }
  function hide() { if (pill) { pill.remove(); pill = null; } }
  function fire() { try { window.dispatchEvent(new Event("ng-install-change")); } catch (e) {} }

  function showPill() {
    if (pill || standalone() || !evt) return;
    if (/^\/(portal|staff-login|partner|associate)/.test(location.pathname)) return; // the portal shows its own banner
    var hidden = Number(store.get("ngInstallHide")) || 0;
    if (Date.now() - hidden < 7 * 864e5) return; // closed in the last 7 days
    var css = document.createElement("style");
    css.textContent = ".ng-install{position:fixed;left:16px;bottom:88px;z-index:2147483000;display:flex;align-items:center;gap:8px;background:#0b1b34;color:#fff;border-radius:999px;box-shadow:0 8px 24px rgba(0,0,0,.25);padding:6px 6px 6px 14px;font:600 14px/1.2 Manrope,system-ui,sans-serif;animation:ngin .3s ease both}"
      + ".ng-install img{width:26px;height:26px;border-radius:7px;background:#fff}.ng-install b{white-space:nowrap}"
      + ".ng-install .go{background:#b8913f;color:#fff;border:0;border-radius:999px;padding:9px 14px;font:700 14px Manrope,system-ui,sans-serif;cursor:pointer}"
      + ".ng-install .x{background:none;border:0;color:#c9d3e3;font-size:18px;cursor:pointer;padding:4px 8px}"
      + "@keyframes ngin{from{opacity:0;transform:translateY(12px)}to{opacity:1;transform:none}}@media print{.ng-install{display:none}}";
    document.head.appendChild(css);
    pill = document.createElement("div");
    pill.className = "ng-install"; pill.setAttribute("role", "region"); pill.setAttribute("aria-label", "Install the NextGen app");
    pill.innerHTML = '<img src="/img/icon-192.png" alt=""><b>NextGen app</b><button class="go" type="button">Install</button><button class="x" type="button" aria-label="Close">✕</button>';
    pill.querySelector(".go").addEventListener("click", install);
    pill.querySelector(".x").addEventListener("click", function () { store.set("ngInstallHide", String(Date.now())); hide(); });
    document.body.appendChild(pill);
  }

  window.addEventListener("beforeinstallprompt", function (e) {
    e.preventDefault(); // we show our own button; Chrome's address-bar icon still works
    evt = e; fire();
    if (document.body) showPill(); else document.addEventListener("DOMContentLoaded", showPill);
  });
  window.addEventListener("appinstalled", function () { evt = null; hide(); store.set("ngInstalled", "1"); fire(); });

  window.NGPwa = { canInstall: function () { return !!evt; }, install: install, standalone: standalone };
})();
