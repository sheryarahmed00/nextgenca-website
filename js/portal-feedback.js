// Client portal: after work is finished, ask "How did we do?" (1–5 stars + a comment), then offer the Google review link.
(function () {
  const { api, el, msg } = window.P;
  const host = document.getElementById("fbBox"); if (!host) return;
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
          el("p", { class: "muted" }, "If you have a minute, a public Google review helps other people find us."),
          el("p", {}, el("a", { class: "btn gold", href: r.review_url || reviewUrl, target: "_blank", rel: "noopener noreferrer" }, "Leave a Google review")));
      } catch (e) { msg(m, e.message); send.disabled = false; }
    });
    return box;
  }
  async function load() {
    try { const r = await api("/api/portal/feedback"); host.replaceChildren(...r.ask.slice(0, 1).map(sv => card(sv, r.review_url))); } catch (e) {}
  }
  const wait = setInterval(() => { const d = document.getElementById("dash"); if (d && !d.classList.contains("hide")) { clearInterval(wait); load(); } }, 600);
})();
