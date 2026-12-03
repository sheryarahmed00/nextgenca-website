// Shared helpers for portal pages. All user data is inserted with textContent (never innerHTML).
(function () {
  function api(path, opt) {
    opt = opt || {};
    const headers = { "x-portal": "1" };
    let body = opt.body;
    if (body && !(body instanceof FormData)) { headers["content-type"] = "application/json"; body = JSON.stringify(body); }
    return fetch(path, { method: opt.method || "GET", headers, body, credentials: "same-origin", cache: "no-store" })
      .then(async r => {
        let j = {};
        try { j = await r.json(); } catch (e) {}
        if (!r.ok) { const err = new Error(j.error || "Something went wrong."); err.status = r.status; throw err; }
        return j;
      });
  }
  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") e.className = v;
      else if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
      else e.setAttribute(k, v === true ? "" : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) e.append(k instanceof Node ? k : String(k));
    return e;
  }
  function msg(box, text, ok) {
    box.replaceChildren(text ? el("div", { class: "msg " + (ok ? "ok" : "err") }, text) : "");
  }
  function date(v) {
    if (!v) return "";
    const d = new Date(v.length === 10 ? v + "T12:00:00" : v);
    return isNaN(d) ? v : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
  }
  function size(n) { return n > 1048576 ? (n / 1048576).toFixed(1) + " MB" : Math.max(1, Math.round(n / 1024)) + " KB"; }
  function pill(s) { return el("span", { class: "pill " + String(s || "").replace(/\s+/g, "-") }, s); }
  function table(cols, rows, empty) {
    if (!rows.length) return el("p", { class: "muted" }, empty);
    return el("table", { class: "resp" },
      el("thead", {}, el("tr", {}, cols.map(c => el("th", {}, c[0])))),
      el("tbody", {}, rows.map(r => el("tr", {}, cols.map(c => el("td", { "data-label": c[0] }, c[1](r)))))));
  }
  function busy(form, on) { form.querySelectorAll("button").forEach(b => b.disabled = on); }
  function tabs(root) {
    const btns = root.querySelectorAll("[data-tab]");
    btns.forEach(b => b.addEventListener("click", () => {
      btns.forEach(x => { x.setAttribute("aria-selected", x === b ? "true" : "false"); document.getElementById(x.dataset.tab).classList.toggle("hide", x !== b); });
    }));
  }
  // Chat box used by the client portal and the admin portal. Asks for new messages every few seconds while it is on screen.
  // url: where to read/post; mine: "client" or "firm" (which side this page is). Returns { node, start(), stop() }.
  function chatBox(url, mine, opts) {
    opts = opts || {};
    const list = el("div", { class: "chat-list", role: "log", "aria-live": "polite" });
    const txt = el("textarea", { class: "chat-text", rows: 2, maxlength: 3000, placeholder: opts.placeholder || "Write a message…" });
    const m = el("div", { role: "status" });
    const send = el("button", { class: "btn gold", type: "button" }, "Send");
    // "Online" / "Last seen …" for the other side, and Delivered / Read under my own messages
    const pres = el("div", { class: "chat-pres hide" });
    const ticks = new Map(); let readUpTo = 0;
    let last = 0, timer = null, busyNow = false, empty = true;
    const when = v => new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
    const seenText = v => { const d = new Date(v), t = new Date(); return d.toDateString() === t.toDateString() ? "today at " + d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : when(v); };
    const setTick = (id, node) => { const read = id <= readUpTo; node.textContent = read ? "✓✓ Read" : "✓ Delivered"; node.className = "chat-tick" + (read ? " read" : ""); };
    const add = x => {
      if (empty) { list.replaceChildren(); empty = false; }
      const meta = el("div", { class: "chat-meta" }, (x.side === mine ? "You" : x.side === "client" ? (opts.clientName || "Client") : x.author || "NextGen") + " · " + when(x.at));
      if (x.side === mine) { const t = el("span", {}); if (x.read) readUpTo = Math.max(readUpTo, x.id); setTick(x.id, t); ticks.set(x.id, t); meta.append(" · ", t); }
      list.append(el("div", { class: "chat-msg " + (x.side === mine ? "mine" : "theirs") }, el("div", { class: "chat-body" }, x.body), meta));
      last = Math.max(last, x.id);
    };
    function meta(r) {
      if (typeof r.readUpTo === "number" && r.readUpTo > readUpTo) { readUpTo = r.readUpTo; ticks.forEach((n, id) => setTick(id, n)); }
      if ("online" in r) {
        const who = opts.otherName || (mine === "firm" ? (opts.clientName || "Client") : "NextGen team");
        pres.classList.remove("hide"); pres.classList.toggle("on", !!r.online);
        pres.textContent = r.online ? who + " is online" : r.lastSeen ? who + " was last online " + seenText(r.lastSeen) : who + " is offline";
      }
    }
    async function pull() {
      if (busyNow || document.hidden) return; busyNow = true;
      try {
        const r = await api(url + (url.includes("?") ? "&" : "?") + "after=" + last);
        const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < 60;
        if (r.messages.length) { r.messages.forEach(add); if (atEnd || last === 0) list.scrollTop = list.scrollHeight; if (opts.onNew) opts.onNew(r.messages); }
        else if (empty && !list.firstChild) list.append(el("p", { class: "muted", style: "margin:auto" }, opts.empty || "No messages yet."));
        meta(r);
      } catch (e) { if (e.status === 401) stop(); }
      busyNow = false;
    }
    async function post() {
      const v = txt.value.trim(); if (!v) return;
      send.disabled = true; msg(m, "");
      try { await api(url, { method: "POST", body: { text: v } }); txt.value = ""; await pull(); list.scrollTop = list.scrollHeight; }
      catch (e) { msg(m, e.message); }
      send.disabled = false; txt.focus();
    }
    send.addEventListener("click", post);
    txt.addEventListener("keydown", ev => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); post(); } });
    function start() { stop(); pull(); timer = setInterval(pull, 5000); }
    function stop() { if (timer) clearInterval(timer); timer = null; }
    return { node: el("div", { class: "chat" }, pres, list, el("div", { class: "chat-send" }, txt, send), m), start, stop };
  }

  // WhatsApp click-to-chat (free). Opens WhatsApp with the message already written; staff press Send themselves.
  // UK numbers written as 07… are changed to 447…; numbers with + or 00 keep their country code.
  function waNumber(phone) {
    let n = String(phone || "").trim();
    const plus = n.startsWith("+") || n.startsWith("00");
    n = n.replace(/\D/g, "");
    if (n.startsWith("00")) n = n.slice(2);
    if (!plus && n.startsWith("0")) n = "44" + n.slice(1);
    return n.length >= 10 && n.length <= 15 ? n : "";
  }
  function waLink(phone, text) {
    const n = waNumber(phone);
    return n ? "https://wa.me/" + n + (text ? "?text=" + encodeURIComponent(text) : "") : "";
  }
  // Box with ready-made messages: pick one, change the wording if needed, press the green button.
  // templates: [{ label, text }]
  function waBox(phone, templates, opts) {
    opts = opts || {};
    if (!waNumber(phone)) return el("p", { class: "wa-none muted" }, "WhatsApp: add a mobile number to this " + (opts.who || "client") + " to send WhatsApp messages.");
    const sel = el("select", { "aria-label": "WhatsApp message" }, templates.map((t, i) => el("option", { value: i }, t.label)));
    const txt = el("textarea", { rows: 4, maxlength: 2000, "aria-label": "WhatsApp message text" });
    const fill = () => { txt.value = templates[sel.value].text; };
    sel.addEventListener("change", fill); fill();
    const go = el("button", { class: "btn small wa-btn", type: "button", onclick: () => {
      const url = waLink(phone, txt.value.trim());
      if (url) window.open(url, "_blank", "noopener");
      if (opts.onSend) opts.onSend(templates[sel.value].label);
    } }, "Open in WhatsApp");
    return el("details", { class: "wa-box" }, el("summary", {}, "WhatsApp " + (opts.name || "") + " · +" + waNumber(phone)),
      el("p", { class: "muted", style: "font-size:.82rem;margin:6px 0" }, "Pick a message, change it if you want, then press the button. WhatsApp opens with it written, you press Send. Free, nothing is sent automatically."),
      sel, txt, go);
  }
  window.P = { api, el, msg, date, size, pill, table, busy, tabs, chatBox, waNumber, waLink, waBox };

  // Log out after 5 minutes with no activity (mouse, keys, touch, scroll).
  // While someone is active, a light check every minute keeps their session alive on the server.
  if (/[?&]timeout=1/.test(location.search)) {
    const main = document.querySelector("main");
    if (main) main.prepend(el("div", { class: "msg ok", style: "max-width:440px;margin:20px auto 0" },
      "You were logged out after 5 minutes without activity. Please log in again."));
  }

  (function idleLogout() {
    const IDLE_MS = 5 * 60 * 1000;
    const isAdmin = location.pathname.startsWith("/portal-admin");
    const back = isAdmin ? "/staff-login?timeout=1" : location.pathname.startsWith("/partner") ? "/partner?timeout=1" : location.pathname.startsWith("/associate") ? "/associate?timeout=1" : "/portal?timeout=1";
    let last = Date.now(), lastPing = Date.now(), done = false;
    const loggedIn = () => { const b = document.getElementById("logoutBtn"); return b && b.offsetParent !== null; };
    const activity = () => {
      last = Date.now();
      if (loggedIn() && Date.now() - lastPing > 60 * 1000) {
        lastPing = Date.now();
        fetch("/api/portal/me", { headers: { "x-portal": "1" }, credentials: "same-origin", cache: "no-store" })
          .then(r => { if (r.status === 401 && !done) { done = true; location.replace(back); } }).catch(() => {});
      }
    };
    ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "wheel"].forEach(ev =>
      window.addEventListener(ev, activity, { passive: true, capture: true }));
    setInterval(async () => {
      if (done || !loggedIn() || Date.now() - last < IDLE_MS) return;
      done = true;
      try { await fetch("/api/portal/logout", { method: "POST", headers: { "x-portal": "1" }, credentials: "same-origin" }); } catch (e) {}
      location.replace(back);
    }, 15 * 1000);
  })();
})();

