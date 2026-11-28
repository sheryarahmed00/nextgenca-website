// Admin: Enquiries & Calls tab. All values inserted with textContent via P.el.
(function () {
  const { api, el, msg, pill } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("tEnquiries")) return;
  let loaded = false, statuses = [], items = [], view = "active";

  const now = () => Date.now();
  const t = v => (v ? new Date(v).getTime() : 0);
  function day(v) {
    if (!v) return "";
    return new Date(v).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
  }
  function dayTime(v) {
    if (!v) return "";
    const d = new Date(v);
    return day(v) + ", " + d.toLocaleTimeString("en-GB", { hour: "numeric", minute: "2-digit", hour12: true }).replace(" ", "");
  }
  function ago(v) {
    const mins = Math.round((now() - t(v)) / 60000);
    if (mins < 60) return mins <= 1 ? "just now" : mins + " min ago";
    const h = Math.round(mins / 60);
    if (h < 24) return h + (h === 1 ? " hour ago" : " hours ago");
    const d = Math.round(h / 24);
    return d === 1 ? "yesterday" : d + " days ago";
  }

  // The latest email from either mailbox
  function lastMail(e) {
    const s = t(e.sheryar_last_at), f = t(e.fiza_last_at);
    if (!s && !f) return null;
    return s >= f
      ? { at: e.sheryar_last_at, from: e.sheryar_last_from, who: "Sheryar" }
      : { at: e.fiza_last_at, from: e.fiza_last_from, who: "Fiza" };
  }
  const callUpcoming = e => e.call_at && t(e.call_at) > now();
  const WON = ["Paid", "Draft shared", "Draft approved", "Completed"];
  const completed = e => e.status === "Completed";
  const won = e => WON.includes(e.status) && !completed(e);
  const lost = e => e.status === "Lost";
  const notLead = e => e.status === "Not a lead";
  const closed = e => won(e) || completed(e) || lost(e) || notLead(e);
  const waiting = e => { const m = lastMail(e); return !closed(e) && m && m.from === "Client"; };
  // we wrote last, more than 3 days ago, no call coming up
  const noReply = e => { const m = lastMail(e); return !closed(e) && !callUpcoming(e) && m && m.from !== "Client" && now() - t(m.at) > 3 * 864e5; };
  const active = e => !closed(e) && !noReply(e);
  const STAGES = [
    ["active", "Active", active],
    ["noreply", "No reply", noReply],
    ["won", "Closed – won", won],
    ["done", "Completed", completed],
    ["lost", "Closed – lost", lost],
    ["notlead", "Not a lead", notLead],
    ["all", "All", () => true],
  ];

  // One plain sentence: what to do next
  function nextStep(e) {
    if (e.status === "Not a lead") return ["calm", "Not a lead"];
    if (e.status === "Lost") return ["calm", "Closed – lost"];
    if (e.status === "Completed") return ["ok", "Completed"];
    if (callUpcoming(e)) return ["ok", "Call " + dayTime(e.call_at) + (e.call_with ? " with " + e.call_with : "")];
    const m = lastMail(e);
    if (waiting(e)) return ["warn", "Client is waiting for a reply (" + ago(m.at) + ")"];
    if (e.status === "Paid") return ["ok", "Paid – start the work"];
    if (e.status === "Draft shared") return ["calm", "Draft shared – waiting for the client to approve"];
    if (e.status === "Draft approved") return ["ok", "Draft approved – file it"];
    if (e.status === "Quote sent" || e.status === "Engagement sent") return ["calm", e.status + " – waiting for client"];
    if (noReply(e)) return ["warn", "No reply from client since " + day(m.at) + " – follow up?"];
    if (m) return ["calm", "We replied " + ago(m.at)];
    if (e.form_at) return ["warn", "New enquiry – not answered yet"];
    return ["calm", "No action needed"];
  }

  const emails = n => n === 1 ? "1 email" : n + " emails";
  function steps(e) {
    const m = lastMail(e);
    return el("div", { class: "enq-steps" },
      el("span", { class: e.form_at ? "done" : "" }, e.form_at ? "Form " + day(e.form_at) : "No form"),
      el("span", { class: e.call_at ? "done" : "" }, e.call_at ? "Call " + day(e.call_at) : "No call"),
      el("span", { class: m ? "done" : "" }, m ? emails((e.sheryar_count || 0) + (e.fiza_count || 0)) : "No emails"));
  }

  function mailBox(e, who, key) {
    const at = e[key + "_last_at"];
    return el("div", { class: "enq-box" },
      el("h4", {}, who + "'s email"),
      at ? [
        el("p", {}, "Last email: ", el("b", {}, dayTime(at)), " (" + ago(at) + ")"),
        el("p", {}, "Last message from: ", el("b", {}, e[key + "_last_from"] === "Client" ? "the client" : who)),
        e[key + "_count"] ? el("p", {}, "Emails so far: " + e[key + "_count"]) : "",
        e[key + "_said"] ? el("div", { class: "enq-quote" }, e[key + "_said"]) : "",
        e[key + "_link"] ? el("p", { style: "margin-top:8px" }, el("a", { href: e[key + "_link"], target: "_blank", rel: "noopener noreferrer" }, "Open the email in " + who + "'s Gmail →")) : "",
      ] : el("p", { class: "muted" }, "No emails with this client."));
  }

  // what the enquiry is about: the service from the form, otherwise the subject of the latest email
  function topic(e) {
    if (e.service) return e.service;
    const said = (t(e.fiza_last_at) > t(e.sheryar_last_at) ? e.fiza_said : e.sheryar_said) || e.fiza_said || e.sheryar_said || "";
    return said.split(" – ")[0].replace(/^((re|fwd?):\s*)+/i, "").trim().slice(0, 90);
  }

  function row(e) {
    const [cls, text] = nextStep(e);
    const st = el("select", { "aria-label": "Status" }, statuses.map(s => el("option", { value: s, selected: s === e.status }, s)));
    const notes = el("textarea", { "aria-label": "Notes", placeholder: "Notes for the team", maxlength: "3000" });
    notes.value = e.notes || "";
    const m = el("div", { class: "m", role: "status" });
    const save = el("button", { class: "btn small", type: "button", onclick: async () => {
      save.disabled = true;
      try {
        await api("/api/admin/enquiries/" + e.id, { method: "PUT", body: { status: st.value, notes: notes.value } });
        e.status = st.value; e.notes = notes.value;
        msg(m, "Saved.", true);
        render();
      } catch (err) { msg(m, err.message); }
      save.disabled = false;
    } }, "Save");

    const wrap = el("div", { class: "enq-row" });
    const head = el("button", { type: "button", class: "enq-head", "aria-expanded": "false", onclick: () => {
      const open = wrap.classList.toggle("open");
      head.setAttribute("aria-expanded", open ? "true" : "false");
    } },
      el("div", { class: "enq-who" }, el("b", {}, e.name || e.email.split("@")[0]), el("small", {}, e.email)),
      el("div", { class: "enq-svc" }, el("span", { class: "enq-topic", title: topic(e) }, topic(e) || el("span", { class: "muted", style: "font-weight:400" }, "No subject")), steps(e)),
      el("div", { class: "enq-next " + cls }, text, lastMail(e) ? el("small", {}, "Last email " + dayTime(lastMail(e).at)) : ""),
      el("div", { style: "display:flex;gap:10px;align-items:center" }, pill(e.status), el("span", { class: "enq-arrow", "aria-hidden": "true" }, "›")));

    // ----- details: three tabs -----
    const tabBtns = [], panes = [];
    function tab(label, pane) {
      const i = tabBtns.length;
      const b = el("button", { type: "button", role: "tab", class: "enq-tab", "aria-selected": i === 0 ? "true" : "false", onclick: () => {
        tabBtns.forEach((x, j) => x.setAttribute("aria-selected", j === i ? "true" : "false"));
        panes.forEach((x, j) => x.classList.toggle("hide", j !== i));
        if (pane.onshow) pane.onshow();
      } }, label);
      if (i !== 0) pane.classList.add("hide");
      tabBtns.push(b); panes.push(pane);
    }

    // 1. what the client asked (exact words from the website form)
    const askPane = el("div", { class: "enq-pane" },
      e.form_at
        ? [el("p", { class: "muted" }, "Sent through the website form on " + dayTime(e.form_at) + (e.service ? " · Service: " + e.service : "")),
           el("div", { class: "enq-bubble client" },
             el("div", { class: "enq-meta" }, (e.name || "Client") + " wrote:"),
             el("div", { class: "enq-text" }, e.query || "(no message written)"))]
        : el("p", { class: "muted" }, "This client did not use the website form. Their first message is in the Emails tab."),
      el("p", { style: "margin-top:12px" }, "Email: ", el("a", { href: "mailto:" + e.email }, e.email),
        e.phone ? [" · Phone: ", el("a", { href: "tel:" + e.phone.replace(/[^\d+]/g, "") }, e.phone)] : ""));

    // 2. the full email conversation, oldest first, exact wording
    const mailPane = el("div", { class: "enq-pane" }, el("p", { class: "muted" }, "Loading emails…"));
    let mailsLoaded = false;
    mailPane.onshow = async () => {
      if (mailsLoaded) return;
      mailsLoaded = true;
      try {
        const r = await api("/api/admin/enquiries/" + e.id + "/messages");
        // the website form is where the conversation starts, so it is shown first
        const formBubble = e.form_at ? el("div", { class: "enq-bubble client form" },
          el("div", { class: "enq-meta" }, el("span", { class: "enq-num" }, "1"), el("b", {}, e.name || "Client"), " · " + dayTime(e.form_at) + " · Website form"),
          el("div", { class: "enq-subj" }, "Enquiry form" + (e.service ? ": " + e.service : "")),
          e.phone ? el("div", { class: "enq-meta" }, "Phone: " + e.phone) : "",
          el("div", { class: "enq-text" }, e.query || "(no message written)")) : null;
        if (!r.items.length) {
          mailPane.replaceChildren(...[formBubble, el("p", { class: "muted" }, formBubble ? "No reply emails yet. They appear here about a minute after they are sent or received." : "No emails saved yet. They appear after the next update (about a minute).")].filter(Boolean));
          return;
        }
        let lastSubject = "";
        mailPane.replaceChildren(
          el("p", { class: "muted" }, (formBubble ? "Website form first, then " : "") + r.items.length + (r.items.length === 1 ? " email" : " emails") + ", oldest first. Exact wording, without the quoted older replies."),
          ...(formBubble ? [formBubble] : []),
          ...r.items.map((x, i) => {
            const num = i + 1 + (formBubble ? 1 : 0);
            const us = x.side !== "Client";
            const showSubject = x.subject && x.subject.replace(/^(re|fwd?):\s*/i, "") !== lastSubject.replace(/^(re|fwd?):\s*/i, "");
            lastSubject = x.subject || lastSubject;
            return el("div", { class: "enq-bubble " + (us ? "us" : "client") },
              el("div", { class: "enq-meta" }, el("span", { class: "enq-num" }, String(num)),
                el("b", {}, us ? (x.mailbox === "Fiza" ? "Fiza (NextGen)" : "Sheryar (NextGen)") : (e.name || "Client")),
                " · " + dayTime(x.at)),
              showSubject ? el("div", { class: "enq-subj" }, "Subject: " + x.subject) : "",
              el("div", { class: "enq-text" }, x.body || "(empty message)"));
          }),
          ...["sheryar", "fiza"].filter(k => e[k + "_link"]).map(k =>
            el("p", { style: "margin-top:10px" }, el("a", { href: e[k + "_link"], target: "_blank", rel: "noopener noreferrer" },
              "Open in " + (k === "fiza" ? "Fiza" : "Sheryar") + "'s Gmail to reply →"))));
      } catch (err) { mailPane.replaceChildren(el("p", { class: "muted" }, err.message)); mailsLoaded = false; }
    };

    // 3. call, status and notes
    const callPane = el("div", { class: "enq-pane" },
      el("div", { class: "enq-box" },
        el("h4", {}, "Call"),
        e.call_at
          ? [el("p", {}, el("b", {}, dayTime(e.call_at)), e.call_with ? " with " + e.call_with : ""),
             e.call_booked_at ? el("p", { class: "muted" }, "Booked on " + dayTime(e.call_booked_at)) : "",
             el("p", { class: "muted" }, callUpcoming(e) ? "Coming up" : "This call has already happened")]
          : el("p", { class: "muted" }, "No call booked.")),
      el("div", { class: "enq-save" }, st, notes, save),
      m);

    const mailCount = (e.sheryar_count || 0) + (e.fiza_count || 0);
    tab("1. Client's question", askPane);
    tab("2. Emails" + (mailCount ? " (" + mailCount + ")" : ""), mailPane);
    tab("3. Call & notes", callPane);

    const body = el("div", { class: "enq-body" },
      el("div", { class: "enq-tabs", role: "tablist" }, tabBtns),
      panes);

    // won clients: progress Paid → Draft shared → Draft approved → Completed. Tap a step to set it by hand.
    let prog = "";
    if (won(e) || completed(e)) {
      const at = WON.indexOf(e.status);
      prog = el("div", { class: "enq-prog", role: "group", "aria-label": "Progress" }, WON.map((label, i) =>
        el("button", { type: "button", class: "enq-pstep" + (i < at || (i === at && at === WON.length - 1) ? " done" : i === at ? " now" : ""), title: "Set to " + label, onclick: async ev => {
          if (i === at) return;
          ev.currentTarget.disabled = true;
          try { await api("/api/admin/enquiries/" + e.id, { method: "PUT", body: { status: label, notes: e.notes || "" } }); e.status = label; render(); }
          catch (err) { alert(err.message); }
        } }, el("i", {}, i < at || (i === at && at === WON.length - 1) ? "✓" : String(i + 1)), label)));
    }
    wrap.append(head, prog, body);
    return wrap;
  }

  function filtered() {
    const q = $("enqSearch").value.trim().toLowerCase();
    const stage = STAGES.find(x => x[0] === view) || STAGES[0];
    return items.filter(e => {
      if (q && ![e.name, e.email, e.service, e.phone].join(" ").toLowerCase().includes(q)) return false;
      return stage[2](e);
    }).sort((a, b) => {
      // newest email first (from either inbox, or the website form), then newest call booking
      const latest = e => Math.max(t(e.sheryar_last_at), t(e.fiza_last_at), t(e.form_at)) || t(e.updated_at);
      return (latest(b) - latest(a)) || (t(b.call_booked_at) - t(a.call_booked_at));
    });
  }

  function summary() {
    $("enqSum").replaceChildren(...STAGES.map(([key, label, fn]) => {
      const n = items.filter(fn).length;
      return el("button", { type: "button", role: "tab", "aria-selected": view === key ? "true" : "false",
        onclick: () => { view = key; render(); } }, label + " ", el("span", { class: "enq-n" }, String(n)));
    }));
    const w = items.filter(waiting).length;
    $("enqCount").textContent = w ? "(" + w + ")" : "";
    $("enqWait").textContent = w ? w + (w === 1 ? " client is" : " clients are") + " waiting for our reply – shown at the top of Active." : "";
  }

  function render() {
    summary();
    const list = filtered();
    $("enqBox").replaceChildren(list.length
      ? el("div", { class: "enq-list" }, list.map(row))
      : el("div", { class: "card" }, el("p", { class: "muted" }, "Nothing in this tab right now.")));
  }

  async function load() {
    try {
      const r = await api("/api/admin/enquiries");
      statuses = r.statuses; items = r.items;
      $("enqSync").textContent = r.lastSync
        ? "Updated " + ago(r.lastSync) + " from Sheryar's and Fiza's Gmail and calendar (new emails are picked up within about a minute). Tap a client to see the details."
        : "Waiting for the first update from Gmail.";
      render();
    } catch (err) { msg($("enqBox"), err.message); }
  }

  document.addEventListener("admin-refresh", () => { loaded = true; load(); });
  let tm;
  $("enqSearch").addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(render, 150); });
  document.querySelector('[data-tab="tEnquiries"]').addEventListener("click", () => { if (!loaded) { loaded = true; load(); } });
  setTimeout(() => { if (!$("app").classList.contains("hide")) load(); else setTimeout(load, 1500); }, 800);
})();
