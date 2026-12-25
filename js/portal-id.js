// Checking a client's ID on the admin pages: the photos, Approve, and Reject with a reason. The server says beforehand what Approve will send.
(function () {
  const P = window.P, { api, el, msg, date } = P, gbp = p => "£" + (p / 100).toLocaleString("en-GB", { minimumFractionDigits: 2 });
  const WHY = ["The photo is blurred or too dark", "Part of the document is cut off", "The document has expired", "The name does not match your account", "This is not a passport or driving licence", "The photo page is missing"];
  const NEXT = {
    none: () => "Approving sends nothing to the client.",
    invoice: d => "Approving sends the client the engagement letter and invoice for " + d.quote.service + " (" + gbp(d.quote.fee_pence) + ").",
    invite: () => "Approving opens the client's portal and emails them.",
    fee: () => "Approving sends nothing yet. You then set the fee on the client's page.",
  };
  const DONE = { none: "ID approved. Nothing was sent to the client.", invoice: "ID approved. The letter and invoice were sent.", invite: "ID approved. The portal is open and the client was emailed.", fee: "ID approved. Now set the fee on the client's page.", failed: "ID approved, but the letter and invoice could not be sent. Open the client and send them from there." };
  P.idCheck = async (box, id, changed) => {
    box.replaceChildren(el("p", { class: "muted" }, "Loading the ID…")); let d;
    try { d = await api("/api/admin/clients/" + id + "/id-review"); } catch (e) { return box.replaceChildren(el("p", { class: "msg err" }, e.message)); }
    const out = el("div", { role: "status" }), openClient = el("button", { class: "btn small line", type: "button", onclick: () => window.NGAdmin && window.NGAdmin.open(id, "overview") }, "Open client");
    const pic = x => { const u = "/api/admin/documents/" + x.id + "/download", img = /^image\/(jpeg|png|webp)$/.test(x.type) || /\.(jpe?g|png|webp)$/i.test(x.name), f = el("figure", { class: "id-pic" });
      const link = () => el("a", { class: "btn small line", href: u }, /pdf/i.test(x.type + x.name) ? "Open the PDF" : "Open the file");
      if (img) { const i = el("img", { src: u, alt: x.title + " of " + d.name, onclick: () => f.classList.toggle("big") }); i.addEventListener("error", () => i.replaceWith(link())); f.append(i); } else f.append(link());
      f.append(el("figcaption", {}, el("b", {}, x.title), " " + date(x.at))); return f; };
    const finish = (t, ok) => { box.replaceChildren(el("p", { class: "msg " + (ok ? "ok" : "err") }, t), openClient); if (changed) changed(); };
    const send = async (b, path, body, f) => { box.querySelectorAll("button").forEach(x => x.disabled = true); try { f(await api("/api/admin/clients/" + id + path, { method: "POST", body })); } catch (e) { box.querySelectorAll("button").forEach(x => x.disabled = false); msg(out, e.message); } };
    const sel = el("select", { "aria-label": "Reason" }, el("option", { value: "" }, "Choose the reason"), WHY.map(w => el("option", { value: w }, w)), el("option", { value: "other" }, "Another reason")), own = el("input", { class: "hide", placeholder: "Write the reason. The client sees it.", "aria-label": "Your own reason", maxlength: 300 });
    sel.addEventListener("change", () => { own.classList.toggle("hide", sel.value !== "other"); if (sel.value === "other") own.focus(); });
    const rej = el("div", { class: "id-rej hide" }, el("p", { class: "muted" }, "The client gets an email with this reason and can add a new photo in their portal. They are not turned away, and the old file stays on record."), sel, own,
      el("p", { class: "row", style: "gap:8px;flex-wrap:wrap" }, el("button", { class: "btn danger small", type: "button", onclick: ev => send(ev.currentTarget, "/id-reject", { reason: sel.value === "other" ? own.value : sel.value }, r => finish(r.emailed ? "ID not accepted. The client was emailed and asked for a new one." : "ID not accepted, but the email could not be sent. Please write to the client.", r.emailed)) }, "Reject and email the client"), el("button", { class: "btn small line", type: "button", onclick: () => { rej.classList.add("hide"); act.classList.remove("hide"); } }, "Back")));
    const act = el("div", { class: "row id-act" }, el("button", { class: "btn gold", type: "button", onclick: ev => send(ev.currentTarget, "/id-approve", {}, r => finish(DONE[r.sent] || "ID approved.", r.sent !== "failed")) }, "✓ Approve"), el("button", { class: "btn danger", type: "button", onclick: () => { act.classList.add("hide"); rej.classList.remove("hide"); sel.focus(); } }, "✕ Reject"), openClient);
    const can = !d.checked_at && d.docs.some(x => !x.address);
    box.replaceChildren(el("p", {}, "Does the name match ", el("b", {}, d.name), d.company ? " (" + d.company + ")" : "", ", can you read it, and is it still valid?"), d.docs.length ? el("div", { class: "id-pics" }, d.docs.map(pic)) : el("p", { class: "muted" }, "No ID file here."), d.auto ? el("p", { class: "muted" }, "Automatic check: " + d.auto.status + (d.auto.summary ? ". " + d.auto.summary : "")) : "",
      can ? el("p", { class: "muted" }, NEXT[d.next](d)) : el("p", { class: "msg ok" }, d.checked_at ? "Already approved on " + date(d.checked_at) + "." : "Waiting for a new ID from the client: " + d.asked), can ? act : openClient, can ? rej : "", out);
  };
})();