// A button that only acts when pressed and held (default 2 s): it fills up while held; letting go early does nothing.
// Works with mouse, touch and keyboard (hold Enter or Space).
window.P.holdButton = function (label, onDone, opts) {
  opts = opts || {};
  const ms = opts.ms || 2000;
  const fill = document.createElement("span"); fill.className = "hold-fill";
  const txt = document.createElement("span"); txt.className = "hold-txt"; txt.textContent = label;
  const b = document.createElement("button"); b.type = "button"; b.className = "btn small hold-btn " + (opts.cls || "danger");
  b.title = "Press and hold to confirm"; b.setAttribute("aria-label", label + " – press and hold for " + (ms / 1000) + " seconds");
  b.append(fill, txt);
  let t = null, start = 0, raf = 0, done = false;
  const reset = () => { clearTimeout(t); cancelAnimationFrame(raf); t = null; if (!done) { fill.style.width = "0%"; txt.textContent = label; } };
  const tick = () => { const p = Math.min(1, (Date.now() - start) / ms); fill.style.width = (p * 100) + "%"; if (p < 1 && t) raf = requestAnimationFrame(tick); };
  const begin = ev => {
    if (done || t || b.disabled) return; if (ev && ev.cancelable) ev.preventDefault();
    start = Date.now(); txt.textContent = opts.holding || "Keep holding…"; raf = requestAnimationFrame(tick);
    t = setTimeout(async () => { t = null; done = true; fill.style.width = "100%"; txt.textContent = opts.working || "Cancelling…"; b.disabled = true;
      try { await onDone(); } catch (e) { done = false; b.disabled = false; reset(); alert(e.message); } }, ms);
  };
  b.addEventListener("pointerdown", begin);
  ["pointerup", "pointerleave", "pointercancel"].forEach(e => b.addEventListener(e, reset));
  b.addEventListener("keydown", e => { if ((e.key === "Enter" || e.key === " ") && !e.repeat) begin(e); });
  b.addEventListener("keyup", e => { if (e.key === "Enter" || e.key === " ") reset(); });
  b.addEventListener("click", e => e.preventDefault());
  b.addEventListener("contextmenu", e => e.preventDefault());
  return b;
};
