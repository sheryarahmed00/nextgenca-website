// Scan documents with the phone camera: take a photo of each page, the pages become one PDF,
// and the PDF is put into the upload box. Everything happens on the phone; nothing is sent until the client presses Upload.
(function () {
  const { el } = window.P;

  // Photo -> cleaned-up JPEG (max 1700px, a little brighter and sharper-looking for paper)
  function toJpeg(file) {
    return new Promise((ok, fail) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const max = 1700, k = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.round(img.naturalWidth * k), h = Math.round(img.naturalHeight * k);
        const c = document.createElement("canvas"); c.width = w; c.height = h;
        const g = c.getContext("2d");
        g.filter = "contrast(1.15) brightness(1.06) saturate(0.9)";
        g.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        c.toBlob(b => b ? b.arrayBuffer().then(buf => ok({ bytes: new Uint8Array(buf), w, h })) : fail(new Error("Could not read the photo")), "image/jpeg", 0.8);
      };
      img.onerror = () => { URL.revokeObjectURL(url); fail(new Error("This photo could not be opened. Try again or choose a JPG.")); };
      img.src = url;
    });
  }

  // Smallest possible PDF writer: one JPEG per page, page shaped like the photo (A4 width).
  function makePdf(pages) {
    const te = new TextEncoder(), parts = [], offsets = [];
    let len = 0;
    const push = x => { const b = typeof x === "string" ? te.encode(x) : x; parts.push(b); len += b.length; };
    push("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    const n = pages.length, kids = [];
    // objects: 1 catalog, 2 pages, then for page i: 3+3i page, 4+3i contents, 5+3i image
    for (let i = 0; i < n; i++) kids.push((3 + 3 * i) + " 0 R");
    const obj = (id, body) => { offsets[id] = len; push(id + " 0 obj\n"); push(body); push("\nendobj\n"); };
    obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
    obj(2, "<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + n + " >>");
    pages.forEach((p, i) => {
      const W = 595.28, H = +(W * p.h / p.w).toFixed(2);
      const pid = 3 + 3 * i, cid = pid + 1, iid = pid + 2;
      obj(pid, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${iid} 0 R >> >> /Contents ${cid} 0 R >>`);
      const cs = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
      obj(cid, `<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`);
      offsets[iid] = len;
      push(`${iid} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`);
      push(p.bytes); push("\nendstream\nendobj\n");
    });
    const total = 3 + 3 * n, xref = len;
    let x = "xref\n0 " + total + "\n0000000000 65535 f \n";
    for (let i = 1; i < total; i++) x += String(offsets[i]).padStart(10, "0") + " 00000 n \n";
    push(x + "trailer\n<< /Size " + total + " /Root 1 0 R >>\nstartxref\n" + xref + "\n%%EOF");
    return new Blob(parts, { type: "application/pdf" });
  }

  // A "Scan with camera" button that fills the given file input with a PDF of the pages.
  function scanButton(input, opts) {
    opts = opts || {};
    const pages = [];
    const cam = el("input", { type: "file", accept: "image/*", capture: "environment", class: "hide", "aria-hidden": "true", tabindex: "-1" });
    const thumbs = el("div", { class: "scan-thumbs" });
    const info = el("p", { class: "muted scan-info" });
    const status = el("div", { role: "status", "aria-live": "polite" });
    const addBtn = el("button", { class: "btn line small", type: "button", onclick: () => cam.click() }, "＋ Add page");
    const doneBtn = el("button", { class: "btn gold small", type: "button", disabled: true }, "Done – make PDF");
    const cancel = el("button", { class: "linkbtn", type: "button", onclick: () => { pages.length = 0; render(); panel.classList.add("hide"); } }, "Cancel");
    const panel = el("div", { class: "scan-panel hide" }, el("b", {}, "📄 Scanning"), info, thumbs, el("div", { class: "row" }, addBtn, doneBtn, cancel), status);
    function render() {
      thumbs.replaceChildren(...pages.map((p, i) => el("figure", { class: "scan-thumb" }, el("img", { src: p.url, alt: "Page " + (i + 1) }),
        el("figcaption", {}, "Page " + (i + 1)), el("button", { type: "button", "aria-label": "Remove page " + (i + 1), onclick: () => { URL.revokeObjectURL(p.url); pages.splice(i, 1); render(); } }, "✕"))));
      info.textContent = pages.length ? pages.length + " page" + (pages.length > 1 ? "s" : "") + ". Add the next page, or press Done." : "Hold the phone over the page, fill the screen with it, and take the photo.";
      doneBtn.disabled = !pages.length;
    }
    cam.addEventListener("change", async () => {
      const f = cam.files[0]; cam.value = "";
      if (!f) return;
      status.textContent = "Adding page…";
      try { const j = await toJpeg(f); j.url = URL.createObjectURL(new Blob([j.bytes], { type: "image/jpeg" })); pages.push(j); status.textContent = ""; render(); }
      catch (e) { status.textContent = e.message; }
    });
    doneBtn.addEventListener("click", () => {
      const pdf = makePdf(pages);
      if (pdf.size > 20 * 1024 * 1024) { status.textContent = "This scan is over 20 MB. Please upload it in two parts."; return; }
      const name = (opts.name || "Scan").replace(/[^\w\- ]+/g, "").trim().replace(/\s+/g, "-").slice(0, 60) + "-" + new Date().toISOString().slice(0, 10) + ".pdf";
      const file = new File([pdf], name, { type: "application/pdf" });
      try { const dt = new DataTransfer(); dt.items.add(file); input.files = dt.files; }
      catch (e) { status.textContent = "Your browser cannot attach the scan. Please take photos with the file box instead."; return; }
      input.dispatchEvent(new Event("change", { bubbles: true }));
      pages.forEach(p => URL.revokeObjectURL(p.url)); pages.length = 0; render();
      panel.classList.add("hide");
      if (opts.onReady) opts.onReady(file);
    });
    const open = el("button", { class: "btn line small scan-btn", type: "button", onclick: () => { panel.classList.remove("hide"); render(); cam.click(); } }, "📷 Scan with camera");
    return el("div", { class: "scan" }, open, cam, panel);
  }

  window.P.scanButton = scanButton;
  window.P.makePdf = makePdf;
})();
