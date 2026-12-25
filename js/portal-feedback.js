// Client portal: after work is finished, ask "How did we do?" (1–5 stars + a comment), then offer the public review links.
// Only one of these is ever on the screen: the rating first; a public review request later, and only if it was not done yet.
(function () {
  const { api, el, msg } = window.P;
  const host = document.getElementById("fbBox"); if (!host) return;
  const GOOGLE = "https://share.google/Knub9YY8K1jrWxVF2", TRUSTPILOT = "https://www.trustpilot.com/evaluate/nextgenca.co.uk", WAIT = 14 * 864e5;
  const store = { get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
  const links = url => el("div", { class: "row", style: "gap:8px;flex-wrap:wrap" },
    el("a", { class: "btn gold small", href: url || GOOGLE, target: "_blank", rel: "noopener noreferrer", onclick: () => store.set("ngReview", "done") }, "Review on Google"),
    el("a", { class: "btn line small", href: TRUSTPILOT, target: "_blank", rel: "noopener noreferrer", onclick: () => store.set("ngReview", "done") }, "Review on Trustpilot"),
    el("button", { class: "linkbtn", type: "button", onclick: () => { store.set("ngReview", String(Date.now())); host.replaceChildren(); show(); } }, "Later"));
  function review(url) {
    return el("div", { class: "card nudge review-nudge" }, el("div", { class: "nudge-ic" }, "⭐"),
      el("div", {}, el("h3", {}, "Happy with our work?"), el("p", { class: "muted" }, "A short review helps other people find an accountant they can trust. It takes one minute."), links(url)));
  }
  // the "make your portal faster" card waits until this one is gone
  function show() { const n = document.getElementById("nudgeBox"); if (n) n.classList.toggle("hide", host.children.length > 0); }
  function card(sv, reviewUrl) {
    let stars = 0;
    const row = el("div", { class: "fb-stars", role: "radiogroup", "aria-label": "Your rating" });
    const paint = () => [...row.children].forEach((b, i) => { b.textContent = i < stars ? "★" : "☆"; b.classList.toggle("on", i < stars); b.setAttribute("aria-checked", i + 1 === stars ? "true" : "false"); });
    for (let i = 1; i <= 5; i++) row.append(el("button", { type: "button", role: "radio", "aria-label": i + " star" + (i === 1 ? "" : "s"), onclick: () => { stars = i; paint(); more.classList.remove("hide"); } }, "☆"));
    const txt = el("textarea", { rows: 2, maxlength: 1000, placeholder: "Anything you would like to tell us? (optional)" });
    const m = el("div", { role: "status" });
    const send = el("button", { class: "btn gold", type: "button" }, "Send");
    const more = el("div", { class: "hide" }, txt, el("p", { style: "margin-top:10px" }, send), m);
    const box = el("div", { class: "card fb-card" }, el("h2", {}, "How did we do?"),
      el("p", { class: "muted", style: "margin-top:-6px" }, "We have finished: " + sv.service + (sv.period ? " · " + sv.period : "") + ". Your rating helps us improve."), row, more);
    send.addEventListener("click", async () => {
      send.disabled = true;
      try {
        const r = await api("/api/portal/feedback", { method: "POST", body: { service_id: sv.id, stars, comment: txt.value } });
        box.replaceChildren(el("h2", {}, "Thank you!"), el("p", {}, "We have your " + r.stars + "-star rating."),
          el("p", { class: "muted" }, "If you have a minute, a public review helps other people find us."), links(r.review_url || reviewUrl));
        store.set("ngReview", String(Date.now())); // asked now: not again for two weeks
      } catch (e) { msg(m, e.message); send.disabled = false; }
    });
    return box;
  }
  let busy = false;
  async function load(data) {
    if (busy) return; busy = true;
    try {
      const r = await api("/api/portal/feedback"), rv = store.get("ngReview");
      const finished = (data && data.services || []).some(s => ["Completed", "Submitted"].includes(s.status));
      const later = rv === "done" || (rv && Date.now() - Number(rv) < WAIT);
      host.replaceChildren(...(r.ask.length ? [card(r.ask[0], r.review_url)] : finished && !later && data.client && data.client.stage === "active" ? [review(r.review_url)] : []));
    } catch (e) { /* only a request for feedback */ }
    busy = false; show();
  }
  window.ngFeedback = load; // called by portal-modern.js each time the dashboard has loaded
})();
