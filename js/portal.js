(function () {
  const { api, el, msg, date, size, pill, table, busy, tabs } = window.P;
  const $ = id => document.getElementById(id);
  const gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let currentEmail = "", turnstileToken = "", turnstileId = null;

  function show(id) { ["stepEmail", "stepCode", "stepSecure", "stepQuote", "dash"].forEach(x => $(x).classList.toggle("hide", x !== id)); }

  async function start() {
    tabs($("authTabs"));
    // "#signup" or a friend's referral link opens the sign-up tab
    if (location.hash === "#signup" || new URLSearchParams(location.search).get("ref")) document.querySelector('[data-tab="tSignup"]').click();
    // one-tap sign-in link from the login email
    const si = new URLSearchParams(location.search).get("signin");
    if (si) {
      history.replaceState(null, "", "/portal");
      try {
        const r = await api("/api/portal/login/link", { method: "POST", body: { token: si } });
        if (r.role === "admin") { location.replace("/portal-admin"); return; }
        if (r.role === "partner") { location.replace("/partner"); return; }
        if (r.role === "associate") { location.replace("/associate"); return; }
        await afterLogin(); return;
      } catch (e) { show("stepEmail"); msg($("emailMsg"), e.message + " Enter your email below and we will send a new one."); }
    }
    const qt = new URLSearchParams(location.search).get("quote");
    if (qt && await openQuote(qt)) return;
    try {
      const me = await api("/api/portal/me");
      if (me.role === "admin") { location.replace("/portal-admin"); return; }
      if (me.role === "partner") { location.replace("/partner"); return; }
      if (me.role === "associate") { location.replace("/associate"); return; }
      currentEmail = me.email; await afterLogin();
    } catch (e) { show("stepEmail"); }
    try {
      const sl = await api("/api/portal/services-list");
      sl.services.forEach(s => $("sService").append(el("option", { value: s }, s)));
      const cfg = await api("/api/portal/config");
      if (cfg.turnstileSiteKey) {
        window.onTurnstileLoad = () => { turnstileId = window.turnstile.render("#turnstile", { sitekey: cfg.turnstileSiteKey, callback: t => turnstileToken = t }); };
        document.head.append(el("script", { src: "https://challenges.cloudflare.com/turnstile/v0/api.js?onload=onTurnstileLoad&render=explicit", async: true }));
      }
    } catch (e) {}
  }

  // ----- quote link from email -----
  let quoteToken = null;
  async function openQuote(token) {
    try {
      const { quote: q, letter } = await api("/api/portal/quote/" + encodeURIComponent(token));
      if (q.status === "sent" || q.status === "viewed") {
        quoteToken = token;
        $("qNumber").textContent = "Quote " + q.number;
        $("qHello").textContent = "Dear " + q.name + ", thank you for choosing NextGen Chartered Accountant.";
        $("qService").textContent = q.service + (q.period ? " (" + q.period + ")" : "");
        $("qFee").textContent = q.fee + (q.paid ? " (already paid, thank you)" : "");
        document.querySelectorAll(".qline").forEach(x => x.remove());
        if ((q.lines || []).length) { q.lines.forEach(l => $("qFeeRow").before(el("div", { class: "qline" }, el("span", {}, l.label), el("b", {}, l.amount)))); $("qFeeRow").firstElementChild.textContent = "Total (no VAT)"; }
        $("qValid").textContent = date(q.valid_until);
        if (q.scope || q.deliverDays) { $("qScope").textContent = (q.scope || "") + (q.deliverDays ? (q.scope ? "\n\n" : "") + "Delivery: within " + q.deliverDays + " working day" + (q.deliverDays === 1 ? "" : "s") + " of receiving everything we need from you." : ""); $("qScopeBox").classList.remove("hide"); }
        if (q.invite) {
          $("qNumber").textContent = "Invitation " + q.number;
          $("qTitle").textContent = "Set up your client portal";
          $("qFeeRow").classList.add("hide");
          $("qHow").textContent = "Next: a quick ID check (UK law requires accountants to check who their clients are), then your secure portal opens and you can upload your documents. About 3 minutes on your phone.";
          $("qBtn").textContent = "Get started";
          if (q.noId) $("qHow").textContent = "Next: your secure portal opens and you can upload your documents.";
        } else if (q.noId) {
          $("qHow").textContent = q.paid ? "Next: read and sign the engagement letter online. About 2 minutes on your phone." : "Next: read and sign the engagement letter online, then pay securely. About 2 minutes on your phone.";
        }
        if (letter) {
          $("qLetter").textContent = letter; $("qLetterBox").classList.remove("hide");
          $("qBtn").textContent = q.paid ? "Accept and sign" : "Accept, sign and get started";
          $("qHow").textContent = "NextGen is not VAT registered, so no VAT is added. " + (q.noId ? "" : "After you accept and sign: a quick ID check (UK law requires accountants to check who their clients are), then ") + (q.paid ? "your portal opens and you can upload your documents." : (q.noId ? "After you accept and sign: " : "") + "you pay and upload your documents.");
        }
        show("stepQuote");
        return true;
      }
      $("email").value = q.email; $("pEmail").value = q.email;
      show("stepEmail");
      if (q.needsPassword) {
        $("emailForm").classList.remove("hide");
        msg($("emailMsg"), "You have already accepted this quote, thank you. Press the button and we will email you a 6-digit code, then you choose your password and carry on.", true);
        $("emailForm").scrollIntoView({ block: "center" });
        return true;
      }
      msg($("passMsg"), q.status === "accepted" || q.status === "invoiced" ? "You have already accepted this quote. Log in below to continue." : "This quote is no longer open (" + q.status + "). Please contact us.", q.status === "accepted" || q.status === "invoiced");
      return true;
    } catch (e) {
      show("stepEmail"); msg($("emailMsg"), e.message); return true;
    }
  }
  $("quoteForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; msg($("quoteMsg"), "");
    const withLetter = !$("qLetterBox").classList.contains("hide");
    if (withLetter && !f.elements.letter_agree.checked) { msg($("quoteMsg"), "Please tick to confirm you agree to the engagement letter."); return; }
    if (withLetter && f.elements.letter_name.value.trim().length < 3) { msg($("quoteMsg"), "Type your full name to sign the engagement letter."); return; }
    if (!f.elements.consent.checked) { msg($("quoteMsg"), "Please tick the box to agree to our privacy notice."); return; }
    busy(f, true);
    try {
      const r = await api("/api/portal/quote/" + quoteToken + "/accept", { method: "POST", body: Object.assign(withLetter ? { consent: true, letter_agree: true, letter_name: f.elements.letter_name.value.trim() } : { consent: true }, window.NG && window.NG.ref() ? { ref: window.NG.ref() } : {}) });
      history.replaceState(null, "", "/portal");
      if (r.signedIn) { currentEmail = r.email; await afterLogin(); busy(f, false); return; }
      if (r.next === "password") { $("pEmail").value = r.email; show("stepEmail"); msg($("passMsg"), r.message, true); $("pPass").focus(); }
      else toCode(r.email, r.message);
    } catch (e) { msg($("quoteMsg"), e.message); }
    busy(f, false);
  });

  function toCode(email, message) {
    currentEmail = email;
    $("codeInfo").textContent = message;
    show("stepCode"); $("code").value = ""; $("code").focus();
  }

  $("emailForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; busy(f, true); msg($("emailMsg"), "");
    try {
      const email = $("email").value.trim();
      const r = await api("/api/portal/login/request", { method: "POST", body: { email } });
      toCode(email, r.message);
    } catch (e) { msg($("emailMsg"), e.message); }
    busy(f, false);
  });

  $("signupForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; busy(f, true); msg($("signupMsg"), "");
    const fd = new FormData(f);
    try {
      const body = Object.fromEntries(fd); body.consent = fd.get("consent") === "1"; body.turnstile = turnstileToken;
      if (window.NG && window.NG.ref()) body.ref = window.NG.ref();
      const r = await api("/api/portal/signup", { method: "POST", body });
      toCode(body.email.trim(), "We have emailed a 6-digit code to " + body.email.trim() + ". It expires in 10 minutes.");
    } catch (e) {
      msg($("signupMsg"), e.message);
      if (window.turnstile && turnstileId !== null) { window.turnstile.reset(turnstileId); turnstileToken = ""; }
    }
    busy(f, false);
  });

  $("backBtn").addEventListener("click", () => show("stepEmail"));

  // ---- password + authenticator login ----
  $("showEmailLogin").addEventListener("click", () => {
    $("emailForm").classList.remove("hide"); $("email").value = $("pEmail").value; $("email").focus();
  });

  // ---- forgot password / lost phone ----
  let forgotStage = "request";
  $("showForgot").addEventListener("click", () => {
    $("forgotForm").classList.toggle("hide"); $("fEmail").value = $("pEmail").value; $("fEmail").focus();
  });
  $("forgotForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; busy(f, true); msg($("forgotMsg"), "");
    const email = $("fEmail").value.trim();
    try {
      if (forgotStage === "request") {
        const r = await api("/api/portal-auth/forgot/request", { method: "POST", body: { email } });
        msg($("forgotMsg"), r.message, true);
        forgotStage = "verify"; $("fCodeBox").classList.remove("hide"); $("fBtn").textContent = "Reset my login"; $("fCode").focus();
      } else {
        await api("/api/portal-auth/forgot/verify", { method: "POST", body: { email, code: $("fCode").value } });
        currentEmail = email; await afterLogin();
      }
    } catch (e) { msg($("forgotMsg"), e.message); }
    busy(f, false);
  });

  $("passForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; busy(f, true); msg($("passMsg"), "");
    try {
      const email = $("pEmail").value.trim();
      await api("/api/portal-auth/login", { method: "POST", body: { email, password: $("pPass").value, code: $("pCode").value } });
      currentEmail = email; $("pPass").value = ""; $("pCode").value = "";
      if (window.NG) await window.NG.offerPasskey();
      await loadDash();
    } catch (e) {
      // only logins set up with an authenticator app are asked for its code
      if (/authenticator app/.test(e.message)) { $("pCodeBox").classList.remove("hide"); $("pCode").focus(); }
      msg($("passMsg"), e.message); $("pCode").value = "";
    }
    busy(f, false);
  });

  // After an email-code login: clients without a password + authenticator must set them up first.
  async function afterLogin() {
    let st;
    try { st = await api("/api/portal-auth/status"); } catch (e) { return loadDash(); }
    if (st.enabled) return loadDash();
    show("stepSecure");
    if ($("skipSecureBox")) $("skipSecureBox").classList.toggle("hide", !st.canSkip);
    $("who").classList.remove("hide"); $("whoEmail").textContent = currentEmail;
    setTimeout(() => { try { $("nPass").focus(); } catch (e) {} }, 50);
  }

  if ($("skipSecure")) $("skipSecure").addEventListener("click", ev => { ev.preventDefault(); msg($("secureMsg"), ""); loadDash(); });

  $("secureForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; msg($("secureMsg"), "");
    if ($("nPass").value !== $("nPass2").value) { msg($("secureMsg"), "The two passwords do not match."); return; }
    busy(f, true);
    try {
      await api("/api/portal-auth/setup/finish", { method: "POST", body: { password: $("nPass").value } });
      $("nPass").value = $("nPass2").value = "";
      if (window.NG) await window.NG.offerPasskey();
      await loadDash();
    } catch (e) { msg($("secureMsg"), e.message); }
    busy(f, false);
  });

  $("codeForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; busy(f, true); msg($("codeMsg"), "");
    try {
      const r = await api("/api/portal/login/verify", { method: "POST", body: { email: currentEmail, code: $("code").value } });
      if (r.role === "admin") { location.replace("/portal-admin"); return; }
      if (r.role === "partner") { location.replace("/partner"); return; }
      if (r.role === "associate") { location.replace("/associate"); return; }
      await afterLogin();
    } catch (e) { msg($("codeMsg"), e.message); }
    busy(f, false);
  });

  $("logoutBtn").addEventListener("click", async () => {
    try { await api("/api/portal/logout", { method: "POST" }); } catch (e) {}
    location.replace("/portal");
  });

  // Mark big file pickers green once a file is chosen
  document.querySelectorAll(".big-file input").forEach(i => i.addEventListener("change", () => {
    const lab = i.closest(".big-file"); lab.classList.toggle("has", !!i.files[0]);
    const sm = lab.querySelector("small"); if (i.files[0]) sm.textContent = "✓ " + i.files[0].name;
  }));

  $("kycAutoBtn").addEventListener("click", async ev => {
    ev.target.disabled = true; msg($("kycAutoMsg"), "");
    if (needReady() && !$("kycReady").checked) { ev.target.disabled = false; msg($("kycReadyMsg"), "Please tick the box first."); return; }
    try { const r = await api("/api/portal/kyc/start", { method: "POST", body: { ready: isReady() } }); if (r.done) { await loadDash(); return; } location.href = r.url; }
    catch (e) { // automatic check not available: go straight to the simple photo upload
      ev.target.disabled = false; window.__manualKyc = true;
      $("kycAuto").classList.add("hide"); $("kycForm").classList.remove("hide");
      msg($("kycMsg"), "Please add a photo of your ID below. It is sent as soon as you choose it.", true);
      $("kycForm").scrollIntoView({ behavior: "smooth" });
    }
  });
  $("kycManualLink").addEventListener("click", ev => {
    ev.preventDefault(); window.__manualKyc = true; $("kycForm").classList.remove("hide"); $("kycForm").scrollIntoView({ behavior: "smooth" });
  });

  // Shorter onboarding: the client confirms they are ready to pay before the ID check starts
  const needReady = () => !$("kycReadyBox").classList.contains("hide"), isReady = () => needReady() && $("kycReady").checked;
  // Each KYC file is sent as soon as it is picked: no "both at once" needed.
  async function sendKyc(input) {
    if (!input.files[0]) return;
    const lab = input.closest(".big-file"), sm = lab.querySelector("small");
    if (needReady() && !isReady()) { input.value = ""; msg($("kycReadyMsg"), "Please tick the box first."); $("kycReadyBox").scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    const fd = new FormData(); fd.append(input.name, input.files[0]); if (isReady()) fd.append("ready", "1");
    sm.textContent = "Sending…"; msg($("kycMsg"), "");
    try {
      const r = await api("/api/portal/kyc", { method: "POST", body: fd });
      sm.textContent = "✓ Received"; lab.classList.add("has");
      if (r.done) { await loadDash(); window.scrollTo(0, 0); }
      else if (r.have && r.have.id) { $("kycNextBox").classList.remove("hide"); msg($("kycMsg"), "Thank you, ID received. Add a proof of address if you have one, or press Continue and send it later.", true); }
      else msg($("kycMsg"), "Thank you, received. Now add your passport or driving licence.", true);
    } catch (e) { sm.textContent = "Not sent – tap to try again"; lab.classList.remove("has"); input.value = ""; msg($("kycMsg"), e.message); }
  }
  // Photo ID is enough to carry on; the proof of address can follow later from the documents list.
  $("kycNext").addEventListener("click", async () => {
    const b = $("kycNext"); b.disabled = true; msg($("kycMsg"), "");
    try { const fd = new FormData(); fd.append("finish", "1"); if (isReady()) fd.append("ready", "1"); await api("/api/portal/kyc", { method: "POST", body: fd }); await loadDash(); window.scrollTo(0, 0); }
    catch (e) { msg($("kycMsg"), e.message); }
    b.disabled = false;
  });
  ["kId", "kAddr"].forEach(id => $(id).addEventListener("change", () => sendKyc($(id))));
  $("kycForm").addEventListener("submit", ev => { ev.preventDefault(); });

  // ---------- step 3 and 4 cards ----------
  function copyRow(label, value) {
    return el("div", {}, el("span", {}, label), el("span", {}, el("b", {}, value), " ",
      el("button", { type: "button", onclick: ev => { navigator.clipboard && navigator.clipboard.writeText(value); ev.target.textContent = "Copied"; } }, "Copy")));
  }
  function agreementCard(e, inv) {
    const box = el("div", { role: "status" });
    const f = el("form", { novalidate: true },
      el("label", { for: "sig" + e.id }, "Type your full name to sign"),
      el("input", { id: "sig" + e.id, name: "name", autocomplete: "name", required: true }),
      el("label", { class: "check" }, el("input", { type: "checkbox", name: "agree", value: "1" }), " I have read and agree to this agreement"),
      el("p", { style: "margin-top:12px" }, el("button", { class: "btn gold wide", type: "submit" }, "Sign agreement")), box);
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); busy(f, true);
      const fd = new FormData(f);
      try { await api("/api/portal/agreement/sign", { method: "POST", body: { engagement_id: e.id, letter_hash: e.letter_hash, name: fd.get("name"), agree: fd.get("agree") === "1" } }); await loadDash(); }
      catch (err) { msg(box, err.message); busy(f, false); }
    });
    return el("div", { class: "card action" },
      el("h2", {}, e.revised_at ? "Sign your revised agreement" : "Sign your agreement"),
      e.revised_at ? el("p", { class: "msg" }, "This engagement letter was revised on " + new Date(e.revised_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" }) + ". Please read the updated terms below before signing.") : null,
      el("p", { class: "muted" }, e.service + (e.period ? " · " + e.period : "") + " · " + gbp(e.fee_pence) + (inv ? " · then pay invoice " + inv.number : "")),
      el("div", { class: "letter", tabindex: "0" }, e.letter_text), f);
  }
  function payCard(inv, bank) {
    const box = el("div", { role: "status" });
    const opts = [];
    // One tile per way to pay. Apple Pay shows on Apple devices, Google Pay elsewhere; both open the same secure Stripe page.
    const logo = (n, w) => el("img", { src: "/img/pay/" + n + ".svg", alt: "", width: w || 30, height: 30 });
    const tile = (icon, title, sub, attrs) => el(attrs.href ? "a" : "button", Object.assign({ class: "paytile", type: attrs.href ? null : "button" }, attrs),
      el("span", { class: "paylogos" }, [].concat(icon).map(n => logo(n))), el("span", {}, el("b", {}, title), el("small", {}, sub)));
    const go = kind => async ev => {
      const t = ev.currentTarget; t.disabled = true; msg(payMsg, "Opening the secure payment page…", true);
      try { const r = await api("/api/portal/invoices/" + inv.id + "/checkout", { method: "POST", body: { kind } }); location.href = r.url; }
      catch (err) { msg(payMsg, err.message); t.disabled = false; }
    };
    const payMsg = el("div", { role: "status" });
    const tiles = [];
    const apple = !!window.ApplePaySession; // Stripe shows Apple Pay only on Apple devices in Safari, Google Pay elsewhere
    const cf = inv.card_fee_pence || 0, df = inv.dd_fee_pence || 0;
    const feeNote = f => f ? "Card fee " + gbp(f) + " added · total " + gbp(inv.amount_pence + f) : "";
    if (bank.stripe_card) {
      tiles.push(tile(apple ? ["applepay", "googlepay"] : ["googlepay", "applepay"], "Apple Pay or Google Pay", cf ? feeNote(cf) : apple ? "Apple Pay works on this device" : "Apple Pay works on iPhone or Mac (Safari)", { onclick: go("card") }));
      tiles.push(tile(["visa", "mastercard", "americanexpress"], "Debit or credit card", cf ? feeNote(cf) : "Visa, Mastercard, Amex", { onclick: go("card") }));
    } else if (bank.pay_link) tiles.push(tile(["applepay", "googlepay", "visa"], "Card, Apple Pay or Google Pay", "Opens our payment page", { href: bank.pay_link, target: "_blank", rel: "noopener" }));
    if (bank.stripe_dd) tiles.push(tile("dd", "Direct Debit", df ? "Fee " + gbp(df) + " added · total " + gbp(inv.amount_pence + df) : "Pay from your bank account", { onclick: go("dd") }));
    else if (bank.dd_link) tiles.push(tile("dd", "Direct Debit", "Pay from your bank account", { href: bank.dd_link, target: "_blank", rel: "noopener" }));
    if (bank.account_number) tiles.push(tile("bank", "Bank transfer", "0 charges · you pay exactly " + gbp(inv.amount_pence), { onclick: () => { const d = document.getElementById("bankDetails" + inv.id); if (d) d.scrollIntoView({ behavior: "smooth", block: "center" }); } }));
    if (new URLSearchParams(location.search).get("unpaid") === String(inv.id)) opts.push(el("p", { class: "msg", role: "alert" }, "Your card payment was not completed, and this invoice is still open. If your card was refused, please try again, use another card, or ask your bank. " + (bank.account_number ? "You can also pay by bank transfer below." : "")));
    if (tiles.length) opts.push(el("div", { class: "paytiles" }, tiles), payMsg);
    if (bank.account_number) {
      opts.push(el("p", { class: "muted", style: "margin:8px 0 0" }, "Or pay by bank transfer (0 charges):"));
      opts.push(el("div", { class: "bank", id: "bankDetails" + inv.id },
        bank.account_name ? copyRow("Name", bank.account_name) : null,
        copyRow("Sort code", bank.sort_code), copyRow("Account", bank.account_number),
        copyRow("Reference", inv.number), bank.bank_name ? el("div", {}, el("span", {}, "Bank"), el("span", {}, bank.bank_name)) : null));
    }
    const said = inv.client_says_paid_at;
    if (said) opts.length = 0;
    // Already paid elsewhere? Attach proof and carry on.
    const proofInput = el("input", { type: "file", name: "file", accept: "image/*,.pdf" });
    const proofForm = el("form", { novalidate: true, style: "margin-top:6px" },
      el("p", { style: "margin:0 0 6px" }, el("b", {}, "Already paid?"), " Attach a screenshot or PDF of the payment and carry on. We will confirm it with our bank."),
      el("div", { class: "row" }, proofInput, el("button", { class: "btn small", type: "submit" }, "Upload proof")));
    proofForm.addEventListener("submit", async ev => {
      ev.preventDefault();
      if (!proofInput.files[0]) { msg(box, "Choose the screenshot or PDF first."); return; }
      busy(proofForm, true);
      try { await api("/api/portal/invoices/" + inv.id + "/proof", { method: "POST", body: new FormData(proofForm) }); await loadDash(); }
      catch (err) { msg(box, err.message); busy(proofForm, false); }
    });
    const btn = el("button", { class: "btn line wide", type: "button", disabled: !!said, onclick: async ev => {
      ev.target.disabled = true;
      try { await api("/api/portal/invoices/" + inv.id + "/paid-notice", { method: "POST" }); await loadDash(); }
      catch (err) { msg(box, err.message); ev.target.disabled = false; }
    } }, said ? "Thank you, we will confirm your payment shortly" : "I have paid");
    return el("div", { class: "card action" },
      el("h2", {}, "Pay your invoice"),
      el("p", { class: "muted" }, inv.number + " · " + inv.description),
      el("div", { class: "amount" }, gbp(inv.amount_pence)),
      el("div", { class: "paybox" }, opts, inv.proof ? el("p", { class: "msg ok" }, "Thank you, we received your proof of payment and will confirm it shortly. You can upload your documents below.") : bank.account_number || said ? [btn, proofForm] : el("p", { class: "muted", style: "margin-top:10px" }, "Problem paying, or already paid? Email ", el("a", { href: "mailto:info@nextgenca.co.uk?subject=" + encodeURIComponent("Payment for " + inv.number) }, "info@nextgenca.co.uk"), " and we will help."), box),
      el("p", { class: "muted", style: "margin-top:10px;font-size:.8rem" }, bank.stripe_card ? "Card, Apple Pay, Google Pay and Direct Debit payments are handled securely by Stripe and confirmed here automatically. We never see your card details. " + (bank.account_number ? "For a bank transfer, use the invoice number as the reference." : "") : "Use the invoice number as your payment reference. Card, Direct Debit and bank payments are handled by your bank or the payment provider. We never see your card details."));
  }
  function planCard(p, bank) {
    const m = el("div", { role: "status" });
    const go = kind => async ev => {
      const b = ev.currentTarget; b.disabled = true; msg(m, "");
      try { const r = await api("/api/portal/plans/" + p.id + "/checkout", { method: "POST", body: { kind } }); location.href = r.url; }
      catch (e) { msg(m, e.message); b.disabled = false; }
    };
    const later = p.start_on && p.start_on > new Date().toISOString().slice(0, 10);
    return el("div", { class: "card action" }, el("h2", {}, "Set up your monthly payment"),
      el("p", {}, el("b", {}, p.service), " · " + gbpP(p.amount_pence) + " a month", p.note ? el("span", { class: "muted" }, " · " + p.note) : ""),
      later ? el("p", {}, "First payment: ", el("b", {}, date(p.start_on)), ". Nothing is taken before then.") : el("p", {}, "The payment for this month is taken when you set it up, then on the 1st of each month."),
      el("p", { class: "muted" }, "Paid automatically each month. You can stop it at any time by telling us. You get a receipt by email every month."),
      el("div", { class: "row", style: "gap:10px;flex-wrap:wrap" },
        bank.stripe_dd ? el("button", { class: "btn gold", type: "button", onclick: go("dd") }, "Set up Direct Debit" + (p.dd_fee_pence ? " (+" + gbpP(p.dd_fee_pence) + " fee)" : "")) : "",
        bank.stripe_card ? el("button", { class: bank.stripe_dd ? "btn line" : "btn gold", type: "button", onclick: go("card") }, "Pay by card" + (p.card_fee_pence ? " (+" + gbpP(p.card_fee_pence) + " fee)" : "")) : el("p", { class: "muted" }, "Online payment is not switched on yet; we will contact you.")), m);
  }
  const gbpP = x => "£" + (x / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  // One thing we need from the client: they can type the answer (NI number, phone, dates …) or upload a file / photo.
  function ckRow(it) {
    if (it.done_at) return el("div", { class: "todo done" }, el("b", {}, "✓ " + it.label),
      it.answer ? el("div", { class: "ck-answer" }, it.answer) : null,
      el("small", { class: "muted" }, (it.answer ? "Answered " : "Received ") + date(it.done_at)));
    const box = el("div", { role: "status", style: "width:100%" });
    const ans = el("textarea", { rows: 1, maxlength: 1000, class: "ck-text", placeholder: "Type your answer here", "aria-label": "Answer for " + it.label });
    if (it.answer) ans.value = it.answer;
    const saveA = el("button", { class: "btn small", type: "button" }, "Save answer");
    saveA.addEventListener("click", async () => {
      if (!ans.value.trim()) { msg(box, "Please write your answer first, or upload a file below."); ans.focus(); return; }
      saveA.disabled = true;
      try { await api("/api/portal/checklist/" + it.id + "/answer", { method: "POST", body: { text: ans.value } }); await loadDash(); }
      catch (err) { msg(box, err.message); saveA.disabled = false; }
    });
    const inp = el("input", { type: "file", name: "file", multiple: true, accept: "image/*,.pdf,.xlsx,.xls,.docx,.doc,.csv,.txt,.zip", style: "max-width:240px" });
    const f = el("form", { class: "row", novalidate: true }, el("input", { type: "hidden", name: "checklist_id", value: it.id }),
      el("input", { type: "hidden", name: "title", value: it.label }), inp, el("button", { class: "btn small line", type: "submit" }, "Upload"));
    f.addEventListener("submit", async ev => {
      ev.preventDefault();
      if (!inp.files[0]) { msg(box, "Choose a file or take a photo first."); return; }
      await sendFiles(f, inp, box, { checklist_id: it.id, title: it.label });
    });
    f.append(window.P.scanButton(inp, { name: it.label }));
    return el("div", { class: "todo ck-open" }, el("b", {}, it.label),
      el("div", { class: "ck-way" }, ans, saveA),
      el("small", { class: "muted ck-or" }, "or upload files / take a photo (several files or a ZIP are fine):"), f, box);
  }
  // "What we need" tab: the whole checklist, always there while something is open
  function drawNeed(items) {
    const tabBtn = document.querySelector('[data-tab="tNeed"]'); if (!tabBtn) return;
    const open = items.filter(x => !x.done_at);
    tabBtn.classList.toggle("hide", !items.length);
    $("needBadge").textContent = open.length || ""; $("needBadge").classList.toggle("hide", !open.length);
    // link in the reminder email (/portal?need=1) opens this tab
    if (open.length && /[?&]need=1/.test(location.search)) { setTimeout(() => { tabBtn.click(); history.replaceState(null, "", location.pathname); }, 300); }
    $("needBox").replaceChildren(
      el("p", { class: open.length ? "ck-sum" : "msg ok" }, open.length ? open.length + " of " + items.length + " still needed. Type the answer or upload a file for each one – it is ticked off straight away." : "Thank you – we have everything on the list."),
      ...open.map(ckRow), ...(items.filter(x => x.done_at).length ? [el("h3", { style: "margin-top:20px" }, "Received"), ...items.filter(x => x.done_at).map(ckRow)] : []));
  }
  // Several files (or a ZIP) for one item: one upload each, so one bad file never stops the others.
  // Files we already hold count as sent. If something failed the list stays open so the client can read why.
  async function sendFiles(form, input, box, fields) {
    const list = [...input.files], failed = []; let done = 0;
    busy(form, true);
    for (const file of list) {
      msg(box, list.length > 1 ? "Uploading " + (done + failed.length + 1) + " of " + list.length + "…" : "Uploading…", true);
      if (file.size > 20 * 1024 * 1024) { failed.push(file.name + " is over 20 MB."); continue; }
      const fd = new FormData(); fd.append("file", file);
      for (const k in fields) fd.append(k, fields[k]);
      try { await api("/api/portal/upload", { method: "POST", body: fd }); done++; }
      catch (e) { if (e.status === 409 && list.length > 1) done++; else failed.push(e.status === 409 ? e.message : file.name + ": " + e.message); }
    }
    if (!failed.length) return loadDash();
    busy(form, false); input.value = "";
    msg(box, (done ? done + " uploaded. " : "") + "Not uploaded: " + failed.join(" · "));
    if (done) box.append(el("button", { class: "btn small", type: "button", style: "margin-top:8px", onclick: () => loadDash() }, "OK, continue"));
  }
  function checklistCard(items) {
    const rows = items.map(ckRow);
    // Anything not on the list: the client must say what it is.
    const oBox = el("div", { role: "status", style: "width:100%" });
    const oWhat = el("input", { name: "title", maxlength: 120, required: true, placeholder: "What is this document? e.g. Mortgage statement 2025", "aria-label": "What is this document?" });
    const oFile = el("input", { type: "file", name: "file", multiple: true, accept: "image/*,.pdf,.xlsx,.xls,.docx,.doc,.csv,.txt,.zip", style: "max-width:240px" });
    const oForm = el("form", { novalidate: true, style: "display:grid;gap:8px;width:100%" }, el("input", { type: "hidden", name: "other", value: "1" }), oWhat,
      el("div", { class: "row" }, oFile, el("button", { class: "btn small", type: "submit" }, "Upload")), window.P.scanButton(oFile, { name: "Document" }));
    oForm.addEventListener("submit", async ev => {
      ev.preventDefault();
      if (oWhat.value.trim().length < 3) { msg(oBox, "Please write what this document is first."); oWhat.focus(); return; }
      if (!oFile.files[0]) { msg(oBox, "Choose a file or take a photo first."); return; }
      await sendFiles(oForm, oFile, oBox, { other: "1", title: oWhat.value.trim() });
    });
    const others = (data.documents || []).filter(d => d.uploaded_by !== "firm" && /^Other: /.test(d.title));
    rows.push(el("div", { class: "todo" }, el("b", {}, "Other documents"), el("small", { class: "muted" }, "Anything else we should see. Tell us what it is, then add the files. Choose several at once, or send one ZIP."),
      others.length ? el("ul", { class: "otherlist" }, others.map(d => el("li", {}, "✓ " + d.title.replace(/^Other: /, "") + " · " + d.filename + " · " + date(d.created_at)))) : null, oForm, oBox));
    // Done uploading: send everything to NextGen and open the full portal.
    const missing = items.filter(x => !x.done_at).length;
    const sBox = el("div", { role: "status" });
    const sBtn = el("button", { class: "btn gold wide", type: "button", onclick: async () => {
      if (missing && !confirm(missing + " item(s) on the list are not uploaded yet. Submit what you have now? You can still send the rest later from the Documents tab.")) return;
      sBtn.disabled = true;
      try { await api("/api/portal/documents/submit", { method: "POST", body: {} }); window.__justSubmitted = true; await loadDash(); window.scrollTo(0, 0); }
      catch (err) { msg(sBox, err.message); sBtn.disabled = false; }
    } }, "I have uploaded my documents – submit");
    return el("div", { class: "card action" }, el("h2", {}, "Send us your documents"),
      el("p", { class: "muted" }, "Take a photo or choose files for each item: several at once, or a ZIP folder. Up to 20 MB each. You can come back and finish later."), rows,
      el("div", { class: "submitbox" }, el("p", { class: "muted", style: "margin:0 0 8px" }, missing ? missing + " of " + items.length + " items still to upload. When you are done, press submit and we will start reviewing." : "All items uploaded. Press submit and we will start reviewing."), sBtn, sBox));
  }

  function approveCard(d) {
    const draft = d.category === "draft";
    const box = el("div", { role: "status" });
    const reply = el("textarea", { name: "reply", maxlength: 3000, style: "min-height:90px", placeholder: d.note && draft ? "Type your answers here" : "Comments (optional)" }, d.client_reply || "");
    const f = el("form", { novalidate: true },
      draft || d.note ? el("label", {}, d.note && draft ? "Your answers to our questions *" : "Your comments or what needs changing") : null, draft || d.note ? reply : null,
      el("label", { for: "ap" + d.id }, "Type your full name to approve"),
      el("input", { id: "ap" + d.id, name: "name", autocomplete: "name" }),
      el("label", { class: "check" }, el("input", { type: "checkbox", name: "agree", value: "1" }), " I have checked this document and it is correct to the best of my knowledge"),
      el("p", { style: "margin-top:12px" }, el("button", { class: "btn gold wide", type: "submit" }, draft ? "Approve – please file it" : "Approve")),
      el("p", { style: "margin-top:8px" }, el("button", { class: "btn line wide", type: "button", onclick: async () => {
        if (reply.value.trim().length < 5) { msg(box, "Write what needs changing in the box above first."); reply.focus(); return; }
        busy(f, true);
        try { await api("/api/portal/documents/" + d.id + "/changes", { method: "POST", body: { reply: reply.value } }); await loadDash(); }
        catch (err) { msg(box, err.message); busy(f, false); }
      } }, "Something is wrong – ask for changes")), box);
    f.addEventListener("submit", async ev => {
      ev.preventDefault(); const fd = new FormData(f); busy(f, true);
      try { await api("/api/portal/documents/" + d.id + "/approve", { method: "POST", body: { name: fd.get("name"), agree: fd.get("agree") === "1", reply: reply.value } }); await loadDash(); }
      catch (err) { msg(box, err.message); busy(f, false); }
    });
    return el("div", { class: "card action" }, el("h2", {}, draft ? "Your draft is ready: please check it" : "Please check and approve"),
      el("p", {}, el("b", {}, d.title)),
      d.change_requested ? el("p", { class: "msg ok" }, "Thank you, we have your comments (" + date(d.replied_at) + ") and will send a new draft. You can still approve this one if you change your mind.") : null,
      el("p", {}, el("a", { class: "btn line", href: "/api/portal/documents/" + d.id + "/download" }, "Download and read the " + (draft ? "draft" : "document"))),
      d.note ? el("div", { class: "letter", style: "white-space:pre-wrap;max-height:none" }, el("b", {}, draft ? "Our questions for you" : "Note from NextGen"), "\n" + d.note) : null,
      el("p", { class: "muted", style: "font-size:.85rem" }, "We will not file anything until you approve it."), f);
  }

  let data = null;
  // Messages with NextGen: the chat refreshes every 5 seconds while its tab is open; a badge shows unread replies otherwise.
  let chat = null, chatWatch = null;
  function startChat() {
    if (chat) return;
    const badge = $("chatBadge"), tabBtn = document.querySelector('[data-tab="tChat"]');
    const open = () => tabBtn.getAttribute("aria-selected") === "true";
    // one chat per order (plus General); the client picks which one. A notification link /portal?chat=<topic> opens it.
    const fromLink = new URLSearchParams(location.search).get("chat");
    let topic = fromLink && /^(general|inv:\d+)$/.test(fromLink) ? fromLink : "general";
    const makeChat = () => window.P.chatBox("/api/portal/chat?topic=" + encodeURIComponent(topic), "client", { files: "/api/portal/chat/file/", placeholder: "Write a message to NextGen…", empty: topic === "general" ? "No messages yet. Ask us anything about your work." : "No messages about this order yet. Write your question here." });
    chat = makeChat();
    $("chatBox").replaceChildren(chat.node);
    const drawTopics = async () => {
      try {
        const r = await api("/api/portal/chat/topics");
        $("chatTopics").replaceChildren(el("label", { for: "chatTopicSel", style: "font-weight:700" }, "What is your message about?"),
          el("select", { id: "chatTopicSel", onchange: ev => { topic = ev.target.value; chat.stop(); chat = makeChat(); $("chatBox").replaceChildren(chat.node); if (open()) chat.start(); drawTopics(); } },
            r.items.map(t => el("option", { value: t.key, selected: t.key === topic }, t.label + (t.key === "general" ? "" : " – " + t.sub) + (t.unread ? " (" + t.unread + " new)" : "")))));
      } catch (e) { /* keep the general chat */ }
    };
    drawTopics();
    if (fromLink) setTimeout(() => { if (tabBtn && !tabBtn.closest(".hide")) tabBtn.click(); history.replaceState(null, "", location.pathname); }, 300);
    const sync = () => { if (open()) { badge.classList.add("hide"); chat.start(); drawTopics(); } else chat.stop(); };
    document.querySelectorAll("#dash [data-tab]").forEach(b => b.addEventListener("click", () => setTimeout(sync, 0)));
    chatWatch = setInterval(async () => {
      if (open() || document.hidden || !$("chatEarly").classList.contains("hide")) return;
      try { const r = await api("/api/portal/chat/unread"); badge.textContent = r.unread || ""; badge.classList.toggle("hide", !r.unread); }
      catch (e) { if (e.status === 401) clearInterval(chatWatch); }
    }, 15000);
    api("/api/portal/chat/unread").then(r => { badge.textContent = r.unread || ""; badge.classList.toggle("hide", !r.unread); }).catch(() => {});
  }
  // While the tabs are hidden (ID, signing, payment), the chat sits in its own card so the client can always ask.
  function placeChat(locked) {
    if (!chat) return;
    $("chatEarly").classList.toggle("hide", !locked);
    const home = locked ? $("chatEarlyBox") : $("chatBox");
    if (chat.node.parentNode !== home) home.replaceChildren(chat.node);
    if (locked) chat.start(); else if (document.querySelector('[data-tab="tChat"]').getAttribute("aria-selected") !== "true") chat.stop();
  }
  async function loadDash() {
    try { data = await api("/api/portal/dashboard"); }
    catch (e) { if (e.status === 401) { show("stepEmail"); return; } alert(e.message); return; }
    $("who").classList.remove("hide"); $("whoEmail").textContent = currentEmail || data.client.email;
    startChat();
    const c = data.client || {};
    $("hello").textContent = "Welcome, " + (c.name || "");
    $("company").textContent = c.company || "";

    // which step is the client on?
    const openEng = data.engagements.find(e => e.status === "sent");
    const unpaid = data.invoices.filter(i => i.status === "unpaid");
    const signedUnpaid = unpaid.filter(i => { const e = data.engagements.find(x => x.id === i.engagement_id); return (!e || e.status === "signed") && !i.proof; });
    const todo = data.checklist.filter(x => !x.done_at);
    const submitted = data.services.some(x => !["Not started", "Waiting for client"].includes(x.status));
    // now = the step the client is on (2 to 4); 5 = everything done
    let now = 5;
    if (c.stage === "kyc") now = 2; else if (c.stage === "review") now = 3;
    else if (openEng || signedUnpaid.length) now = 3; else if (!submitted && (todo.length || data.checklist.length || c.wanted_service)) now = 4;
    const onboarding = !!c.wanted_service && now < 5;
    $("steps").classList.toggle("hide", !onboarding);
    if (data.shortFlow) ["Accept & sign", "Your ID", "Pay", "Documents"].forEach((t, i) => { $("steps").children[i].textContent = t; });
    [...$("steps").children].forEach((li, i) => { const n = i + 1; li.className = n < now ? "done" : n === now ? "now" : ""; });
    // the ID was not accepted: say why and ask for a new one. An existing client keeps the whole portal meanwhile.
    const again = data.idAgain && ["kyc", "active"].includes(c.stage);
    $("kycBox").classList.toggle("hide", c.stage !== "kyc" && !again);
    $("kycTitle").textContent = again ? "Please send a new photo of your ID" : "Step 2: show us your ID";
    $("kycAgain").classList.toggle("hide", !again); if (again) $("kycAgain").textContent = "We could not accept the last one: " + data.idAgain;
    if (again && c.stage === "active") { $("kycForm").classList.remove("hide"); $("kycAuto").classList.add("hide"); $("kycNextBox").classList.add("hide"); $("kAddr").closest(".big-file").classList.add("hide"); }
    if (c.stage === "kyc" && data.kycHave) $("kycNextBox").classList.toggle("hide", !data.kycHave.id);
    if (c.stage === "kyc" && data.kycHave) [["kId", data.kycHave.id], ["kAddr", data.kycHave.address]].forEach(([id, ok]) => {
      if (!ok) return; const lab = $(id).closest(".big-file"); lab.classList.add("has"); lab.querySelector("small").textContent = "✓ Received";
    });
    if (c.stage === "kyc" && data.kycAuto) {
      $("kycAuto").classList.remove("hide");
      if (!window.__manualKyc) $("kycForm").classList.add("hide");
      // Back from Didit: fetch the result (the webhook may still be on its way)
      if (new URLSearchParams(location.search).get("kyc") && (window.__kycTries = (window.__kycTries || 0) + 1) <= 8) {
        msg($("kycAutoMsg"), "Checking your result… this takes a few seconds.", true);
        setTimeout(async () => { try { await api("/api/portal/kyc/sync", { method: "POST" }); } catch (e) {} loadDash(); }, window.__kycTries === 1 ? 500 : 4000);
      } else if (window.__kycTries > 8) {
        msg($("kycAutoMsg"), "We have not received the result yet. If you finished the check, it may take a few minutes. You can also try again.");
      }
    } else if (c.stage !== "kyc" && new URLSearchParams(location.search).get("kyc")) history.replaceState(null, "", "/portal");
    const ask = c.stage === "kyc" && data.readyAsk;
    $("kycReadyBox").classList.toggle("hide", !ask || ask.ready);
    if (ask) $("kycReadyText").textContent = "I am ready to pay " + gbp(ask.fee_pence) + " for " + ask.service + " once my ID is approved. Nothing is taken now.";
    $("reviewBox").classList.toggle("hide", c.stage !== "review");
    const locked = c.stage === "kyc" || c.stage === "review" || (onboarding && !data.services.length && !data.documents.length && !data.orders.length);
    document.querySelectorAll("#dash .tabs, #dash .tab, #stats, #trackBox, #taxBox").forEach(x => x.classList.toggle("hide-locked", locked));
    placeChat(locked);

    const cards = [];
    if (openEng) cards.push(agreementCard(openEng, unpaid.find(i => i.engagement_id === openEng.id)));
    signedUnpaid.forEach(i => cards.push(payCard(i, data.bank || {})));
    data.documents.filter(d => d.needs_approval && !d.approved_at).forEach(d => cards.push(approveCard(d)));
    (data.plans || []).filter(p => p.status === "pending").forEach(p => cards.push(planCard(p, data.bank || {})));
    if (new URLSearchParams(location.search).get("plan")) { cards.unshift(el("div", { class: "card action" }, el("h2", {}, "Thank you, your monthly payment is set up"), el("p", { class: "muted" }, "Your first payment is taken on the date agreed (Direct Debit takes 3 to 5 working days to arrive). Each month's receipt appears under My orders."))); history.replaceState(null, "", "/portal"); }
    if (c.stage === "active" && !openEng && !signedUnpaid.length && !submitted) cards.push(checklistCard(data.checklist));
    drawNeed(c.stage === "active" ? data.checklist : []);
    if (submitted && new URLSearchParams(location.search).get("submitted") === null && window.__justSubmitted) cards.push(el("div", { class: "card action" }, el("h2", {}, "Thank you, we have your documents"), el("p", { class: "muted" }, "Your work is now under review. Follow the status below.")));
    // Back from Stripe: wait for the confirmation to arrive (webhook) and refresh
    const paidParam = Number(new URLSearchParams(location.search).get("paid"));
    if (paidParam) {
      const pi = data.invoices.find(i => i.id === paidParam);
      if (pi && pi.status === "unpaid" && (window.__paidTries = (window.__paidTries || 0) + 1) <= 10) {
        cards.unshift(el("div", { class: "card action" }, el("h2", {}, "Thank you, confirming your payment…"), el("p", { class: "muted" }, "This usually takes a few seconds. Direct Debit payments take 3 to 5 working days and you can carry on meanwhile.")));
        setTimeout(loadDash, 3000);
      } else history.replaceState(null, "", "/portal");
    }
    $("actionBox").replaceChildren(...cards);
    // shorter steps: once the ID is approved the client lands on the payment, not on the menu
    if (data.shortFlow && onboarding && now === 3 && signedUnpaid.length && !window.__toPay || new URLSearchParams(location.search).get("unpaid") && signedUnpaid.length && !window.__toPay) { window.__toPay = true; setTimeout(() => $("actionBox").scrollIntoView({ block: "start" }), 600); }

    const cnt = st => data.services.filter(s => st.includes(s.status)).length;
    const openOrders = data.orders.filter(o => ["New", "Accepted", "In progress"].includes(o.status)).length;
    const stat = (n, label, tab) => el("button", { class: "stat", type: "button", onclick: () => { const b = document.querySelector('[data-tab="' + tab + '"]'); if (b) { b.click(); b.scrollIntoView({ behavior: "smooth" }); } } }, el("b", {}, n), el("span", {}, label));
    $("stats").replaceChildren(
      stat(cnt(["Under review", "Not started", "Waiting for client"]), "Under review", "tServices"),
      stat(cnt(["In progress"]), "Working on it", "tServices"),
      stat(cnt(["Completed", "Submitted"]), "Completed", "tServices"),
      stat(data.documents.length, "Documents", "tDocs"),
      stat(data.orders.length, "Orders" + (openOrders ? " (" + openOrders + " open)" : ""), "tOrders"));
    // what the client owes HMRC, by when, and how to pay
    $("taxBox").replaceChildren(...(data.taxBills || []).map(b => {
      const left = Math.round((Date.parse(b.due_date + "T00:00:00Z") - Date.parse(new Date().toISOString().slice(0, 10) + "T00:00:00Z")) / 864e5);
      return el("div", { class: "card tax-bill" + (b.client_paid_at ? " paid" : left < 0 ? " late" : "") },
        el("div", { class: "tax-main" }, el("small", {}, b.client_paid_at ? "You told us this is paid" : "To pay HMRC"), el("b", { class: "tax-amt" }, gbp(b.amount_pence)), el("div", {}, b.label)),
        b.client_paid_at ? null : el("div", { class: "tax-side" },
          el("p", {}, el("b", {}, "Pay by " + date(b.due_date)), " · " + (left < 0 ? Math.abs(left) + " days late, please pay as soon as you can" : left === 0 ? "today" : left + " day" + (left === 1 ? "" : "s") + " left")),
          el("p", { class: "muted" }, b.ref + " You pay HMRC directly, not NextGen."),
          el("p", { class: "row", style: "gap:8px;flex-wrap:wrap" },
            b.pay ? el("a", { class: "btn gold small", href: b.pay, target: "_blank", rel: "noopener" }, "Pay on GOV.UK") : null,
            el("button", { class: "btn line small", type: "button", onclick: async ev => { ev.currentTarget.disabled = true; try { await api("/api/portal/tax-bills/" + b.id + "/paid", { method: "POST", body: {} }); } catch (e) {} await loadDash(); } }, "I have paid this"))));
    }));
    // where each paid job is, step by step
    $("trackBox").replaceChildren(...(data.tracker || []).map(t => el("div", { class: "card wt" + (t.your_turn ? " wt-you" : "") + (t.done ? " wt-done" : "") },
      el("div", { class: "wt-head" }, el("b", {}, t.service + (t.period ? " · " + t.period : "")), el("span", { class: "wt-tag" }, t.done ? "Finished" : t.your_turn ? "Waiting for you" : "With us")),
      el("ol", { class: "wt-steps", "aria-label": "Progress" }, t.steps.map((x, i) => el("li", { class: i < t.now ? "done" : i === t.now ? "now" : "", "aria-current": i === t.now ? "step" : null },
        el("i", { "aria-hidden": "true" }, i < t.now ? "✓" : String(i + 1)), el("span", {}, x.name), x.at ? el("small", {}, date(x.at)) : null))),
      el("p", { class: "wt-note" }, t.note),
      t.due_date ? el("p", { class: "muted wt-due" }, "Official deadline: " + date(t.due_date)) : null)));
    const svcName = id => (data.services.find(s => s.id === id) || {}).service || "";
    $("servicesBox").replaceChildren(table([
      ["Service", s => el("span", {}, el("b", {}, s.service), s.period ? el("small", { class: "muted" }, " · " + s.period) : null, s.notes ? el("div", { class: "muted" }, s.notes) : null)],
      ["Status", s => pill(s.status === "In progress" ? "In progress" : s.status)],
      ["Due", s => s.due_date && !["Completed", "Submitted"].includes(s.status) ? el("span", {}, date(s.due_date), s.due_label ? el("div", { class: "muted" }, s.due_label) : null) : ""],
      ["Updated", s => date(s.updated_at || s.start_date)],
      ["Started", s => date(s.start_date)],
      ["Completed", s => date(s.completed_date)],
      ["Fee", s => s.fee || ""],
    ], data.services, "Nothing here yet. Once you submit your documents, your work will show here with its status."));

    const dcols = [
      ["Document", d => el("span", {}, el("b", {}, d.title.replace(/^Other: /, "")), d.ref ? el("span", { class: "pill ref" }, d.ref) : null, el("div", { class: "muted" }, d.filename + " · " + size(d.size) + (d.valid_until ? " · valid until " + date(d.valid_until) : "")))],
      ["For", d => svcName(d.service_id)],
      ["Status", d => d.approved_at ? pill("Approved") : d.change_requested ? pill("Changes requested") : d.needs_approval ? pill("Waiting for approval") : d.category === "draft" ? pill("Replaced") : ""],
      ["Date", d => date(d.created_at)],
      ["", d => el("span", { class: "row", style: "gap:6px;flex-wrap:nowrap" }, el("a", { class: "btn small", href: "/api/portal/documents/" + d.id + "/download" }, "Download"),
        // their own uploads (not ID photos or payment proofs) can be removed, e.g. a file sent twice
        d.uploaded_by !== "firm" && !/^kyc/.test(d.category || "") && d.category !== "payment_proof" ? el("button", { class: "btn small line", type: "button", onclick: async ev => {
          if (!confirm("Remove " + d.filename + "? We will no longer see it.")) return;
          ev.currentTarget.disabled = true;
          try { await api("/api/portal/documents/" + d.id, { method: "DELETE" }); await loadDash(); } catch (e) { alert(e.message); ev.currentTarget.disabled = false; }
        } }, "Remove") : null)],
    ];
    const firm = t => data.documents.filter(d => d.uploaded_by === "firm" && (d.category || "general") === t);
    const grp = (label, list) => list.length ? el("div", { class: "docgroup" }, el("h3", {}, label, el("span", { class: "count" }, list.length)), table(dcols, list, "")) : null;
    const groups = [grp("Drafts for your review", firm("draft")), grp("Final documents", firm("final")), grp("Filed: submission receipts", firm("submitted")), grp("Certificates and letters", firm("certificate")),
      grp("Other from NextGen", firm("general")), grp("Sent by you", data.documents.filter(d => d.uploaded_by !== "firm" && d.category !== "payment_proof" && !/^kyc/.test(d.category || ""))), grp("Payment proofs", data.documents.filter(d => d.category === "payment_proof"))].filter(Boolean);
    $("docsBox").replaceChildren(...(groups.length ? groups : [el("p", { class: "muted" }, "No documents yet.")]));

    const agreements = data.engagements.filter(e => e.status === "signed");
    $("ordersBox").replaceChildren(
      table([
        ["Order", o => el("span", {}, el("b", {}, "#" + o.id + " " + o.service), el("div", { class: "muted" }, o.details))],
        ["Status", o => pill(o.status)],
        ["Placed", o => date(o.created_at)],
        ["Note from NextGen", o => o.firm_note || ""],
      ], data.orders, "You have not placed any orders yet."),
      (data.plans || []).length ? el("h3", { style: "margin-top:24px" }, "Monthly plans") : "",
      (data.plans || []).length ? table([["Plan", p => el("b", {}, p.service)], ["Monthly", p => gbpP(p.amount_pence)], ["Status", p => pill(p.status === "pending" ? "Waiting for you" : p.label)], ["Paid so far", p => p.months_paid + " month" + (p.months_paid === 1 ? "" : "s")]], data.plans, "") : "",
      el("h3", { style: "margin-top:24px" }, "Invoices"),
      table([
        ["Invoice", i => el("b", {}, i.number)], ["For", i => i.description], ["Amount", i => gbp(i.amount_pence)],
        ["Status", i => pill(i.status === "paid" ? "Paid" : i.status === "cancelled" ? "Cancelled" : "Unpaid")], ["Date", i => date(i.created_at)],
        ["", i => i.status === "cancelled" ? "" : el("a", { class: "btn line small", href: "/api/portal/invoices/" + i.id + "/view", target: "_blank", rel: "noopener" }, "View / download")],
      ], data.invoices, "No invoices yet."),
      el("h3", { style: "margin-top:24px" }, "Signed agreements"),
      table([
        ["Service", e => e.service + (e.period ? " · " + e.period : "")], ["Signed by", e => e.signed_name], ["Date", e => date(e.signed_at)],
        ["", e => el("button", { class: "btn line small", type: "button", onclick: ev => { const n = ev.target.closest("tr").nextElementSibling; if (n && n.dataset.letter) { n.remove(); return; } const tr = el("tr", { "data-letter": "1" }, el("td", { colspan: "4" }, el("div", { class: "letter" }, e.letter_text))); ev.target.closest("tr").after(tr); } }, "View")],
      ], agreements, "None yet."));

    const sel = $("oService");
    if (sel.options.length < 2) data.serviceList.forEach(s => sel.append(el("option", { value: s }, s)));
    show("dash");
    if (window.NG) window.NG.afterDash(data);
    if (window.NGHome) window.NGHome.render(data);
  }

  $("orderForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; busy(f, true); msg($("orderMsg"), "");
    try {
      const r = await api("/api/portal/orders", { method: "POST", body: { service: $("oService").value, details: $("oDetails").value } });
      f.reset(); msg($("orderMsg"), "Thank you. Order #" + r.id + " is placed. We will reply within 1 hour during office hours.", true);
      await loadDash();
    } catch (e) { msg($("orderMsg"), e.message); }
    busy(f, false);
  });

  $("upForm").addEventListener("submit", async ev => {
    ev.preventDefault();
    const f = ev.target; msg($("upMsg"), "");
    const list = [...$("upFile").files];
    if (!list.length) { msg($("upMsg"), "Choose a file first."); return; }
    const big = list.find(x => x.size > 20 * 1024 * 1024);
    if (big) { msg($("upMsg"), big.name + " is over 20 MB. Files must be 20 MB or smaller."); return; }
    const title = $("upTitle").value.trim();
    if (title.length < 3) { msg($("upMsg"), "Please write what this document is."); $("upTitle").focus(); return; }
    // several files: one upload each, all with the same description
    busy(f, true); let done = 0; const failed = [];
    for (const file of list) {
      msg($("upMsg"), "Uploading " + (done + failed.length + 1) + " of " + list.length + "…", true);
      const fd = new FormData(); fd.append("file", file); fd.append("title", title);
      try { await api("/api/portal/upload", { method: "POST", body: fd }); done++; } catch (e) { failed.push(e.status === 409 ? e.message : file.name + ": " + e.message); }
    }
    if (done) f.reset();
    msg($("upMsg"), failed.length ? (done ? done + " uploaded. " : "") + failed.join(" · ") : (done === 1 ? "Uploaded. Thank you." : done + " files uploaded. Thank you."), !failed.length);
    if (done) await loadDash();
    busy(f, false);
  });

  // photo of an HMRC letter: goes straight to our To do list
  $("hmrcForm").addEventListener("submit", async ev => {
    ev.preventDefault(); const f = ev.target, list = [...$("hmrcFile").files]; msg($("hmrcMsg"), "");
    if (!list.length) { msg($("hmrcMsg"), "Choose a photo or PDF of the letter first."); return; }
    busy(f, true); let done = 0; const failed = [];
    for (const file of list) {
      const fd = new FormData(); fd.append("file", file); fd.append("hmrc_letter", "1"); fd.append("title", $("hmrcNote").value.trim());
      try { await api("/api/portal/upload", { method: "POST", body: fd }); done++; } catch (e) { failed.push(e.message); }
    }
    busy(f, false); if (done) { f.reset(); await loadDash(); }
    msg($("hmrcMsg"), failed.length ? (done ? done + " sent. " : "") + failed.join(" · ") : "Thank you, we have your letter. We will read it and message you here.", !failed.length);
  });

  tabs(document.querySelector("#dash"));
  $("upScan").append(window.P.scanButton($("upFile"), { name: "Document", onReady: () => { if (!$("upTitle").value) $("upTitle").focus(); } }));
  start();
})();
