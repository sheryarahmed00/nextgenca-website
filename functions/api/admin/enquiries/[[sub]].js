// Staff API for Enquiries & Calls (admin login required, same as the rest of /api/admin)
//   GET  /api/admin/enquiries?q=&status=     list
//   PUT  /api/admin/enquiries/:id            { status, notes }
import { json, bad, ensureSchema, sameOrigin, getSession, audit, nowIso } from "../../../_shared/portal.js";
import { syncStatus, askSync, maybeSyncAlert } from "../../../_shared/sync.js";
import { ensureEnquirySchema, enqText, enqBody, enqDate, ENQ_STATUSES, MAILBOXES, linkPortalToEnquiries, waitingSince, latestClientAt } from "../../../_shared/enquiries.js";

export async function onRequest({ request, env, params }) {
  try {
    await ensureSchema(env);
    await ensureEnquirySchema(env);
    if (!sameOrigin(request)) return bad("Request blocked.", 403);
    const s = await getSession(env, request);
    if (!s) return bad("Please log in.", 401);
    if (s.role !== "admin") return bad("Not allowed.", 403);

    const sub = params.sub || [];
    const m = request.method;

    if (!sub.length && m === "GET") {
      try { await linkPortalToEnquiries(env); } catch (e) { console.log("enquiry link failed", e && e.message); }
      const url = new URL(request.url);
      const q = "%" + String(url.searchParams.get("q") || "").trim().toLowerCase().slice(0, 80) + "%";
      const st = url.searchParams.get("status") || "";
      const where = ["(lower(email) LIKE ? OR lower(COALESCE(name,'')) LIKE ? OR lower(COALESCE(service,'')) LIKE ?)"];
      const args = [q, q, q];
      if (ENQ_STATUSES.includes(st)) { where.push("status = ?"); args.push(st); }
      const r = await env.DB.prepare(`SELECT * FROM enquiries WHERE ${where.join(" AND ")}
        ORDER BY MAX(COALESCE(form_at,''), COALESCE(call_booked_at,''), COALESCE(sheryar_last_at,''), COALESCE(fiza_last_at,'')) DESC LIMIT 300`)
        .bind(...args).all();
      const last = await env.DB.prepare("SELECT MAX(synced_at) AS t FROM enquiries").first();
      return json({ items: r.results, statuses: ENQ_STATUSES, lastSync: last && last.t, sync: await syncStatus(env) });
    }

    // Gmail sync: how each mailbox is doing, and "Sync now" (the script picks it up within about a minute)
    if (sub.length === 1 && sub[0] === "sync" && m === "GET") { await maybeSyncAlert(env); return json({ sync: await syncStatus(env) }); }
    if (sub.length === 1 && sub[0] === "sync" && m === "POST") {
      for (const name of Object.keys(MAILBOXES)) await askSync(env, name, s.email);
      await audit(env, request, s.email, "mail_sync_asked");
      return json({ sync: await syncStatus(env) });
    }

    if (sub.length === 2 && /^\d+$/.test(sub[0]) && sub[1] === "messages" && m === "GET") {
      const e = await env.DB.prepare("SELECT email FROM enquiries WHERE id = ?").bind(Number(sub[0])).first();
      if (!e) return bad("Not found.", 404);
      const r = await env.DB.prepare("SELECT msg_id, mailbox, at, side, sender, subject, body FROM enquiry_messages WHERE email = ? ORDER BY at ASC LIMIT 600").bind(e.email).all();
      // replies written here that are not in Gmail yet (queued, being sent, or failed)
      const o = await env.DB.prepare("SELECT id, mailbox, body, created_by, created_at, status, error FROM enquiry_outbox WHERE email = ? AND (status != 'sent' OR sent_at > ?) ORDER BY id").bind(e.email, new Date(Date.now() - 10 * 60000).toISOString()).all();
      return json({ items: r.results, outbox: o.results, me: s.email });
    }

    // AI draft for staff (never sent, never saved): a reply to edit and send yourself, plus suggested prices from the rate card
    if (sub.length === 2 && /^\d+$/.test(sub[0]) && sub[1] === "suggest" && m === "POST") {
      const { aiReady, suggestReply } = await import("../../../_shared/ai.js");
      if (!aiReady(env)) return bad("AI is not switched on yet. In Cloudflare: Pages → nextgenca-website → Settings → Bindings → Add → Workers AI, name it AI, then redeploy.", 503);
      let b = {}; try { b = await request.json(); } catch {}
      const e = await env.DB.prepare("SELECT * FROM enquiries WHERE id = ?").bind(Number(sub[0])).first();
      if (!e) return bad("Not found.", 404);
      const mm = (await env.DB.prepare("SELECT side, body, at FROM enquiry_messages WHERE email = ? ORDER BY at DESC LIMIT 8").bind(e.email).all()).results.reverse();
      const conversation = [];
      if (e.query) conversation.push({ who: "Client", text: "(website form" + (e.service ? ", service: " + e.service : "") + ") " + e.query });
      for (const v of mm) conversation.push({ who: v.side === "Client" ? "Client" : "NextGen", text: v.body });
      if (!conversation.some(v => v.who === "Client")) return bad("There is no message from this client to answer yet.");
      try {
        const r = await suggestReply(env, { name: e.name, signature: b.mailbox === "Fiza" ? "Fiza Gillani ACCA\nPractice Manager\nNextGen Chartered Accountant" : "Sheryar Ahmed ACA FCCA\nNextGen Chartered Accountant",
          context: `New enquiry, not a client yet. Service asked about: ${e.service || "not said"}. Stage: ${e.status}.${e.call_at ? " A call is booked for " + new Date(e.call_at).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }) + "." : " No call booked yet; they can book a free call at https://nextgenca.co.uk/book."}`, conversation });
        return json(r);
      } catch (err) { console.log("ai draft", err && err.message); return bad("The AI could not write a draft just now (the free daily allowance may be used up). Please write the reply yourself.", 503); }
    }

    // write a reply here; the Gmail program of the chosen mailbox sends it within about a minute, in the same email thread
    if (sub.length === 2 && /^\d+$/.test(sub[0]) && sub[1] === "reply" && m === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const e = await env.DB.prepare("SELECT * FROM enquiries WHERE id = ?").bind(Number(sub[0])).first();
      if (!e) return bad("Not found.", 404);
      const mailbox = MAILBOXES[b.mailbox] ? b.mailbox : null;
      if (!mailbox) return bad("Choose who the reply is from.");
      const text = enqBody(b.body, 20000);
      if (!text || text.length < 2) return bad("Write your reply first.");
      const dup = await env.DB.prepare("SELECT id FROM enquiry_outbox WHERE email = ? AND body = ? AND created_at > ?").bind(e.email, text, new Date(Date.now() - 120000).toISOString()).first();
      if (dup) return bad("This reply was already sent a moment ago.");
      // reply to the client's latest email in that mailbox, so it lands in the same thread
      const last = await env.DB.prepare("SELECT msg_id, subject FROM enquiry_messages WHERE email = ? AND mailbox = ? AND side = 'Client' ORDER BY at DESC LIMIT 1").bind(e.email, mailbox).first();
      const any = last || await env.DB.prepare("SELECT msg_id, subject FROM enquiry_messages WHERE email = ? AND mailbox = ? ORDER BY at DESC LIMIT 1").bind(e.email, mailbox).first();
      const subject = (any && any.subject) || ("Your enquiry" + (e.service ? ": " + e.service : "") + " - NextGen Chartered Accountant");
      await env.DB.prepare("INSERT INTO enquiry_outbox (email, mailbox, reply_to, subject, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(e.email, mailbox, last ? last.msg_id : null, subject, text, s.email, nowIso()).run();
      await audit(env, request, s.email, "enquiry_reply_queued", `${e.email} from ${mailbox} (${text.length} chars)`);
      return json({ ok: true });
    }

    // paste or upload a WhatsApp "Export chat" text file: the messages are stored with this client (again later = only new ones added)
    if (sub.length === 2 && /^\d+$/.test(sub[0]) && sub[1] === "whatsapp" && m === "POST") {
      let b = {}; try { b = await request.json(); } catch {}
      const e = await env.DB.prepare("SELECT * FROM enquiries WHERE id = ?").bind(Number(sub[0])).first();
      if (!e) return bad("Not found.", 404);
      const raw = String(b.text || "");
      if (raw.length < 10) return bad("The file is empty.");
      if (raw.length > 3000000) return bad("The chat is too large. Export without media, or a shorter chat.");
      const msgs = parseWhatsApp(raw);
      if (!msgs.length) return bad("No WhatsApp messages were found in this file. Use WhatsApp > chat > Export chat > Without media.");
      const now = nowIso(); let added = 0;
      const keep = msgs.slice(-3000);
      for (let i = 0; i < keep.length; i += 60) {
        const stmts = [];
        for (const x of keep.slice(i, i + 60)) {
          const id = "wa" + (await sha(e.email + "|" + x.at + "|" + x.sender + "|" + x.body)).slice(0, 30);
          stmts.push(env.DB.prepare("INSERT OR IGNORE INTO enquiry_messages (msg_id, email, mailbox, at, side, sender, subject, body, synced_at) VALUES (?, ?, 'WhatsApp', ?, ?, ?, NULL, ?, ?)")
            .bind(id, e.email, x.at, x.us ? "NextGen" : "Client", enqText(x.sender, 120), enqBody(x.body, 8000) || "", now));
        }
        const res = await env.DB.batch(stmts);
        added += res.reduce((n, r) => n + (r.meta.changes || 0), 0);
      }
      await audit(env, request, s.email, "whatsapp_imported", `${e.email}: ${added} new of ${keep.length}`);
      return json({ ok: true, added, total: keep.length });
    }

    if (sub.length === 1 && /^\d+$/.test(sub[0]) && m === "PUT") {
      let b = {};
      try { b = await request.json(); } catch {}
      const id = Number(sub[0]);
      const e = await env.DB.prepare("SELECT * FROM enquiries WHERE id = ?").bind(id).first();
      if (!e) return bad("Not found.", 404);
      // "No reply needed": the client's last email needs no answer, so stop the reminders for that email
      if (b.no_reply_needed !== undefined) {
        const at = await latestClientAt(env, e);
        await env.DB.prepare("UPDATE enquiries SET nag_off = ? WHERE id = ?").bind(b.no_reply_needed && at ? at : null, id).run();
        await audit(env, request, s.email, "enquiry_no_reply_needed", `${e.email}: ${b.no_reply_needed ? "on" : "off"}`);
        return json({ ok: true, nag_off: b.no_reply_needed && at ? at : null });
      }
      // did the booked call happen? "done" or "missed" (kept for that call time only: a new booking starts fresh)
      if (b.call_result !== undefined) {
        if (!e.call_at) return bad("No call is booked for this client.");
        const r = ["done", "missed", "cancelled"].includes(b.call_result) ? b.call_result : null;
        // cancelling a call that has not happened yet also cancels it in Google Calendar: the Gmail/Calendar program of
        // that mailbox picks the request up within about a minute, deletes the event and Google emails the client
        const upcoming = Date.parse(e.call_at) > Date.now();
        let cs = null;
        if (r === "cancelled" && upcoming) cs = "queued";
        else if (!r && e.call_cancel_state === "done") return bad("This call was already cancelled in Google Calendar and the client has been told. Ask the client to book again.");
        await env.DB.prepare("UPDATE enquiries SET call_result = ?, call_result_for = ?, call_cancel_state = ?, call_cancel_error = NULL, updated_at = ? WHERE id = ?").bind(r, r ? e.call_at : null, cs, nowIso(), id).run();
        await audit(env, request, s.email, "enquiry_call_" + (r || "cleared"), `${e.email}: call ${e.call_at}`);
        return json({ ok: true, call_result: r, call_result_for: r ? e.call_at : null, call_cancel_state: cs });
      }
      const status = ENQ_STATUSES.includes(b.status) ? b.status : null;
      if (!status) return bad("Please choose a status.");
      const notes = enqText(b.notes, 3000);
      await env.DB.prepare("UPDATE enquiries SET status = ?, notes = ?, updated_at = ? WHERE id = ?").bind(status, notes, nowIso(), id).run();
      await audit(env, request, s.email, "enquiry_updated", `${e.email}: ${status}`);
      return json({ ok: true });
    }

    return bad("Not found.", 404);
  } catch (e) {
    return bad("Server error.", 500);
  }
}

async function sha(t) {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(t));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, "0")).join("");
}

