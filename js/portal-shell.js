// Shared dashboard layout for the partner and associate portals: side menu (desktop) or scroll strip (phone),
// a Home page with "your team" cards and tiles with counts, and one section shown at a time.
// Styles come from /css/portal-home.css (same look as the client portal).
(function () {
  const { el } = window.P;
  const NS = "http://www.w3.org/2000/svg";
  const ICONS = {
    home: ["M3 11l9-7 9 7", "M5 10v10h14V10", "@M10 20v-5h4v5"],
    action: ["M4 4h16v12H8l-4 4z", "@M12 7v4", "@M12 13.5v.5"],
    work: ["M9 3h6v3H9z", "M6 5H4v16h16V5h-2", "@M8 13l2.5 2.5L16 10"],
    docs: ["M6 3h8l4 4v14H6z", "M14 3v4h4", "@M12 17v-6", "@M9.5 13.5L12 11l2.5 2.5"],
    chat: ["M4 5h16v11H9l-5 4z", "@M8 9h8", "@M8 12h5"],
    new: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "@M12 8v8", "@M8 12h8"],
    wallet: ["M3 7h16v13H3z", "M3 7l12-4v4", "@M15 12h6v4h-6z"],
    money: ["M6 3h12v18H6z", "@M14.5 8.5c-.5-1-1.5-1.5-2.5-1.5-1.4 0-2.5.8-2.5 2 0 2.8 5 1.4 5 4.2 0 1.2-1.1 2-2.5 2-1 0-2-.5-2.5-1.5", "@M12 6v1", "@M12 15.2v1"],
    statement: ["M5 4h14v17l-3-2-2 2-2-2-2 2-2-2-3 2z", "@M9 9h6", "@M9 13h6"],
    letter: ["M6 3h12v18H6z", "M9 8h6", "M9 11h6", "@M9 16c1-1.5 2-1.5 3 0s2 1.5 3 0"],
    code: ["M4 5h16v14H4z", "@M9 10l-2 2 2 2", "@M15 10l2 2-2 2"],
    lock: ["M6 11h12v10H6z", "M9 11V8a3 3 0 0 1 6 0v3", "@M12 15v2"],
    clock: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "@M12 7v5l3 2"],
    done: ["M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z", "@M8 12.5l2.5 2.5L16 9.5"],
    offer: ["M4 9h16v11H4z", "M8 9V6a4 4 0 0 1 8 0v3", "@M12 13v3"],
  };
  function icon(name) {
    const s = document.createElementNS(NS, "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("aria-hidden", "true"); s.setAttribute("class", "ph-ic");
    (ICONS[name] || ICONS.home).forEach(d => { const p = document.createElementNS(NS, "path"); p.setAttribute("d", d.replace(/^@/, "")); if (d[0] === "@") p.setAttribute("class", "acc"); s.append(p); });
    return s;
  }
  const TEAM = [
    { role: "Your contact at NextGen", name: "Sheryar Ahmed ACA", email: "sheryar@nextgenca.co.uk", phone: "+44 7591 246395" },
    { role: "Practice manager", name: "Fiza Gillani", email: "fiza@nextgenca.co.uk" },
  ];
  const state = {};
  let live = null; // { key, panes, btns, main }

  function open(id) {
    if (!live) return;
    if (!live.panes[id]) id = "home";
    state[live.key] = id;
    Object.entries(live.panes).forEach(([k, p]) => p.classList.toggle("hide", k !== id));
    Object.entries(live.btns).forEach(([k, b]) => b.setAttribute("aria-selected", k === id ? "true" : "false"));
    const r = live.main.getBoundingClientRect();
    if (r.top < 0 || window.innerWidth < 900) live.main.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // opts: key, title, subtitle, top (nodes always shown), sections [{ id, label, icon, badge, nodes }], tiles [{ icon, label, sub, count, hot, tag, open }]
  function build(opts) {
    const cur = state[opts.key] || "home";
    const nav = el("div", { class: "tabs ph-nav", role: "tablist", "aria-orientation": "vertical" });
    const main = el("div", { class: "ph-main" });
    const panes = {}, btns = {};
    const tile = t => el("button", { class: "ph-tile" + (t.hot ? " hot" : ""), type: "button", onclick: () => typeof t.open === "function" ? t.open() : open(t.open) },
      t.count ? el("span", { class: "ph-badge", "aria-label": t.count + " to look at" }, String(t.count)) : "",
      el("span", { class: "ph-icwrap" }, icon(t.icon)), el("b", {}, t.label), t.sub ? el("small", {}, t.sub) : "", t.tag ? el("span", { class: "ph-tag" }, t.tag) : "");
    const team = el("div", { class: "ph-team" }, TEAM.map(t => el("div", { class: "ph-person" }, el("small", {}, t.role), el("b", {}, t.name),
      el("a", { href: "mailto:" + t.email }, "✉ " + t.email),
      t.phone ? el("a", { href: "https://wa.me/" + t.phone.replace(/\D/g, ""), target: "_blank", rel: "noopener" }, "✆ " + t.phone + " (WhatsApp)") : "")));
    const sections = [{ id: "home", label: "Home", icon: "home", nodes: [team, el("div", { class: "ph-tiles" }, opts.tiles.filter(Boolean).map(tile))].concat(opts.homeExtra || []) }].concat(opts.sections.filter(Boolean));
    sections.forEach(s => {
      const b = el("button", { role: "tab", type: "button", "aria-selected": s.id === cur ? "true" : "false", onclick: () => open(s.id) }, icon(s.icon), s.label, s.badge ? el("span", { class: "ph-mbadge" }, String(s.badge)) : "");
      nav.append(b); btns[s.id] = b;
      const p = el("div", { class: "ph-pane" + (s.id === cur ? "" : " hide") }, (s.nodes || []).filter(Boolean)); panes[s.id] = p; main.append(p);
    });
    if (!panes[cur]) { panes.home.classList.remove("hide"); btns.home.setAttribute("aria-selected", "true"); }
    const head = el("div", { class: "ph-head" }, el("div", {}, el("h1", {}, opts.title), opts.subtitle ? el("p", { class: "muted" }, opts.subtitle) : ""), opts.headRight || "");
    main.prepend(head, ...(opts.top || []).filter(Boolean));
    const side = el("aside", { class: "ph-side" }, el("div", { class: "ph-side-head" }, el("img", { src: "/img/mark.jpg", alt: "" }), el("b", {}, opts.portalName || "Portal")), nav);
    live = { key: opts.key, panes, btns, main };
    return el("div", { class: "ph-shell" }, side, main);
  }
  window.PShell = { build, open, icon, current: key => state[key] || "home" };
})();
