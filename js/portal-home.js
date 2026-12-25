// Client portal home: side menu (desktop), "your team" contact cards and a grid of tiles with live counts.
// It reuses the existing tabs: a tile or a menu item just opens the matching tab.
(function () {
  const { el } = window.P;
  const $ = id => document.getElementById(id);
  const dash = $("dash"); if (!dash) return;
  const NS = "http://www.w3.org/2000/svg";

  // simple line icons (24x24), navy lines with a gold accent shape
  const ICONS = {
    home: ["M3 11l9-7 9 7", "M5 10v10h14V10", "@M10 20v-5h4v5"],
    action: ["M4 4h16v12H8l-4 4z", "@M12 7v4", "@M12 13.5v.5"],
    work: ["M9 3h6v3H9z", "M6 5H4v16h16V5h-2", "@M8 13l2.5 2.5L16 10"],
    docs: ["M6 3h8l4 4v14H6z", "M14 3v4h4", "@M12 17v-6", "@M9.5 13.5L12 11l2.5 2.5"],
    chat: ["M4 5h16v11H9l-5 4z", "@M8 9h8", "@M8 12h5"],
    orders: ["M5 4h14v17l-3-2-2 2-2-2-2 2-2-2-3 2z", "@M9 9h6", "@M9 13h6"],
    invoice: ["M6 3h12v18H6z", "@M14.5 8.5c-.5-1-1.5-1.5-2.5-1.5-1.4 0-2.5.8-2.5 2 0 2.8 5 1.4 5 4.2 0 1.2-1.1 2-2.5 2-1 0-2-.5-2.5-1.5", "@M12 6v1", "@M12 15.2v1"],
    new: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "@M12 8v8", "@M8 12h8"],
    deadline: ["M4 6h16v15H4z", "M4 10h16", "M8 3v5", "M16 3v5", "@M12 13v3l2 1.5"],
    letter: ["M6 3h12v18H6z", "M9 8h6", "M9 11h6", "@M9 16c1-1.5 2-1.5 3 0s2 1.5 3 0"],
    refer: ["M4 10h16v4H4z", "M6 14v7h12v-7", "M12 10v11", "@M12 10c-1-3-5-4-5-1.5S10 10 12 10c2 0 5-.5 5-1.5S13 7 12 10z"],
    phone: ["M7 3h10v18H7z", "M11 18h2", "@M10 7h4"],
  };
  function icon(name) {
    const s = document.createElementNS(NS, "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.setAttribute("class", "ph-ic");
    (ICONS[name] || ICONS.home).forEach(d => {
      const p = document.createElementNS(NS, "path");
      p.setAttribute("d", d.replace(/^@/, "")); p.setAttribute("class", d[0] === "@" ? "acc" : "");
      s.append(p);
    });
    return s;
  }

  // ---------- layout: side menu + main column ----------
  const tabsBar = dash.querySelector(".tabs");
  const home = el("div", { class: "tab", id: "tHome" }, el("div", { id: "phTeam", class: "ph-team" }), el("div", { id: "phTiles", class: "ph-tiles" }));
  const homeBtn = el("button", { role: "tab", "aria-selected": "true", "data-tab": "tHome", type: "button" }, "Home");
  tabsBar.prepend(homeBtn);
  // home sits above the action cards, like a dashboard; the cards follow under "Needs your attention"
  $("deadlineBox").before(home);
  // the progress tracker shows on Home (above the tiles) and at the top of "Your work & status"
  const track = $("trackBox");
  const trackTo = tab => { if (!track) return; if (tab === "tServices") $("tServices").prepend(track); else $("phTiles").before(track); };
  trackTo("tHome");
  if ($("taxBox")) track.before($("taxBox"));
  const attn = el("h2", { class: "ph-attn hide", id: "phAttn" }, "Needs your attention");
  $("actionBox").before(attn);
  // the old first tab is no longer the one open at the start
  tabsBar.querySelectorAll("[data-tab]").forEach(b => { if (b !== homeBtn) { b.setAttribute("aria-selected", "false"); $(b.dataset.tab).classList.add("hide"); } });
  const btnIcons = { tHome: "home", tServices: "work", tDocs: "docs", tChat: "chat", tOrders: "orders", tNew: "new", tRefer: "refer", tAccount: "phone" };
  tabsBar.querySelectorAll("[data-tab]").forEach(b => {
    b.prepend(icon(btnIcons[b.dataset.tab]));
    b.textContent && (b.lastChild.nodeType === 3 && (b.lastChild.textContent = b.lastChild.textContent.replace(/^🎁\s*/, "")));
    b.addEventListener("click", () => { if (b.dataset.tab !== "tHome" && window.innerWidth < 900) dash.querySelector(".ph-main").scrollIntoView({ behavior: "smooth", block: "start" }); });
  });
  // tabs are wired by portal.js before this file runs, so wire the new Home button the same way
  homeBtn.addEventListener("click", () => {
    trackTo("tHome");
    attn.classList.toggle("hide", !$("actionBox").children.length);
    tabsBar.querySelectorAll("[data-tab]").forEach(x => { x.setAttribute("aria-selected", x === homeBtn ? "true" : "false"); $(x.dataset.tab).classList.toggle("hide", x !== homeBtn); });
  });
  tabsBar.querySelectorAll("[data-tab]").forEach(b => { if (b !== homeBtn) b.addEventListener("click", () => { if (b.dataset.tab === "tServices") trackTo("tServices"); homeBtn.setAttribute("aria-selected", "false"); home.classList.add("hide"); attn.classList.add("hide"); }); });

  const side = el("aside", { class: "ph-side" }, el("div", { class: "ph-side-head" }, el("img", { src: "/img/mark.jpg", alt: "" }), el("b", {}, "Client portal")));
  const main = el("div", { class: "ph-main" });
  const shell = el("div", { class: "ph-shell" }, side, main);
  [...dash.childNodes].forEach(n => main.append(n));
  side.append(tabsBar);
  dash.append(shell);
  tabsBar.classList.add("ph-nav"); tabsBar.setAttribute("aria-orientation", "vertical");

  const open = tab => { const b = tabsBar.querySelector('[data-tab="' + tab + '"]'); if (b) b.click(); };
  const scrollTo = id => { const n = $(id); if (n) n.scrollIntoView({ behavior: "smooth", block: "start" }); };

  // ---------- your team ----------
  const TEAM = [
    { role: "Your accountant", name: "Sheryar Ahmed ACA", email: "sheryar@nextgenca.co.uk", phone: "+44 7591 246395" },
    { role: "Practice manager", name: "Fiza Gillani", email: "fiza@nextgenca.co.uk" },
  ];
  $("phTeam").replaceChildren(...TEAM.map(t => el("div", { class: "ph-person" },
    el("small", {}, t.role), el("b", {}, t.name),
    el("a", { href: "mailto:" + t.email }, "✉ " + t.email),
    t.phone ? el("a", { href: "https://wa.me/" + t.phone.replace(/\D/g, ""), target: "_blank", rel: "noopener" }, "✆ " + t.phone + " (WhatsApp)") : "")));

  // ---------- tiles ----------
  function render(d) {
    const c = d.client || {};
    const actions = $("actionBox") ? $("actionBox").children.length : 0;
    const openWork = d.services.filter(s => !["Completed", "Submitted"].includes(s.status)).length;
    const todo = d.checklist.filter(x => !x.done_at).length;
    const toApprove = d.documents.filter(x => x.needs_approval && !x.approved_at).length;
    const unpaid = d.invoices.filter(i => i.status === "unpaid").length;
    const openOrders = d.orders.filter(o => ["New", "Accepted", "In progress"].includes(o.status)).length;
    const unread = Number(($("chatBadge") && !$("chatBadge").classList.contains("hide") && $("chatBadge").textContent) || 0) || 0;
    const letters = d.engagements.filter(e => e.status === "signed").length;
    const deadlines = $("deadlineBox") && $("deadlineBox").children.length;
    const tile = (ic, label, sub, count, go, extra) => el("button", { class: "ph-tile" + (extra && extra.hot ? " hot" : ""), type: "button", onclick: go },
      count ? el("span", { class: "ph-badge", "aria-label": count + " to look at" }, String(count)) : "",
      el("span", { class: "ph-icwrap" }, icon(ic)),
      el("b", {}, label), sub ? el("small", {}, sub) : "",
      extra && extra.tag ? el("span", { class: "ph-tag" }, extra.tag) : "");
    const tiles = [
      tile("action", "Action needed", actions ? actions + " thing" + (actions > 1 ? "s" : "") + " for you" : "Nothing for you right now", actions, () => scrollTo("actionBox"), { hot: actions > 0 }),
      tile("work", "Work & status", openWork ? openWork + " in progress" : d.services.length ? "All done" : "Nothing yet", openWork, () => open("tServices")),
      tile("docs", "Upload documents", todo ? todo + " still needed" : toApprove ? toApprove + " to approve" : d.documents.length + " on file", todo + toApprove, () => open("tDocs")),
      tile("letter", "HMRC letter?", "Send us a photo", 0, () => { open("tDocs"); $("hmrcBox").open = true; setTimeout(() => scrollTo("hmrcBox"), 60); }),
      tile("chat", "Messages", unread ? unread + " new" : "Ask us anything", unread, () => open("tChat")),
      tile("invoice", "Invoices & payments", unpaid ? unpaid + " to pay" : "All paid", unpaid, () => open("tOrders"), { hot: unpaid > 0 }),
      tile("orders", "My orders", openOrders ? openOrders + " open" : d.orders.length + " placed", openOrders, () => open("tOrders")),
      tile("new", "Order a service", "Fixed fee, reply within 1 hour", 0, () => open("tNew")),
      deadlines ? tile("deadline", "Tax deadlines", "Your next dates", 0, () => scrollTo("deadlineBox")) : null,
      tile("letter", "Engagement letters", letters ? letters + " signed" : "None yet", 0, () => { open("tOrders"); setTimeout(() => { const h = [...document.querySelectorAll("#ordersBox h3")].find(x => /agreements/i.test(x.textContent)); if (h) h.scrollIntoView({ behavior: "smooth" }); }, 50); }),
      tile("refer", "Refer a friend", "Thank-you reward", 0, () => open("tRefer"), { tag: "NEW" }),
      tile("phone", "App & security", "Install, Face ID, alerts", 0, () => open("tAccount")),
    ].filter(Boolean);
    $("phTiles").replaceChildren(...tiles);
    attn.classList.toggle("hide", !actions || home.classList.contains("hide"));
    const st = $("stats"); if (st) st.classList.add("ph-hidden");
    shell.classList.toggle("ph-locked", !!tabsBar.classList.contains("hide-locked"));
    // menu badges
    const mark = (tab, n) => { const b = tabsBar.querySelector('[data-tab="' + tab + '"]'); if (!b) return; let s = b.querySelector(".ph-mbadge"); if (!n) { if (s) s.remove(); return; } if (!s) { s = el("span", { class: "ph-mbadge" }); b.append(s); } s.textContent = n; };
    mark("tDocs", todo + toApprove); mark("tOrders", unpaid);
    void c;
  }
  // ---------- phones: a bar at the bottom, so Documents and Messages are always one tap away ----------
  const BAR = [["tHome", "home", "Home"], ["tDocs", "docs", "Documents"], ["tChat", "chat", "Messages"], ["tServices", "work", "My work"], ["tOrders", "invoice", "Payments"]];
  const barBtns = BAR.map(([tab, ic, label]) => { const b = el("button", { type: "button", onclick: () => { open(tab); if (tab === "tHome") window.scrollTo({ top: 0 }); } }, icon(ic), el("span", {}, label)); b.dataset.go = tab; return b; });
  const bottom = el("nav", { class: "ph-bottom", "aria-label": "Quick menu" }, barBtns);
  dash.append(bottom);
  // cards that ask for a rating or a set-up belong to Home; on every other tab the content comes first
  const where = () => {
    const now = (tabsBar.querySelector('[data-tab][aria-selected="true"]') || homeBtn).dataset.tab;
    shell.classList.toggle("ph-away", now !== "tHome");
    barBtns.forEach(b => { if (b.dataset.go === now) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current"); });
    bottom.classList.toggle("hide", tabsBar.classList.contains("hide") || shell.classList.contains("ph-locked"));
    [["tDocs", "tDocs"], ["tOrders", "tOrders"]].forEach(([go, tab]) => { const m = tabsBar.querySelector('[data-tab="' + tab + '"] .ph-mbadge'); setBadge(go, m ? m.textContent : ""); });
    const cb = $("chatBadge"); setBadge("tChat", cb && !cb.classList.contains("hide") ? cb.textContent : "");
  };
  function setBadge(go, n) { const b = barBtns.find(x => x.dataset.go === go); let s = b.querySelector("i"); if (!n) { if (s) s.remove(); return; } if (!s) { s = el("i"); b.append(s); } if (s.textContent !== String(n)) s.textContent = n; }
  new MutationObserver(where).observe(tabsBar, { subtree: true, attributes: true, attributeFilter: ["aria-selected", "class"], childList: true });
  where();
  window.NGHome = { render: d => { render(d); where(); } };
})();
