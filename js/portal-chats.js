// Admin: Chat tab – every client's portal chat in one place. Pick a client, then the order to talk about
// (General or one of their orders); each order has its own conversation.
(function () {
  const { api, el, when } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("chatsList")) return;
  const tab = document.querySelector('[data-tab="tChats"]');
  let threads = [], cur = null, topic = "general", chat = null, loaded = false;

  async function loadThreads() {
    try {
      threads = (await api("/api/admin/chat/threads")).items; loaded = true; drawList();
      const n = threads.reduce((t, x) => t + (x.unread || 0), 0);
      $("chatsCount").textContent = n ? "(" + n + ")" : "";
    } catch (e) { $("chatsList").replaceChildren(el("p", { class: "msg err" }, e.message)); }
  }
  const df = window.P.dateFilter($("chatsDate"), () => drawList());
  function drawList() {
    const q = $("chatsSearch").value.trim().toLowerCase();
    const rows = threads.filter(t => !q || [t.name, t.company, t.email].join(" ").toLowerCase().includes(q)).filter(t => df.ok(t.last_at));
    $("chatsList").replaceChildren(...(rows.length ? rows.map(t => el("button", { type: "button", class: "ct-item" + (cur && cur.id === t.id ? " on" : ""), onclick: () => openClient(t) },
      el("span", { class: "ct-top" }, el("b", {}, t.name, t.online ? el("span", { class: "ct-dot", title: "Online now" }) : ""), t.unread ? el("span", { class: "ct-badge" }, String(t.unread)) : ""),
      t.last_at ? el("small", { class: "muted" }, when(t.last_at)) : "", t.company ? el("small", { class: "muted" }, t.company) : "",
      el("small", { class: "ct-last" }, t.last_body ? (t.last_side === "firm" ? "You: " : "") + t.last_body : "No messages yet"))) : [el("p", { class: "muted", style: "padding:12px" }, "No clients found.")]));
  }
  async function openClient(t, tp) {
    cur = t; topic = tp || "general"; drawList();
    $("chatsPane").classList.add("open");
    await drawThread();
  }
  async function drawThread() {
    if (chat) chat.stop();
    const box = $("chatsThread");
    let topics = [];
    try { topics = (await api("/api/admin/clients/" + cur.id + "/chat/topics")).items; } catch (e) { /* general only */ }
    chat = window.P.chatBox("/api/admin/clients/" + cur.id + "/chat?topic=" + encodeURIComponent(topic), "firm", Object.assign({ files: "/api/admin/clients/" + cur.id + "/chat/file/", del: "/api/admin/clients/" + cur.id + "/chat/", suggest: "/api/admin/clients/" + cur.id + "/chat/suggest?topic=" + encodeURIComponent(topic) },
      { clientName: cur.name, placeholder: "Write to " + cur.name + (topic === "general" ? "…" : " about this order…"), empty: topic === "general" ? "No general messages yet." : "No messages about this order yet.", onNew: () => setTimeout(loadThreads, 300) }));
    box.replaceChildren(
      el("div", { class: "ct-head" },
        el("button", { type: "button", class: "btn small line ct-back", onclick: () => { $("chatsPane").classList.remove("open"); if (chat) chat.stop(); } }, "← Clients"),
        el("div", { style: "min-width:0" }, el("h3", { style: "margin:0" }, cur.name), el("small", { class: "muted" }, [cur.company, cur.email].filter(Boolean).join(" · "))),
        el("button", { type: "button", class: "btn small", onclick: () => window.ngOpenClient && window.ngOpenClient(cur.id) }, "Open client")),
      el("div", { class: "ct-topics", role: "tablist", "aria-label": "Order" }, topics.map(x => el("button", { type: "button", role: "tab", "aria-selected": x.key === topic ? "true" : "false", class: "ct-topic" + (x.key === topic ? " on" : ""), onclick: () => { topic = x.key; drawThread(); } },
        el("b", {}, x.label), el("small", {}, x.key === "general" ? (x.n ? x.n + " messages" : "Anything else") : x.sub + (x.n ? " · " + x.n + " msg" : "")), x.unread ? el("span", { class: "ct-badge" }, String(x.unread)) : ""))),
      chat.node);
    chat.start();
    setTimeout(loadThreads, 800);
  }
  // from a phone notification: open this client's chat (and order)
  window.ngOpenChat = async (id, tp) => {
    tab.click(); await loadThreads();
    const t = threads.find(x => x.id === id); if (t) openClient(t, tp);
  };
  let t;
  $("chatsSearch").addEventListener("input", () => { clearTimeout(t); t = setTimeout(drawList, 150); });
  tab.addEventListener("click", () => loadThreads());
  // stop polling when another tab is opened
  document.querySelectorAll(".tabs [data-tab]").forEach(b => { if (b !== tab) b.addEventListener("click", () => { if (chat) chat.stop(); }); });
  document.addEventListener("admin-refresh", () => { if (loaded) loadThreads(); });
  const first = setInterval(() => { if (!$("app").classList.contains("hide")) { clearInterval(first); loadThreads(); } }, 800);
  setInterval(() => { if (!document.hidden && !$("app").classList.contains("hide")) loadThreads(); }, 30000);
})();
