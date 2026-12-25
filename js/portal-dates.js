// Date filter for the admin lists: All dates, Today, Yesterday, Last 7 / 30 days, or two dates of your own (UK time).
(function () {
  const P = window.P, { el } = P;
  const day = n => { const d = new Date(); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() + n); return d.getTime(); };
  P.when = at => {
    if (!at) return ""; const d = new Date(at), hm = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
    return d >= day(0) && d < day(1) ? "Today " + hm : d >= day(-1) && d < day(0) ? "Yesterday " + hm : d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) + ", " + hm;
  };
  P.dateFilter = (box, onChange) => {
    let v = "", a = "", b = "";
    const from = el("input", { type: "date", "aria-label": "From", style: "width:auto" }), to = el("input", { type: "date", "aria-label": "To", style: "width:auto" });
    const own = el("span", { class: "df-own hide" }, from, el("span", { class: "muted" }, "to"), to);
    const sel = el("select", { "aria-label": "Dates", style: "width:auto" }, [["", "All dates"], ["today", "Today"], ["yest", "Yesterday"], ["d7", "Last 7 days"], ["d30", "Last 30 days"], ["own", "Choose dates"]].map(([k, l]) => el("option", { value: k }, l)));
    const f = {
      node: el("span", { class: "df" }, sel, own),
      range() {
        const D = s => { const d = new Date(s + "T00:00:00"); return isNaN(d) ? null : d.getTime(); }, n = D(b);
        return v === "today" ? [day(0), day(1)] : v === "yest" ? [day(-1), day(0)] : v === "d7" ? [day(-6), day(1)] : v === "d30" ? [day(-29), day(1)] : v === "own" ? [D(a), n == null ? null : n + 864e5] : [null, null];
      },
      ok(at) { const [x, y] = f.range(); if (x == null && y == null) return true; const t = at ? new Date(at).getTime() : NaN; return !isNaN(t) && (x == null || t >= x) && (y == null || t < y); },
      set(k) { v = k; sel.value = k; own.classList.toggle("hide", k !== "own"); },
      get on() { return !!v; },
    };
    sel.addEventListener("change", () => { f.set(sel.value); onChange(); });
    from.addEventListener("change", () => { a = from.value; onChange(); }); to.addEventListener("change", () => { b = to.value; onChange(); });
    if (box) box.replaceChildren(f.node);
    return f;
  };
})();
