// Admin: Enquiries & Calls tab. All values inserted with textContent via P.el.
(function () {
  const { api, el, msg, pill } = window.P;
  const $ = id => document.getElementById(id);
  if (!$("tEnquiries")) return;
  let loaded = false, statuses = [], items = [], view = "all";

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
  const callUpcoming = e => e.call_at && t(e.call_at) > now() && callResult(e) !== "cancelled";
  // Reference number for every enquiry (never changes), e.g. E-0012
  const ref = e => "E-" + String(e.id).padStart(4, "0");
  // The booked call: upcoming / due (time has passed, nobody said what happened) / done / missed
  const callResult = e => (e.call_at && e.call_result_for === e.call_at ? e.call_result : null);
  const callState = e => !e.call_at ? "none" : callResult(e) === "cancelled" ? "cancelled" : callUpcoming(e) ? "upcoming" : callResult(e) || "due";
  const callOpen = e => callState(e) === "due" && ["New", "Call booked"].includes(e.status) && now() - t(e.call_at) < 21 * 864e5;
  const until = at => {
    const m = Math.max(0, Math.round((t(at) - now()) / 60000));
    if (m < 60) return m + " min";
    if (m < 48 * 60) return Math.floor(m / 60) + "h " + (m % 60) + "m";
    return Math.round(m / 1440) + " days";
  };
  const WON = ["Paid", "Draft shared", "Draft approved", "Submitted", "Completed"];
  const completed = e => e.status === "Completed";
  const won = e => WON.includes(e.status) && !completed(e);
  // Our turn: the client wrote last (or filled the form and nobody answered). These never move on by themselves -
  // they stay in Active and turn red until we reply (or "No reply needed" is pressed for that email).
  const ourTurn = e => { const m = lastMail(e); const at = m ? (m.from === "Client" ? m.at : null) : (e.status === "New" ? e.form_at : null); return at && e.nag_off !== at ? at : null; };
  const waitHours = e => { const at = ourTurn(e); return at ? (now() - t(at)) / 36e5 : 0; };
  // Their turn: 15 days with no reply from the client = "No reply", 30 days = "Lost". A new email brings them back.
  const lastTouch = e => { const m = lastMail(e); return Math.max(m ? t(m.at) : 0, t(e.form_at) || 0, e.call_at && t(e.call_at) <= now() ? t(e.call_at) : 0); };
  const quietDays = e => { const x = lastTouch(e); return x ? (now() - x) / 864e5 : 0; };
  // Ongoing monthly client (set by hand): never drifts to No reply / Lost and is not reset when one piece of work completes.
  const monthly = e => e.status === "Monthly client";
  const early = e => !WON.includes(e.status) && e.status !== "Not a lead" && !monthly(e);
  const autoLost = e => e.status !== "Lost" && early(e) && !callUpcoming(e) && !ourTurn(e) && quietDays(e) > 30;
  const lost = e => e.status === "Lost" || autoLost(e);
  const notLead = e => e.status === "Not a lead";
  const closed = e => won(e) || completed(e) || lost(e) || notLead(e) || monthly(e);
  const waiting = e => !lost(e) && !notLead(e) && !completed(e) && !!ourTurn(e);
  const noReply = e => !closed(e) && !callUpcoming(e) && !ourTurn(e) && quietDays(e) > 15;
  const active = e => !closed(e) && !noReply(e);
  const STAGES = [
    ["all", "All", () => true],
    ["active", "Active", active],
    ["won", "In progress", won],
    ["monthly", "Monthly clients", monthly],
    ["done", "Completed", completed],
    ["noreply", "No reply from client", noReply],
    ["lost", "Lost", lost],
    ["notlead", "Not a lead", notLead],
  ];
  // One plain sentence: what to do next
  function nextStep(e) {
    if (e.status === "Not a lead") return ["calm", "Not a lead"];
    if (e.status === "Lost") return ["calm", "Lost"];
    if (autoLost(e)) return ["calm", "Lost – no contact for over 30 days (comes back if they email)"];
    if (e.status === "Completed") return ["ok", "Completed"];
    if (callUpcoming(e)) return [t(e.call_at) - now() < 36e5 ? "warn" : "ok", "Call in " + until(e.call_at) + " · " + dayTime(e.call_at) + (e.call_with ? " with " + e.call_with : "")];
    const m = lastMail(e);
    if (waiting(e)) { const h = waitHours(e); return [h > 3 ? "late" : "warn", (m ? "Client is waiting for our reply" : "New enquiry – not answered yet") + " (" + ago(ourTurn(e)) + ")" + (h > 3 ? " – overdue" : "")]; }
    if (callOpen(e)) return ["warn", "Call time passed (" + ago(e.call_at) + ") – mark it Done or Missed"];
    if (callState(e) === "missed" && early(e)) return ["late", "Call missed on " + day(e.call_at) + " – rebook"];
    if (callState(e) === "cancelled" && early(e)) return ["warn", "Call on " + day(e.call_at) + " cancelled – rebook if needed"];
    if (noReply(e)) return ["warn", "No reply from client for over 15 days" + (m ? " (since " + day(m.at) + ")" : "") + " – follow up?"];
    if (monthly(e)) return ["ok", "Monthly client – ongoing work" + (m ? " · last email " + ago(m.at) : "")];
    if (e.status === "Paid") return ["ok", "Paid – start the work"];
    if (e.status === "Draft shared") return ["calm", "Draft shared – waiting for the client to approve"];
    if (e.status === "Draft approved") return ["ok", "Draft approved – file it"];
    if (e.status === "Submitted") return ["ok", "Submitted to HMRC / Companies House – mark Completed when everything is finished"];
    if (e.status === "Quote sent" || e.status === "Engagement sent") return ["calm", e.status + " – waiting for client"];
    if (m) return ["calm", "We replied " + ago(m.at)];
    if (e.form_at) return ["warn", "New enquiry – not answered yet"];
    return ["calm", "No action needed"];
  }

  const emails = n => n === 1 ? "1 email" : n + " emails";
  function steps(e) {
    const m = lastMail(e);
    return el("div", { class: "enq-steps" },
      el("span", { class: e.form_at ? "done" : "" }, e.form_at ? "Form " + day(e.form_at) : "No form"),
      el("span", { class: !e.call_at ? "" : ["missed", "cancelled"].includes(callState(e)) ? "missed" : "done" }, !e.call_at ? "No call" : "Call " + day(e.call_at) + ({ done: " ✓ done", missed: " ✗ missed", cancelled: " ✗ cancelled", due: " ?" }[callState(e)] || "")),
      el("span", { class: m ? "done" : "" }, m ? emails((e.sheryar_count || 0) + (e.fiza_count || 0)) : "No emails"));
  }

  // The status badge; for a booked call it says where the call stands
  function statusPill(e) {
    if (e.status !== "Call booked") return pill(e.status);
    const c = callState(e);
    const txt = { upcoming: "Call in " + until(e.call_at), due: "Call – confirm", done: "Call done", missed: "Call missed", cancelled: "Call cancelled", none: "Call booked" }[c];
    return el("span", { class: "pill call-" + c }, txt);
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

    const wh = waiting(e) ? waitHours(e) : 0;
    const wrap = el("div", { class: "enq-row" + (wh > 24 ? " late2" : wh > 3 ? " late1" : "") });
    const head = el("button", { type: "button", class: "enq-head", "aria-expanded": "false", onclick: () => {
      const open = wrap.classList.toggle("open");
      head.setAttribute("aria-expanded", open ? "true" : "false");
    } },
      el("div", { class: "enq-ref" }, ref(e)),
      el("div", { class: "enq-who" }, el("b", {}, e.name || e.email.split("@")[0]), el("small", {}, e.email)),
      el("div", { class: "enq-svc" }, el("span", { class: "enq-topic", title: topic(e) }, topic(e) || el("span", { class: "muted", style: "font-weight:400" }, "No subject")), steps(e)),
      el("div", { class: "enq-next " + cls }, text, lastMail(e) ? el("small", {}, "Last email " + dayTime(lastMail(e).at)) : ""),
      el("div", { style: "display:flex;gap:10px;align-items:center" }, statusPill(e), el("span", { class: "enq-arrow", "aria-hidden": "true" }, "›")));
    const setCall = async (v, box) => {
      try { const r4 = await api("/api/admin/enquiries/" + e.id, { method: "PUT", body: { call_result: v } }); e.call_result = r4.call_result; e.call_result_for = r4.call_result_for; e.call_cancel_state = r4.call_cancel_state || null; e.call_cancel_error = null; render(); }
      catch (err) { if (box) msg(box, err.message); else alert(err.message); }
    };
    const cbm = el("span", { class: "m", role: "status" });
    const callBar = callOpen(e) ? el("div", { class: "enq-callbar" }, "Call was booked for " + dayTime(e.call_at) + (e.call_with ? " with " + e.call_with : "") + ". Did it happen? ",
      el("button", { class: "btn small", type: "button", onclick: () => setCall("done", cbm) }, "Call done"), " ",
      el("button", { class: "btn small ghost", type: "button", onclick: () => setCall("missed", cbm) }, "Missed"), " ", cbm) : "";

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
        e.phone ? [" · Phone: ", el("a", { href: "tel:" + e.phone.replace(/[^\d+]/g, "") }, e.phone)] : ""),
      P.waBox(e.phone, [
        { label: "Reply to enquiry", text: "Hi " + (String(e.name || "").trim().split(/\s+/)[0] || "there") + ", thank you for contacting NextGen Chartered Accountant" + (e.service ? " about " + e.service : "") + ". We have received your enquiry and would be happy to help. Could you share a little more detail so we can give you an exact quote?\n\nTeam NextGen Chartered Accountant" },
        { label: "Follow-up (no reply yet)", text: "Hi " + (String(e.name || "").trim().split(/\s+/)[0] || "there") + ", just following up on your enquiry with NextGen Chartered Accountant" + (e.service ? " about " + e.service : "") + ". Are you still looking for help? Happy to answer any questions.\n\nTeam NextGen Chartered Accountant" },
        { label: "Quote sent by email", text: "Hi " + (String(e.name || "").trim().split(/\s+/)[0] || "there") + ", we have emailed you our quote" + (e.service ? " for " + e.service : "") + ". Please have a look and let us know if you would like to go ahead.\n\nTeam NextGen Chartered Accountant" },
        { label: "General message", text: "Hi " + (String(e.name || "").trim().split(/\s+/)[0] || "there") + ",\n\nTeam NextGen Chartered Accountant" },
      ], { name: (String(e.name || "").trim().split(/\s+/)[0] || "there"), who: "lead" }));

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
        let lastSubject = "";
        const bubbles = r.items.map((x, i) => {
          const num = i + 1 + (formBubble ? 1 : 0);
          const us = x.side !== "Client";
          const wa = x.mailbox === "WhatsApp";
          const showSubject = !wa && x.subject && x.subject.replace(/^(re|fwd?):\s*/i, "") !== lastSubject.replace(/^(re|fwd?):\s*/i, "");
          if (!wa) lastSubject = x.subject || lastSubject;
          return el("div", { class: "enq-bubble " + (us ? "us" : "client") + (wa ? " wa" : "") },
            el("div", { class: "enq-meta" }, el("span", { class: "enq-num" }, String(num)),
              el("b", {}, wa ? (x.sender || (us ? "NextGen" : "Client")) : us ? (x.mailbox === "Fiza" ? "Fiza (NextGen)" : "Sheryar (NextGen)") : (e.name || "Client")),
              " · " + dayTime(x.at), wa ? el("span", { class: "enq-wa" }, "WhatsApp") : ""),
            showSubject ? el("div", { class: "enq-subj" }, "Subject: " + x.subject) : "",
            el("div", { class: "enq-text" }, x.body || "(empty message)"));
        });
        const queued = (r.outbox || []).filter(o => o.status !== "sent" || !r.items.some(x => x.side !== "Client" && (x.body || "").slice(0, 60) === (o.body || "").slice(0, 60))).map(o =>
          el("div", { class: "enq-bubble us " + (o.status === "failed" ? "failed" : "pending") },
            el("div", { class: "enq-meta" }, el("b", {}, o.mailbox + " (NextGen)"), " · " + dayTime(o.created_at) + " · ",
              o.status === "queued" ? "Sending from " + o.mailbox + "'s Gmail (within about a minute)…" : o.status === "sending" ? "Being sent now…" : o.status === "sent" ? "Sent ✓" : "NOT SENT: " + (o.error || "please send it from Gmail")),
            el("div", { class: "enq-text" }, o.body)));

        // ----- reply from here
        const lastIn = [...r.items].reverse().find(x => x.mailbox !== "WhatsApp");
        const mine = /fiza|info@/i.test(r.me || "") ? "Fiza" : "Sheryar";
        const from = el("select", { "aria-label": "Send from" }, ["Sheryar", "Fiza"].map(k => el("option", { value: k, selected: k === (lastIn ? lastIn.mailbox : mine) }, k === "Fiza" ? "Fiza's Gmail (fiza@ / info@)" : "Sheryar's Gmail")));
        const first = (e.name || "").trim().split(/\s+/)[0];
        const sig = k => k === "Fiza" ? "Fiza Gillani ACCA\nPractice Manager\nNextGen Chartered Accountant" : "Sheryar Ahmed ACA FCCA\nNextGen Chartered Accountant";
        const template = k => "Hi " + (first && !/^\*/.test(first) ? first.charAt(0).toUpperCase() + first.slice(1) : "there") + ",\n\n\n\nKind regards,\n" + sig(k);
        const box = el("textarea", { "aria-label": "Your reply", style: "min-height:170px" }); box.value = template(from.value);
        from.addEventListener("change", () => { if (box.value === template(from.value === "Fiza" ? "Sheryar" : "Fiza")) box.value = template(from.value); });
        const rm = el("div", { class: "m", role: "status" });
        // AI draft in its own panel; "Use this draft" puts it in the reply box, and the person still presses Send reply
        const aiBox = el("div", { class: "ai-box hide" });
        const aiBtn = P.aiSuggest ? el("button", { class: "btn line small ai-btn", type: "button" }, "✨ Suggest reply") : null;
        if (aiBtn) aiBtn.addEventListener("click", () => P.aiSuggest(aiBtn, aiBox, "/api/admin/enquiries/" + e.id + "/suggest", { mailbox: from.value }, d => { box.value = d; box.focus(); }));
        const send = el("button", { class: "btn gold", type: "button", onclick: async () => {
          if (box.value.trim() === template(from.value).trim() || box.value.trim().length < 5) { msg(rm, "Write your reply first."); box.focus(); return; }
          if (!confirm("Send this email to " + e.email + " from " + from.value + "'s Gmail?")) return;
          send.disabled = true;
          try { await api("/api/admin/enquiries/" + e.id + "/reply", { method: "POST", body: { mailbox: from.value, body: box.value } }); mailsLoaded = false; await mailPane.onshow(); }
          catch (err) { msg(rm, err.message); send.disabled = false; }
        } }, "Send reply");
        const nm = el("span", { class: "m", role: "status" });
        const noNeed = waiting(e) ? el("p", { class: "enq-noneed" }, "This client is waiting for our reply (" + ago(ourTurn(e)) + "). ",
          el("button", { class: "btn small", type: "button", onclick: async () => {
            try { const r3 = await api("/api/admin/enquiries/" + e.id, { method: "PUT", body: { no_reply_needed: true } }); e.nag_off = r3.nag_off; render(); }
            catch (err) { msg(nm, err.message); }
          } }, "No reply needed"), " ", nm) : "";
        const replyBox = el("div", { class: "enq-reply" }, noNeed, el("h4", {}, "Reply to " + (e.name || e.email)),
          el("p", { class: "muted", style: "margin:0 0 8px;font-size:.85rem" }, "Sent as a normal email from the Gmail you choose, in the same thread" + (lastIn ? "" : " (first email to this client)") + ". It goes out within about a minute and then shows above."),
          el("label", {}, "Send from"), from, el("label", {}, "Your reply"), box, aiBtn ? el("p", { style: "margin:8px 0 0" }, aiBtn) : null, aiBox, el("p", { style: "margin-top:10px" }, send), rm);

        // ----- WhatsApp chat import
        const wm = el("div", { class: "m", role: "status" });
        const wf = el("input", { type: "file", accept: ".txt,text/plain", "aria-label": "WhatsApp chat export (.txt)" });
        wf.addEventListener("change", async () => {
          const f = wf.files[0]; if (!f) return;
          if (!/\.txt$/i.test(f.name)) { msg(wm, "Choose the .txt file from the export (unzip it first if WhatsApp gave you a .zip)."); return; }
          try { const r2 = await api("/api/admin/enquiries/" + e.id + "/whatsapp", { method: "POST", body: { text: await f.text() } }); msg(wm, r2.added + " new WhatsApp message(s) added (" + r2.total + " in the file).", true); mailsLoaded = false; setTimeout(() => mailPane.onshow(), 900); }
          catch (err) { msg(wm, err.message); }
        });
        const waBox = el("details", { class: "enq-wabox" }, el("summary", {}, "Add WhatsApp chat with this client"),
          el("p", { class: "muted", style: "font-size:.85rem" }, "In WhatsApp open the chat → ⋮ or the name → Export chat → Without media. Choose the .txt file here. Do it again any time: only new messages are added."), wf, wm);

        const all = [formBubble, ...bubbles, ...queued].filter(Boolean);
        mailPane.replaceChildren(
          all.length ? el("p", { class: "muted" }, (formBubble ? "Website form first, then " : "") + r.items.length + (r.items.length === 1 ? " message" : " messages") + ", oldest first. Exact wording, without the quoted older replies.") : el("p", { class: "muted" }, "No messages with this client yet."),
          ...all,
          ...["sheryar", "fiza"].filter(k => e[k + "_link"]).map(k =>
            el("p", { style: "margin-top:10px" }, el("a", { href: e[k + "_link"], target: "_blank", rel: "noopener noreferrer" },
              "Open in " + (k === "fiza" ? "Fiza" : "Sheryar") + "'s Gmail →"))),
          replyBox, waBox);
        // a reply on its way: look again shortly so it turns into the real email
        if ((r.outbox || []).some(o => o.status === "queued" || o.status === "sending")) setTimeout(() => { if (!wrap.classList.contains("open")) return; mailsLoaded = false; mailPane.onshow(); }, 30000);
      } catch (err) { mailPane.replaceChildren(el("p", { class: "muted" }, err.message)); mailsLoaded = false; }
    };

    // 3. call, status and notes
    const callPane = el("div", { class: "enq-pane" },
      el("div", { class: "enq-box" },
        el("h4", {}, "Call"),
        e.call_at
          ? [el("p", {}, el("b", {}, dayTime(e.call_at)), e.call_with ? " with " + e.call_with : ""),
             e.call_booked_at ? el("p", { class: "muted" }, "Booked on " + dayTime(e.call_booked_at)) : "",
             el("p", { class: "muted" }, { upcoming: "Coming up in " + until(e.call_at), due: "The time has passed – did it happen?", done: "Marked as done ✓", missed: "Marked as missed ✗", cancelled: "Cancelled ✗ " + ({ queued: "– removing it from " + (e.call_with ? e.call_with + "'s" : "the") + " Google Calendar now (about a minute); the client will get Google's cancellation email.",
               sending: "– removing it from Google Calendar now…", done: "– removed from Google Calendar; the client has been emailed by Google and the slot is open again.",
               failed: "– but it could NOT be removed from Google Calendar (" + (e.call_cancel_error || "unknown reason") + "). Please delete the event in " + (e.call_with ? e.call_with + "'s" : "the") + " calendar by hand." }[(e.call_cancel_state === "queued" || e.call_cancel_state === "sending") && e.updated_at && Date.now() - Date.parse(e.updated_at) > 5 * 60000 ? "late" : e.call_cancel_state]
               || (e.call_cancel_state ? "– but Google Calendar has not removed it yet (the calendar program has not picked it up). Please delete the event in " + (e.call_with ? e.call_with + "'s" : "the") + " calendar by hand." : "(in the portal only)")) }[callState(e)]),
             // cancel an upcoming call: press and hold, so it is not done by accident
             callUpcoming(e) ? el("p", {}, P.holdButton("Hold to cancel call", () => setCall("cancelled"), { working: "Cancelling…" })) :
             callState(e) === "cancelled" ? (e.call_cancel_state === "done" ? "" : el("p", {}, el("button", { class: "btn small ghost", type: "button", onclick: () => setCall(null) }, "Undo cancel"))) : el("p", {},
               el("button", { class: "btn small", type: "button", onclick: () => setCall("done") }, "Call done"), " ",
               el("button", { class: "btn small ghost", type: "button", onclick: () => setCall("missed") }, "Missed"), " ",
               callResult(e) ? el("button", { class: "btn small ghost", type: "button", onclick: () => setCall(null) }, "Clear") : "")]
          : el("p", { class: "muted" }, "No call booked.")),
      el("div", { class: "enq-save" }, st, notes, save),
      m);

    const mailCount = (e.sheryar_count || 0) + (e.fiza_count || 0);
    tab("1. Client's question", askPane);
    tab("2. Messages & reply" + (mailCount ? " (" + mailCount + ")" : ""), mailPane);
    tab("3. Call & notes", callPane);

    const body = el("div", { class: "enq-body" },
      el("div", { class: "enq-tabs", role: "tablist" }, tabBtns),
      panes);

    // won clients: progress Paid → Draft shared → Draft approved → Submitted → Completed. Tap a step to set it by hand.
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
    // upcoming call: cancel it straight from the open card (press and hold)
    const cancelBar = callUpcoming(e) ? el("div", { class: "enq-callbar enq-cancelbar" }, el("span", {}, "Call " + dayTime(e.call_at) + (e.call_with ? " with " + e.call_with : "")),
      P.holdButton("Hold to cancel call", () => setCall("cancelled"), { working: "Cancelling…" })) : "";
    wrap.append(head, callBar, cancelBar, prog, body);
    return wrap;
  }

  // when something really happened with this person (never the time of a sync)
  const latestAt = e => fromHome ? t(e.form_at) : Math.max(t(e.sheryar_last_at), t(e.fiza_last_at), t(e.form_at), t(e.call_booked_at)) || t(e.created_at);
  let fromHome = false;
  const df = P.dateFilter($("enqDate"), () => { fromHome = false; render(); });
  document.addEventListener("admin-show", ev => { const d = ev.detail; if (d.tab !== "tEnquiries") return; view = "all"; fromHome = true; df.set(d.date || ""); $("enqSearch").value = ""; render(); });
  function filtered() {
    const q = $("enqSearch").value.trim().toLowerCase();
    const stage = STAGES.find(x => x[0] === view) || STAGES[0];
    return items.filter(e => {
      if (q && ![ref(e), e.name, e.email, e.service, e.phone].join(" ").toLowerCase().includes(q)) return false;
      return stage[2](e) && df.ok(latestAt(e));
    }).sort((a, b) => {
      // newest email first (from either inbox, or the website form), then newest call booking
      return (latestAt(b) - latestAt(a)) || (t(b.call_booked_at) - t(a.call_booked_at));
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
      ? el("div", { class: "enq-list" }, el("div", { class: "enq-cols", "aria-hidden": "true" }, el("span", {}, "No."), el("span", {}, "Client"), el("span", {}, "Enquiry"), el("span", {}, "Next step · last contact"), el("span", {}, "Status")), list.map(row))
      : el("div", { class: "card" }, el("p", { class: "muted" }, "Nothing in this tab right now.")));
  }

  // Each mailbox: when it was last read, what is wrong if it is not up to date, and "Sync now"
  let syncTimer;
  function syncLine(list) {
    const say = s => s.state === "ok" ? "up to date" : s.state === "catching_up" ? "catching up, " + s.pending + " conversations to go"
      : s.state === "paused" ? "paused: Gmail's daily limit was reached" + (s.retryAt ? ", tries again " + dayTime(s.retryAt) : "")
      : s.state === "silent" ? "the script in this Google account is not answering" : s.state === "error" ? "problem: " + (s.error || "not known") : "not up to date";
    const box = $("enqSync"), m = el("span", { class: "muted", role: "status" });
    const waiting = list.some(s => s.asked);
    const btn = el("button", { class: "btn line small", type: "button", disabled: waiting }, waiting ? "Sync asked…" : "Sync now");
    btn.addEventListener("click", async () => {
      btn.disabled = true; btn.textContent = "Sync asked…"; m.textContent = " It starts within about a minute.";
      try { await api("/api/admin/enquiries/sync", { method: "POST" }); poll(0); } catch (e) { m.textContent = " " + e.message; btn.disabled = false; btn.textContent = "Sync now"; }
    });
    box.replaceChildren(...list.map(s => el("span", { class: "sync-row" + (s.late || s.state === "error" ? " bad" : ""), style: "display:block" }, el("b", {}, s.mailbox + ": "), say(s) + " · last read " + (s.lastOk ? ago(s.lastOk) + " (" + dayTime(s.lastOk) + ")" : "never") + (s.skipped ? " · " + s.skipped + " conversation(s) could not be read" : ""))),
      el("span", { class: "row", style: "gap:8px;margin-top:6px" }, btn, m));
  }
  function poll(n) {
    clearTimeout(syncTimer); if (n > 12) return;
    syncTimer = setTimeout(async () => { try { const r = await api("/api/admin/enquiries/sync"); if (r.sync.some(s => s.asked)) return poll(n + 1); await load(); } catch (e) { /* the next load shows it */ } }, 15000);
  }

  async function load() {
    try {
      const r = await api("/api/admin/enquiries");
      statuses = r.statuses; items = r.items;
      syncLine(r.sync || []);
      render();
    } catch (err) { msg($("enqBox"), err.message); }
  }

  document.addEventListener("admin-refresh", () => { loaded = true; load(); });
  let tm;
  $("enqSearch").addEventListener("input", () => { clearTimeout(tm); tm = setTimeout(render, 150); });
  document.querySelector('[data-tab="tEnquiries"]').addEventListener("click", () => { if (!loaded) { loaded = true; load(); } });
  setTimeout(() => { if (!$("app").classList.contains("hide")) load(); else setTimeout(load, 1500); }, 800);
})();