// WhatsApp "Export chat" text. iPhone: "[28/11/2026, 18:21:05] Name: text"   Android: "28/11/2026, 18:21 - Name: text"
// Lines without a date belong to the message above. Dates are day/month/year (UK phones).
export function parseWhatsApp(raw) {
  const out = []; let cur = null;
  const head = /^\u200e?\[?(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*([AaPp])?\.?[Mm]?\.?\]?\s*(?:-\s*)?([^:]{1,80}?):\s?(.*)$/;
  for (const line of raw.replace(/\r/g, "").split("\n")) {
    const m = line.match(head);
    if (m) {
      let [, d, mo, y, h, mi, sec, ap, sender, text] = m;
      y = Number(y) < 100 ? 2000 + Number(y) : Number(y); h = Number(h);
      if (ap) { const pm = ap.toLowerCase() === "p"; if (pm && h < 12) h += 12; if (!pm && h === 12) h = 0; }
      const at = new Date(Date.UTC(y, Number(mo) - 1, Number(d), h, Number(mi), Number(sec || 0)));
      if (isNaN(at)) { if (cur) cur.body += "\n" + line; continue; }
      sender = sender.replace(/[\u200e\u202a-\u202c~]/g, "").trim();
      cur = { at: at.toISOString(), sender, body: text.replace(/\u200e/g, ""), us: /nextgen|sheryar|fiza/i.test(sender) };
      out.push(cur);
    } else if (cur && line.trim()) cur.body += "\n" + line;
  }
  return out.filter(x => x.body && !/^(Messages and calls are end-to-end encrypted|<Media omitted>$)/i.test(x.body.trim()));
}
