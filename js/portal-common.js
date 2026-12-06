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
  // Asks the server for an AI draft and shows it in `box` for the staff member only: the draft, suggested prices from the
  // rate card (never part of the draft), and "Use this draft" which hands the text to use(text). Nothing is sent from here.
  async function aiSuggest(btn, box, url, body, use) {
    btn.disabled = true; const old = btn.textContent; btn.textContent = "Writing a draft…";
    box.classList.remove("hide"); box.replaceChildren(el("p", { class: "muted" }, "The AI is reading the conversation…"));
    try {
      const r = await api(url, { method: "POST", body: body || {} });
      const ta = el("textarea", { class: "ai-draft", rows: 7, "aria-label": "AI draft" }); ta.value = r.draft;
      box.replaceChildren(
        el("p", { class: "ai-head" }, "✨ AI draft – only you can see this. Nothing has been sent."),
        ta,
        r.removedPrice ? el("p", { class: "muted", style: "font-size:.8rem" }, "A sentence with a price was taken out of the draft.") : null,
        el("p", { class: "row", style: "gap:8px;margin:8px 0" },
          el("button", { class: "btn small gold", type: "button", onclick: () => { use(ta.value); box.classList.add("hide"); } }, "Use this draft"),
          el("button", { class: "btn small line", type: "button", onclick: () => box.classList.add("hide") }, "Discard")),
        r.prices && r.prices.length ? el("div", { class: "ai-prices" }, el("b", {}, "Suggested prices – for you only, not in the draft"),
          el("ul", {}, r.prices.map(p => el("li", {}, p.label + ": quote ", el("b", {}, p.quote), " · lowest " + p.lowest + (p.monthly ? " · or " + p.monthly : ""))))) : null);
    } catch (e) { box.replaceChildren(el("p", { class: "msg" }, e.message)); }
    btn.disabled = false; btn.textContent = old;
  }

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
      // a photo, PDF or voice note sent with the message
      let att = null, words = x.body;
      if (x.att && opts.files) {
        const src = opts.files + x.id;
        if (x.att.type.startsWith("image/")) att = el("a", { href: src, target: "_blank", rel: "noopener" }, el("img", { class: "chat-img", src, alt: x.att.name, loading: "lazy" }));
        else if (x.att.type.startsWith("audio/")) att = el("audio", { class: "chat-audio", controls: true, preload: "metadata", src });
        else att = el("a", { class: "chat-file", href: src, target: "_blank", rel: "noopener" }, "📎 " + x.att.name);
        if (words === "Voice note" || words === "Photo" || words === x.att.name) words = "";
      }
      const node = el("div", { class: "chat-msg " + (x.side === mine ? "mine" : "theirs") }, att, words ? el("div", { class: "chat-body" }, words) : null, meta);
      // staff can take back their own message (opts.del = base URL)
      if (opts.del && x.side === mine) meta.append(" · ", el("button", { class: "chat-del", type: "button", onclick: async () => {
        if (!confirm("Delete this message for good? The client will no longer see it.")) return;
        try { await api(opts.del + x.id, { method: "DELETE" }); node.remove(); ticks.delete(x.id); } catch (e) { msg(m, e.message); }
      } }, "Delete"));
      list.append(node);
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
    // ---- photos / PDFs (📎) and voice notes (🎤), where the chat allows files (opts.files)
    const attachUrl = url.replace(/\/chat(\?|$)/, "/chat/attach$1");
    async function sendFile(file) {
      if (file.size > 10 * 1024 * 1024) { msg(m, "Files in the chat must be 10 MB or smaller."); return; }
      const fd = new FormData(); fd.append("file", file, file.name); if (txt.value.trim()) fd.append("text", txt.value.trim());
      send.disabled = true; msg(m, "Sending…", true);
      try { await api(attachUrl, { method: "POST", body: fd }); txt.value = ""; msg(m, ""); await pull(); list.scrollTop = list.scrollHeight; }
      catch (e) { msg(m, e.message); }
      send.disabled = false;
    }
    const pick = el("input", { type: "file", accept: "image/jpeg,image/png,image/webp,application/pdf,audio/*", class: "hide", "aria-label": "Attach a photo or file" });
    pick.addEventListener("change", () => { if (pick.files[0]) sendFile(pick.files[0]); pick.value = ""; });
    const clip = el("button", { class: "btn line chat-tool", type: "button", title: "Send a photo or PDF", "aria-label": "Send a photo or PDF", onclick: () => pick.click() }, "📎");
    const canRec = !!(window.MediaRecorder && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
    const mic = el("button", { class: "btn line chat-tool", type: "button", title: "Record a voice note", "aria-label": "Record a voice note" }, "🎤");
    let rec = null, recTimer = null, recCancelled = false;
    const recBar = el("div", { class: "rec-bar hide", role: "status" });
    mic.addEventListener("click", async () => {
      if (rec) { rec.stop(); return; }
      let stream;
      try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
      catch (e) { msg(m, "The microphone is not allowed. Allow it for this site in your phone or browser settings."); return; }
      const type = ["audio/webm", "audio/mp4", "audio/ogg"].find(t => MediaRecorder.isTypeSupported(t)) || "";
      const chunks = []; let secs = 0;
      rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      rec.ondataavailable = ev => { if (ev.data.size) chunks.push(ev.data); };
      rec.onstop = () => {
        clearInterval(recTimer); stream.getTracks().forEach(t => t.stop());
        mic.textContent = "🎤"; mic.classList.remove("rec"); const r = rec; rec = null;
        const mt = (r.mimeType || type || "audio/webm").split(";")[0], ext = mt.includes("mp4") ? "m4a" : mt.includes("ogg") ? "ogg" : "webm";
        const blob = new Blob(chunks, { type: mt });
        if (recCancelled) { recCancelled = false; msg(m, "Voice note discarded.", true); return; }
        if (blob.size < 800) { msg(m, "That was too short – press 🎤, speak, then press stop."); return; }
        // never sent by itself: the person chooses Send or Discard
        const file = new File([blob], "voice-note." + ext, { type: mt });
        const len = Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0");
        recBar.replaceChildren(el("span", {}, "🎤 Voice note recorded (" + len + "). Send it?"),
          el("button", { class: "btn small gold", type: "button", onclick: () => { recBar.replaceChildren(); recBar.classList.add("hide"); sendFile(file); } }, "Send voice note"),
          el("button", { class: "btn small line", type: "button", onclick: () => { recBar.replaceChildren(); recBar.classList.add("hide"); msg(m, "Voice note discarded.", true); } }, "Discard"));
        recBar.classList.remove("hide"); msg(m, "");
      };
      rec.start(); mic.classList.add("rec"); mic.textContent = "■ 0:00"; msg(m, "");
      recBar.replaceChildren(el("span", {}, "Recording… press ■ when you have finished. Nothing is sent until you choose Send."),
        el("button", { class: "btn small line", type: "button", onclick: () => { recCancelled = true; if (rec) rec.stop(); recBar.replaceChildren(); recBar.classList.add("hide"); } }, "Cancel"));
      recBar.classList.remove("hide");
      recTimer = setInterval(() => { secs++; mic.textContent = "■ " + Math.floor(secs / 60) + ":" + String(secs % 60).padStart(2, "0"); if (secs >= 180 && rec) rec.stop(); }, 1000);
    });
    // staff only: "Suggest reply" – an AI draft shown in its own panel; nothing is sent until the person presses Use, edits and Send
    const aiBox = el("div", { class: "ai-box hide" });
    const aiBtn = opts.suggest ? el("button", { class: "btn line small ai-btn", type: "button" }, "✨ Suggest reply") : null;
    if (aiBtn) aiBtn.addEventListener("click", () => aiSuggest(aiBtn, aiBox, typeof opts.suggest === "function" ? opts.suggest() : opts.suggest, {}, d => { txt.value = d; txt.focus(); }));
    send.addEventListener("click", post);
    txt.addEventListener("keydown", ev => { if (ev.key === "Enter" && !ev.shiftKey) { ev.preventDefault(); post(); } });
    function start() { stop(); pull(); timer = setInterval(pull, 5000); }
    function stop() { if (timer) clearInterval(timer); timer = null; if (rec) rec.stop(); }
    return { node: el("div", { class: "chat" }, pres, list, el("div", { class: "chat-send" }, opts.files ? [pick, clip, canRec ? mic : null] : null, txt, send), recBar, aiBtn ? el("p", { style: "margin:8px 0 0" }, aiBtn) : null, aiBox, m), start, stop };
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

  // Round countdown clock for a deadline: the ring empties as the date gets close (full = 90+ days away).
  // Green over 45 days, gold 15-45, orange 14 or less, red when overdue; a tick when filed.
  function dueRing(days, opts) {
    opts = opts || {};
    const size = opts.size || 54, sw = Math.max(4, Math.round(size / 10)), r = (size - sw) / 2, C = 2 * Math.PI * r;
    const done = !!opts.done, late = !done && days < 0;
    const tone = done ? "done" : late ? "late" : days <= 14 ? "soon" : days <= 45 ? "mid" : "ok";
    const frac = done ? 1 : late ? 1 : Math.max(0.03, Math.min(1, days / 90));
    const big = done ? "\u2713" : late ? String(-days) : String(days);
    const small = done ? "filed" : late ? "late" : days === 0 ? "today" : days === 1 ? "day" : "days";
    const box = document.createElement("span");
    box.className = "due-ring " + tone;
    box.style.width = box.style.height = size + "px";
    box.title = done ? "Filed" : late ? "Overdue by " + (-days) + " days" : days + " days left";
    box.innerHTML = '<svg viewBox="0 0 ' + size + ' ' + size + '" width="' + size + '" height="' + size + '" aria-hidden="true">' +
      '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke-width="' + sw + '" class="tr"/>' +
      '<circle cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" fill="none" stroke-width="' + sw + '" stroke-linecap="round" class="fg"' +
      ' stroke-dasharray="' + C.toFixed(2) + '" stroke-dashoffset="' + (C * (1 - frac)).toFixed(2) + '" transform="rotate(-90 ' + size / 2 + ' ' + size / 2 + ')"/></svg>' +
      '<span class="n"><b></b><small></small></span>';
    box.querySelector("b").textContent = big; box.querySelector("small").textContent = small;
    return box;
  }
  window.P = { api, el, msg, date, size, pill, table, busy, tabs, aiSuggest, chatBox, waNumber, waLink, waBox, dueRing };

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
      // "Keep this computer signed in" (staff, Settings): no idle log-out here; the server decides who may have it
      let keep = false; try { keep = isAdmin && localStorage.getItem("ng_keep") === "1"; } catch (e) {}
      if (keep) return;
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
