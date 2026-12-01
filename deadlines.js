// Live UK deadline tracker (home page). Works out every date from today; the static list in the page stays for search engines and no-JS.
(function () {
  var box = document.getElementById("dlTracker");
  if (!box) return;
  var MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  var MONTH = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  var now = new Date(); var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  function d(y, m, day) { return new Date(y, m, day); }
  function last(y, m) { return new Date(y, m + 1, 0); }
  function days(x) { return Math.round((x - today) / 864e5); }
  function fmt(x) { return x.getDate() + " " + MON[x.getMonth()] + " " + x.getFullYear(); }
  function long(x) { return x.getDate() + " " + MONTH[x.getMonth()] + " " + x.getFullYear(); }
  function next(m, day) { var x = d(today.getFullYear(), m, day); return x < today ? d(today.getFullYear() + 1, m, day) : x; }
  function nextMonthly(day) { var x = d(today.getFullYear(), today.getMonth(), day); return x < today ? d(today.getFullYear(), today.getMonth() + 1, day) : x; }
  function G(slug) { return slug ? "/insights/" + slug : null; }
  var state = { tab: "sole", ye: 2, vat: 0 };
  try { var s = JSON.parse(localStorage.getItem("ngDl") || "{}"); if (s.tab) state = Object.assign(state, s); } catch (e) {}

  var TABS = {
    sole: { label: "Sole trader", cycle: 365, items: function () {
      return [
        { t: "Self Assessment return and balancing payment", s: "Also your first payment on account", at: next(0, 31), g: G("start-your-self-assessment-tax-return-now") },
        { t: "Making Tax Digital quarterly update", s: "If your income is over £50,000", at: [next(7, 7), next(10, 7), next(1, 7), next(4, 7)].sort(function (a, b) { return a - b; })[0] },
        { t: "Second payment on account", at: next(6, 31) },
        { t: "Register for Self Assessment", s: "If you started trading in the last tax year", at: next(9, 5) },
        { t: "Paper tax return", s: "Online returns have until 31 January", at: next(9, 31) },
      ];
    } },
    ltd: { label: "Limited company", cycle: 365, items: function () {
      var out = [], seen = {};
      for (var y = today.getFullYear() - 2; y <= today.getFullYear() + 1; y++) {
        var ye = last(y, state.ye), tag = "Year ended " + fmt(ye);
        [["acc", "Accounts to Companies House", last(y, state.ye + 9), G("company-accounts-deadline-9-months-and-late-filing-penalties")],
         ["pay", "Pay corporation tax", d(y, state.ye + 10, 1), G("corporation-tax-pay-9-months-1-day-file-ct600-12-months")],
         ["ct6", "Corporation tax return (CT600) to HMRC", last(y + 1, state.ye), G("corporation-tax-pay-9-months-1-day-file-ct600-12-months")]]
          .forEach(function (k) { if (k[2] >= today && !seen[k[0]]) { seen[k[0]] = 1; out.push({ t: k[1], s: tag, at: k[2], g: k[3] }); } });
      }
      out.push({ t: "Confirmation statement", s: "Every year, within 14 days after your review date", at: null });
      return out;
    } },
    vat: { label: "VAT", cycle: 98, items: function () {
      var ends = [[2, 5, 8, 11], [0, 3, 6, 9], [1, 4, 7, 10]][state.vat], out = [];
      for (var y = today.getFullYear() - 1; y <= today.getFullYear() + 1 && out.length < 3; y++) ends.forEach(function (m) {
        var qe = last(y, m), due = d(qe.getFullYear(), qe.getMonth() + 2, 7);
        if (due >= today && out.length < 3) out.push({ t: "VAT return and payment", s: "Quarter to " + fmt(qe), at: due, g: G("vat-return-deadline-one-month-and-seven-days") });
      });
      out.sort(function (a, b) { return a.at - b.at; });
      out.push({ t: "Paying by Direct Debit?", s: "HMRC collects 3 working days after the due date", at: null });
      return out;
    } },
    pay: { label: "Payroll", cycle: 31, items: function () {
      return [
        { t: "Pay PAYE and National Insurance to HMRC", s: "22nd of every month, paying electronically", at: nextMonthly(22), g: G("payroll-deadlines-fps-on-payday-pay-hmrc-by-22nd") },
        { t: "Employer Payment Summary (EPS)", s: "19th of the month, if you need to send one", at: nextMonthly(19) },
        { t: "Full Payment Submission (FPS)", s: "On or before every payday", at: null },
        { t: "P60s to employees", at: next(4, 31) },
        { t: "P11D and P11D(b) for benefits", at: next(6, 6) },
        { t: "Pay Class 1A National Insurance", s: "On benefits, paying electronically", at: next(6, 22) },
      ];
    } },
  };

  function el(tag, cls, text) { var x = document.createElement(tag); if (cls) x.className = cls; if (text != null) x.textContent = text; return x; }
  function render() {
    try { localStorage.setItem("ngDl", JSON.stringify(state)); } catch (e) {}
    var tab = TABS[state.tab], items = tab.items();
    var dated = items.filter(function (i) { return i.at; }).sort(function (a, b) { return a.at - b.at; });
    var undated = items.filter(function (i) { return !i.at; });
    var first = dated[0], rest = dated.slice(1).concat(undated);
    box.textContent = "";
    var head = el("div", "dlt-head"); head.appendChild(el("span", "dlt-title", "Your next deadlines")); head.appendChild(el("span", "dlt-asat", "as at " + fmt(today)));
    box.appendChild(head);
    var tabs = el("div", "dlt-tabs"); tabs.setAttribute("role", "tablist");
    Object.keys(TABS).forEach(function (k) {
      var b = el("button", k === state.tab ? "on" : "", TABS[k].label); b.type = "button"; b.setAttribute("role", "tab"); b.setAttribute("aria-selected", k === state.tab);
      b.addEventListener("click", function () { state.tab = k; render(); }); tabs.appendChild(b);
    });
    box.appendChild(tabs);
    if (state.tab === "ltd" || state.tab === "vat") {
      var row = el("label", "dlt-pick"), sel = document.createElement("select");
      if (state.tab === "ltd") { row.appendChild(document.createTextNode("Company year end ")); MONTH.forEach(function (n, i) { var o = el("option", null, "end of " + n); o.value = i; if (i === state.ye) o.selected = true; sel.appendChild(o); }); sel.addEventListener("change", function () { state.ye = +sel.value; render(); }); }
      else { row.appendChild(document.createTextNode("VAT quarters end ")); ["Mar, Jun, Sep, Dec", "Jan, Apr, Jul, Oct", "Feb, May, Aug, Nov"].forEach(function (n, i) { var o = el("option", null, n); o.value = i; if (i === state.vat) o.selected = true; sel.appendChild(o); }); sel.addEventListener("change", function () { state.vat = +sel.value; render(); }); }
      row.appendChild(sel); box.appendChild(row);
    }
    if (first) {
      var n = days(first.at), main = el("div", "dlt-main");
      var r = 44, c = 2 * Math.PI * r, frac = Math.max(0.03, 1 - Math.min(n, tab.cycle) / tab.cycle);
      var ring = el("div", "dlt-ring");
      ring.innerHTML = '<svg viewBox="0 0 100 100" aria-hidden="true"><circle cx="50" cy="50" r="' + r + '" class="bg"/><circle cx="50" cy="50" r="' + r + '" class="fg" stroke-dasharray="' + (c * frac).toFixed(1) + ' ' + c.toFixed(1) + '" transform="rotate(-90 50 50)"/></svg>';
      var num = el("div", "dlt-num"); num.appendChild(el("b", null, n === 0 ? "Today" : String(n))); if (n !== 0) num.appendChild(el("small", null, n === 1 ? "DAY" : "DAYS")); ring.appendChild(num);
      main.appendChild(ring);
      var info = el("div", "dlt-info"); info.appendChild(el("strong", null, first.t)); if (first.s) info.appendChild(el("span", "dlt-sub", first.s)); info.appendChild(el("span", "dlt-date", long(first.at)));
      if (first.g) { var a = el("a", "dlt-guide", "Read the guide →"); a.href = first.g; info.appendChild(a); }
      main.appendChild(info); box.appendChild(main);
      if (n <= 30) box.appendChild(el("p", "dlt-soon", n <= 7 ? "Very close. Talk to us today if this is not done." : "Under a month to go."));
    }
    var ul = el("ul", "dlt-list");
    rest.forEach(function (i) {
      var li = el("li"), l = el("div"), rgt = el("div", "dlt-r");
      var tt = i.g ? el("a", "dlt-t", i.t) : el("span", "dlt-t", i.t); if (i.g) tt.href = i.g; l.appendChild(tt); if (i.s) l.appendChild(el("span", "dlt-sub", i.s));
      if (i.at) { rgt.appendChild(el("b", null, fmt(i.at))); rgt.appendChild(el("span", null, "in " + days(i.at) + " day" + (days(i.at) === 1 ? "" : "s"))); } else rgt.appendChild(el("b", null, "Ongoing"));
      li.appendChild(l); li.appendChild(rgt); ul.appendChild(li);
    });
    box.appendChild(ul);
    var cta = el("a", "dlt-cta", "Get a free deadline check"); cta.href = "#contact"; box.appendChild(cta);
    var foot = el("p", "dlt-foot"); foot.appendChild(document.createTextNode("General UK deadlines. A first year, or a changed year end, can have different dates. We track the exact dates for every client.")); box.appendChild(foot);
  }
  render();
  var old = document.querySelector(".cal ul.dl-static"); if (old) old.hidden = true;
  var fn = document.querySelector(".cal .foot-note"); if (fn) fn.hidden = true;
})();
