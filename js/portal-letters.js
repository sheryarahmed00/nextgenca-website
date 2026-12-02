// Admin: Letters tab. Issue QR-verified letters, keep the register, add the signed PDF fingerprint.
// Staff login is enough (no GitHub key or register password). All data inserted with textContent.
(function () {
  const { api, el, msg, date, pill } = window.P;
  const $ = id => document.getElementById(id);
  const SITE = location.origin;
  const SIGNER = "Sheryar Ahmed ACA, ICAEW Chartered Accountant";
  const LEGACY = ["h3ioktyiu53j"]; // letters issued with the old GitHub register
  const TYPES = {
    "Income and visa": ["Income certificate", "Accountant's letter for UK spouse or partner visa", "Accountant's letter for UK family visa", "Accountant's letter for Skilled Worker visa", "Accountant's letter for student visa (sponsor's income)", "Accountant's letter for UK visitor visa", "Accountant's letter for Schengen visa", "Accountant's letter for overseas visa (other country)", "Sponsor's income confirmation", "Confirmation of self-employment", "Confirmation of company directorship and shareholding", "Confirmation of dividend income", "Confirmation of rental income", "Salary confirmation for employee (payroll client)"],
    "Mortgage, renting and finance": ["Accountant's certificate for mortgage lender", "Accountant's reference letter for mortgage", "Income confirmation for letting agent or landlord", "Lender or bank form completed and signed", "Comfort letter for bank or lender", "Income confirmation for school fees, bursary or funding"],
    "Accounts and tax": ["Certified copy of accounts", "Certified copy of tax return or SA302", "Certificate of turnover", "Net worth statement", "Source of funds letter", "Source of wealth letter", "Confirmation of tax returns filed and up to date", "Confirmation of tax paid", "Confirmation of VAT registration status", "Grant or funding expenditure certificate"],
    "Professional": ["Confirmation that we act as your accountant or tax agent", "Accountant's reference letter", "Professional clearance letter", "Other"],
  };
  const today = () => { const d = new Date(); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const addMonths = (s, n) => { const d = new Date(s + "T00:00:00"), day = d.getDate(); d.setMonth(d.getMonth() + n); if (d.getDate() !== day) d.setDate(0); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
  const link = r => SITE + "/verify#" + r.id + "." + r.key;
  const statusOf = r => r.status === "withdrawn" ? "Withdrawn" : r.validUntil && r.validUntil < today() ? "Expired" : "Valid";
  let ITEMS = [], EDIT = null, IMPORTED = true;

  const host = $("lettersBox"); if (!host) return;

  // ---------- issue form ----------
  const f = el("form", { novalidate: true, class: "letter-form" });
  const inp = (label, name, attrs) => el("div", {}, el("label", {}, label), el("input", Object.assign({ name }, attrs || {})));
  const typeSel = el("select", { name: "type" }, Object.entries(TYPES).map(([g, list]) => el("optgroup", { label: g }, list.map(t => el("option", {}, t)))));
  const typeOther = inp("Other type (if \"Other\")", "typeOther");
  const valid = el("select", { name: "valid" }, [["1", "1 month"], ["3", "3 months"], ["6", "6 months"], ["12", "12 months"], ["0", "No expiry"], ["custom", "Choose a date"]].map(([v, t]) => el("option", { value: v, selected: v === "3" ? "" : null }, t)));
  const customWrap = el("div", { class: "hide" }, el("label", {}, "Valid until"), el("input", { name: "validUntil", type: "date" }));
  valid.addEventListener("change", () => customWrap.classList.toggle("hide", valid.value !== "custom"));
  const fm = el("div", { role: "status" });
  const btn = el("button", { class: "btn gold", type: "submit" }, "Issue letter and create QR code");
  const cancelEdit = el("button", { class: "btn line hide", type: "button", onclick: () => endEdit() }, "Cancel editing");
  f.append(
    el("div", { class: "grid2" }, inp("Issued to (client full name, as on the letter) *", "issuedTo", { required: true, maxlength: 150 }), inp("Addressed to", "addressedTo", { placeholder: "e.g. To whom it may concern / Embassy of Italy", maxlength: 150 })),
    el("div", { class: "grid2" }, el("div", {}, el("label", {}, "Type of letter *"), typeSel), typeOther),
    inp("Purpose *", "purpose", { required: true, placeholder: "e.g. Schengen visa application (Italy)", maxlength: 200 }),
    el("div", { class: "grid2" }, inp("Date issued *", "issueDate", { type: "date", value: today() }), el("div", {}, el("label", {}, "Valid for"), valid)),
    customWrap,
    el("div", { class: "grid2" }, inp("Signed by", "signedBy", { value: SIGNER, maxlength: 150 }), inp("Public note (optional, shown on the verify page)", "note", { maxlength: 300 })),
    el("p", { class: "row", style: "margin-top:14px" }, btn, cancelEdit), fm);
  const formData = () => {
    const g = n => f.elements[n].value.trim();
    const issueDate = g("issueDate"), v = valid.value;
    return { issuedTo: g("issuedTo"), addressedTo: g("addressedTo"), type: typeSel.value === "Other" ? g("typeOther") : typeSel.value, purpose: g("purpose"), issueDate,
      validUntil: v === "custom" ? g("validUntil") : v === "0" ? "" : addMonths(issueDate, +v), signedBy: g("signedBy"), note: g("note") };
  };
  function endEdit() { EDIT = null; f.reset(); f.elements.issueDate.value = today(); f.elements.signedBy.value = SIGNER; customWrap.classList.add("hide"); btn.textContent = "Issue letter and create QR code"; cancelEdit.classList.add("hide"); msg(fm, ""); }
  function startEdit(r) {
    EDIT = r;
    for (const n of ["issuedTo", "addressedTo", "purpose", "issueDate", "signedBy", "note"]) f.elements[n].value = r[n] || "";
    const known = [...typeSel.options].some(o => o.value === r.type);
    typeSel.value = known ? r.type : "Other"; f.elements.typeOther.value = known ? "" : r.type;
    valid.value = r.validUntil ? "custom" : "0"; f.elements.validUntil.value = r.validUntil || ""; customWrap.classList.toggle("hide", !r.validUntil);
    btn.textContent = "Save changes to " + r.ref; cancelEdit.classList.remove("hide");
    msg(fm, "Editing " + r.ref + ". The QR code and link stay the same.", true);
    f.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  f.addEventListener("submit", async ev => {
    ev.preventDefault(); msg(fm, "");
    const d = formData();
    if (!d.issuedTo || !d.type || !d.purpose || !d.issueDate) { msg(fm, "Fill in who it is issued to, the type, the purpose and the date issued."); return; }
    if (valid.value === "custom" && !d.validUntil) { msg(fm, "Choose the \"valid until\" date."); return; }
    const sum = "\n\nIssued to: " + d.issuedTo + "\nType: " + d.type + "\nPurpose: " + d.purpose + "\nIssued: " + date(d.issueDate) + "\nValid until: " + (d.validUntil ? date(d.validUntil) : "No expiry");
    if (!confirm((EDIT ? "Save changes to " + EDIT.ref + "?" : "Issue this letter?") + sum)) return;
    btn.disabled = true;
    try {
      if (EDIT) { const ref = EDIT.ref; await api("/api/admin/letters/" + EDIT.id, { method: "PUT", body: d }); endEdit(); msg(fm, "Saved changes to " + ref + ".", true); await load(); }
      else { const r = await api("/api/admin/letters", { method: "POST", body: d }); endEdit(); msg(fm, "Issued " + r.item.ref + ". Its QR code is below.", true); await load(); showQR(r.item); }
    } catch (e) { msg(fm, e.message); }
    btn.disabled = false;
  });

  // ---------- QR ----------
  const qrCanvas = el("canvas", { width: 900, height: 1100, class: "qr-canvas" });
  const qrRef = el("span"), qrRef2 = el("span"), qrLink = el("code", { class: "qr-link" }), view = el("a", { class: "btn line", target: "_blank", rel: "noopener" }, "View verify page");
  let curRef = "";
  const qrBox = el("div", { class: "card hide qr-card" }, el("h2", {}, "QR code for ", qrRef),
    el("div", { class: "qr-wrap" }, qrCanvas, el("div", {},
      el("p", {}, "1. Put the reference at the top of the letter: ", el("b", { class: "ref-big-txt" }, "Our ref: ", qrRef2), " (press Copy reference)."),
      el("p", {}, "2. Put this QR code on the letter (bottom corner of the last page works well). The reference is printed on it too."),
      el("p", {}, "3. Sign it with your Adobe digital signature."),
      el("p", {}, el("b", {}, "Verification link"), el("br"), qrLink),
      el("p", { class: "row" },
        el("button", { class: "btn gold", type: "button", onclick: () => { const a = document.createElement("a"); a.href = qrCanvas.toDataURL("image/png"); a.download = "QR " + curRef + ".png"; a.click(); } }, "Download QR (PNG)"),
        el("button", { class: "btn line", type: "button", onclick: ev => { navigator.clipboard && navigator.clipboard.writeText("Our ref: " + curRef); ev.target.textContent = "Copied"; setTimeout(() => ev.target.textContent = "Copy reference", 1500); } }, "Copy reference"),
        el("button", { class: "btn line", type: "button", onclick: ev => { navigator.clipboard && navigator.clipboard.writeText(qrLink.textContent); ev.target.textContent = "Copied"; setTimeout(() => ev.target.textContent = "Copy link", 1500); } }, "Copy link"), view),
      el("p", { class: "muted" }, "The verify page works straight away. After you sign the final PDF, press \"Add signed PDF\" in the register so anyone can check their copy has not been altered."))));
  function showQR(r) {
    curRef = r.ref; qrRef.textContent = r.ref; qrRef2.textContent = r.ref; qrLink.textContent = link(r); view.href = link(r); qrBox.classList.remove("hide");
    const qr = window.qrcode(0, "M"); qr.addData(link(r)); qr.make();
    const x = qrCanvas.getContext("2d"), W = qrCanvas.width, n = qr.getModuleCount(), quiet = 4, size = 700, cell = Math.floor(size / (n + quiet * 2)), qs = cell * (n + quiet * 2), ox = (W - qs) / 2, oy = 110;
    x.fillStyle = "#fff"; x.fillRect(0, 0, W, qrCanvas.height);
    x.textAlign = "center"; x.fillStyle = "#12284a"; x.font = "800 64px Manrope, Arial, sans-serif"; x.fillText(r.ref, W / 2, 92);
    x.fillStyle = "#0b1b34";
    for (let rr = 0; rr < n; rr++) for (let c = 0; c < n; c++) if (qr.isDark(rr, c)) x.fillRect(ox + (c + quiet) * cell, oy + (rr + quiet) * cell, cell, cell);
    const y = oy + qs + 40; x.textAlign = "center";
    x.fillStyle = "#b8913f"; x.fillRect(W / 2 - 60, y - 22, 120, 3);
    x.fillStyle = "#12284a"; x.font = "700 46px Manrope, Arial, sans-serif"; x.fillText("Scan to verify this letter", W / 2, y + 32);
    x.font = "600 34px Manrope, Arial, sans-serif"; x.fillStyle = "#5a6679"; x.fillText("nextgenca.co.uk/verify", W / 2, y + 84);
    x.font = "800 38px Manrope, Arial, sans-serif"; x.fillStyle = "#12284a"; x.fillText("Our ref: " + r.ref, W / 2, y + 140);
    qrBox.scrollIntoView({ behavior: "smooth", block: "start" });
  }

  // ---------- register ----------
  const search = el("input", { type: "search", placeholder: "Search name, reference, type…", style: "max-width:320px" });
  const regInfo = el("p", { class: "muted" });
  const rows = el("div");
  const pdfPick = el("input", { type: "file", accept: "application/pdf,.pdf", class: "hide" });
  let pdfTarget = null;
  pdfPick.addEventListener("change", async () => {
    const file = pdfPick.files[0], r = pdfTarget; pdfPick.value = ""; pdfTarget = null; if (!file || !r) return;
    const h = [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map(b => b.toString(16).padStart(2, "0")).join("");
    if (!confirm("Link \"" + file.name + "\" to " + r.ref + "?\n\nUse the final signed PDF exactly as you will send it. Any later change to the file (even re-saving) will make the check fail.")) return;
    try { await api("/api/admin/letters/" + r.id, { method: "PUT", body: { docHash: h, docName: file.name } }); await load(); alert("Done. People who verify " + r.ref + " can now check their PDF copy."); } catch (e) { alert(e.message); }
  });
  function render() {
    const q = search.value.trim().toLowerCase();
    const list = ITEMS.filter(r => !q || [r.ref, r.issuedTo, r.type, r.purpose, r.addressedTo].join(" ").toLowerCase().includes(q));
    regInfo.textContent = ITEMS.length ? ITEMS.length + " letter" + (ITEMS.length > 1 ? "s" : "") + " on record." : "No letters issued yet.";
    rows.replaceChildren(window.P.table([
      ["Ref", r => el("b", {}, r.ref)],
      ["Issued to", r => el("span", {}, r.issuedTo, r.addressedTo ? el("div", { class: "muted" }, r.addressedTo) : null)],
      ["Type / purpose", r => el("span", {}, r.type, el("div", { class: "muted" }, r.purpose))],
      ["Issued", r => date(r.issueDate)],
      ["Valid until", r => r.validUntil ? date(r.validUntil) : "No expiry"],
      ["Status", r => el("span", {}, pill(statusOf(r)), r.docHash ? el("div", { class: "muted" }, "PDF added") : null)],
      ["", r => el("span", { class: "row", style: "gap:6px" },
        el("a", { class: "btn small line", href: link(r), target: "_blank", rel: "noopener" }, "View"),
        el("button", { class: "btn small", type: "button", onclick: () => showQR(r) }, "QR"),
        el("button", { class: "btn small line", type: "button", onclick: () => startEdit(r) }, "Edit"),
        el("button", { class: "btn small line", type: "button", onclick: () => { pdfTarget = r; pdfPick.click(); } }, r.docHash ? "Replace PDF" : "Add signed PDF"),
        r.status === "withdrawn" ? null : el("button", { class: "btn small danger", type: "button", onclick: async () => {
          if (!confirm("Withdraw " + r.ref + " (" + r.issuedTo + ")?\n\nAnyone scanning its QR code will be told it has been withdrawn and must not be relied upon.")) return;
          try { await api("/api/admin/letters/" + r.id, { method: "PUT", body: { action: "withdraw" } }); await load(); } catch (e) { alert(e.message); }
        } }, "Withdraw"))],
    ], list, "No letters match."));
  }
  function csv() {
    const q = v => '"' + String(v == null ? "" : v).replace(/"/g, '""') + '"';
    const out = [["Reference", "Issued to", "Addressed to", "Type", "Purpose", "Date issued", "Valid until", "Signed by", "Status", "Signed PDF", "Verification link"]]
      .concat(ITEMS.map(r => [r.ref, r.issuedTo, r.addressedTo, r.type, r.purpose, r.issueDate, r.validUntil || "No expiry", r.signedBy, statusOf(r), r.docName || "", link(r)]));
    const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob(["﻿" + out.map(x => x.map(q).join(",")).join("\r\n")], { type: "text/csv" })); a.download = "NextGen letter register " + today() + ".csv"; a.click();
  }

  // ---------- one-time move of letters from the old GitHub register ----------
  const imp = el("div", { class: "card import-card hide" });
  function importBox() {
    const pw = el("input", { type: "password", autocomplete: "off", placeholder: "Old register password" });
    const m = el("div", { role: "status" });
    const go = el("button", { class: "btn gold", type: "button", onclick: async () => {
      msg(m, ""); go.disabled = true;
      try {
        const d64 = s => { s = s.replace(/\s/g, "").replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; return Uint8Array.from(atob(s), c => c.charCodeAt(0)); };
        const kc = await (await fetch("/letters/_keycheck.json", { cache: "no-store" })).json();
        const base = await crypto.subtle.importKey("raw", new TextEncoder().encode(pw.value), "PBKDF2", false, ["deriveKey"]);
        const key = await crypto.subtle.deriveKey({ name: "PBKDF2", salt: d64(kc.salt), iterations: kc.iter, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["decrypt"]);
        const dec = async o => JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: "AES-GCM", iv: d64(o.iv) }, key, d64(o.ct))));
        try { await dec(kc.check); } catch (e) { throw new Error("Wrong register password."); }
        const items = [];
        for (const id of LEGACY) {
          const r = await fetch("/letters/" + id + ".json", { cache: "no-store" }); if (!r.ok) continue;
          const rec = await r.json(); const a = await dec(rec.admin);
          items.push({ id, key: a.key, data: a.data, status: rec.status, withdrawn_on: rec.withdrawn_on });
        }
        const res = await api("/api/admin/letters/import", { method: "POST", body: { items } });
        msg(m, res.imported + " letter(s) moved into the portal. You will not need the GitHub key or this password again.", true);
        setTimeout(load, 1500);
      } catch (e) { msg(m, e.message); go.disabled = false; }
    } }, "Move old letters here");
    const skip = el("button", { class: "linkbtn", type: "button", onclick: async () => { if (!confirm("Skip moving the old letters? Their QR codes keep working, but they will not show in this register. New references will start after them (from NGCA-2026-000" + (LEGACY.length + 1) + ").")) return; try { await api("/api/admin/letters/import", { method: "POST", body: { items: [], reserve: LEGACY.length } }); load(); } catch (e) {} } }, "Skip");
    imp.replaceChildren(el("h2", {}, "One-time step: bring your old letters across"),
      el("p", { class: "muted" }, "Letters issued on the old page (GitHub key + register password) are moved here once. Type the old register password; your browser unlocks them and saves them in the portal. Their QR codes keep working. After this, the old page is not needed."),
      el("div", { class: "row" }, pw, go, skip), m);
    imp.classList.remove("hide");
  }

  async function load() {
    try { const r = await api("/api/admin/letters"); ITEMS = r.items; IMPORTED = r.imported; }
    catch (e) { regInfo.textContent = e.message; return; }
    if (!IMPORTED) importBox(); else imp.classList.add("hide");
    render();
  }
  search.addEventListener("input", render);
  host.replaceChildren(imp,
    el("div", { class: "card" }, el("h2", {}, "Issue a new letter"), el("p", { class: "muted" }, "Each letter gets a reference (NGCA-YYYY-NNNN) and a QR code. Anyone scanning it sees who it was issued to, when, its purpose and if it is still valid."), f),
    qrBox,
    el("div", { class: "card" }, el("div", { class: "row", style: "justify-content:space-between" }, el("h2", { style: "margin:0" }, "Register"),
      el("span", { class: "row" }, search, el("button", { class: "btn small line", type: "button", onclick: load }, "Refresh"), el("button", { class: "btn small gold", type: "button", onclick: csv }, "Export CSV"))),
      regInfo, rows, pdfPick));
  const tab = document.querySelector('[data-tab="tLetters"]');
  if (tab) tab.addEventListener("click", load);
  if (location.hash === "#letters" && tab) { const w = setInterval(() => { if (!$("app").classList.contains("hide")) { clearInterval(w); tab.click(); } }, 300); }
})();
