// POST /api/enquiries-sync
// Called every 15 minutes by the Google Apps Script running in Sheryar's and Fiza's
// Google accounts. Auth: "Authorization: Bearer <Google ID token>" from
// ScriptApp.getIdentityToken(). The token proves which Google account sent it; only
// sheryar@ and fiza@/info@nextgenca.co.uk are accepted, and each account is pinned to
// the Apps Script project that first synced from it. (A SYNC_KEY secret also works.)
// Body: { mailbox: "Sheryar" | "Fiza", rows: [ { email, name, phone, service, query,
//         form_at, call_at, call_booked_at, last_at, last_from, said, count, link } ] }
import { json, bad, ensureSchema, safeEqual, nowIso, isAdminEmail } from "../_shared/portal.js";
import { maybeRunReminders } from "../_shared/reminders.js";
import { verifyGoogleIdToken } from "../_shared/google-id.js";
import { ensureSync, syncReport, markOk, maybeSyncAlert } from "../_shared/sync.js";

const SENDERS = { "sheryar@nextgenca.co.uk": "Sheryar", "fiza@nextgenca.co.uk": "Fiza", "info@nextgenca.co.uk": "Fiza" };
import { ensureEnquirySchema, enqEmail, enqText, enqBody, enqDate, enqLink, MAILBOXES, maybeNagWaiting } from "../_shared/enquiries.js";

import { autoRefund, maybeSendStatements } from "../_shared/partners.js";
export async function onRequestPost({ request, env, waitUntil }) {
  try {
    const got = (request.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    let b;
    try { b = await request.json(); } catch { return bad("Bad JSON."); }

    await ensureSchema(env);
    await ensureEnquirySchema(env);

    let mailbox = null;
    const key = String(env.SYNC_KEY || "");
    if (key.length >= 32 && safeEqual(got, key)) {
      mailbox = b && b.mailbox;
    } else if (got.split(".").length === 3) {
      const claims = await verifyGoogleIdToken(got);
      const email = claims && String(claims.email).toLowerCase();
      if (!claims || !SENDERS[email] || !isAdminEmail(env, email)) return bad("Not allowed.", 403);
      // pin each account to the first Apps Script project (token audience) that synced from it
      const pin = await env.DB.prepare("SELECT aud FROM sync_senders WHERE email = ?").bind(email).first();
      if (pin && pin.aud !== String(claims.aud)) return bad("Not allowed.", 403);
      if (!pin) await env.DB.prepare("INSERT INTO sync_senders (email, aud, created_at) VALUES (?, ?, ?)").bind(email, String(claims.aud), nowIso()).run();
      mailbox = SENDERS[email];
    } else {
      return bad("Not allowed.", 403);
    }
    const box = MAILBOXES[mailbox];
    if (!box) return bad("Unknown mailbox.");

    await ensureSync(env);
    const sync_now = await syncReport(env, mailbox, b);

    // replies written in the portal: report the ones just sent, then hand over the ones waiting for this mailbox
    if (Array.isArray(b.sent)) {
      for (const x of b.sent.slice(0, 20)) {
        const id = Number(x && x.id); if (!id) continue;
        await env.DB.prepare("UPDATE enquiry_outbox SET status = ?, sent_at = ?, error = ? WHERE id = ? AND mailbox = ? AND status = 'sending'")
          .bind(x.ok ? "sent" : "failed", nowIso(), x.ok ? null : enqText(x.error, 300), id, mailbox).run();
      }
    }
    let outbox;
    if (b.want_outbox) {
      const q = await env.DB.prepare("SELECT id, email, reply_to, subject, body FROM enquiry_outbox WHERE mailbox = ? AND status = 'queued' ORDER BY id LIMIT 5").bind(mailbox).all();
      outbox = [];
      for (const o of q.results) {
        // claim it first: a reply is handed out once only, so it can never be sent twice
        const r = await env.DB.prepare("UPDATE enquiry_outbox SET status = 'sending', sending_at = ? WHERE id = ? AND status = 'queued'").bind(nowIso(), o.id).run();
        if (r.meta.changes) outbox.push(o);
      }
    }
    // calls cancelled in the portal: report the ones just removed from Google Calendar, then hand over the ones waiting.
    // A call belongs to the calendar that reported it (call_with); one never reported by a calendar goes to whoever asks.
    if (Array.isArray(b.cancelled)) {
      for (const x of b.cancelled.slice(0, 20)) {
        const id = Number(x && x.id); if (!id) continue;
        await env.DB.prepare("UPDATE enquiries SET call_cancel_state = ?, call_cancel_error = ?, updated_at = ? WHERE id = ? AND call_cancel_state = 'sending'")
          .bind(x.ok ? "done" : "failed", x.ok ? null : enqText(x.error, 300), nowIso(), id).run();
      }
    }
    let cancel_calls;
    if (b.want_cancels) {
      const q = await env.DB.prepare("SELECT id, email, call_at FROM enquiries WHERE call_result = 'cancelled' AND call_result_for = call_at AND call_cancel_state = 'queued' AND (call_with = ? OR call_with IS NULL) ORDER BY id LIMIT 5").bind(mailbox).all();
      cancel_calls = [];
      for (const o of q.results) {
        const r = await env.DB.prepare("UPDATE enquiries SET call_cancel_state = 'sending' WHERE id = ? AND call_cancel_state = 'queued'").bind(o.id).run();
        if (r.meta.changes) cancel_calls.push(o);
      }
    }
    b.mailbox = mailbox;
    const rows = Array.isArray(b.rows) ? b.rows.slice(0, 500) : [];

    const now = nowIso();
    let saved = 0;
    for (let i = 0; i < rows.length; i += 50) {
      let chunk = rows.slice(i, i + 50).map(r => clean(r)).filter(Boolean);
      // someone we have not answered yet: kept only when the portal already knows them (an enquiry or a client)
      const ask = chunk.filter(r => r.known_only).map(r => r.email);
      if (ask.length) {
        const marks = ask.map(() => "?").join(","), known = new Set((await env.DB.prepare(`SELECT email FROM enquiries WHERE email IN (${marks}) UNION SELECT lower(email) FROM clients WHERE lower(email) IN (${marks})`).bind(...ask, ...ask).all()).results.map(x => x.email));
        chunk = chunk.filter(r => !r.known_only || known.has(r.email));
      }
      if (!chunk.length) continue;
      const emails = chunk.map(r => r.email);
      const existing = await env.DB.prepare(`SELECT * FROM enquiries WHERE email IN (${emails.map(() => "?").join(",")})`)
        .bind(...emails).all();
      const byEmail = Object.fromEntries(existing.results.map(e => [e.email, e]));

      const stmts = chunk.map(r => {
        const e = byEmail[r.email] || {};
        const m = {
          // latest form details win; a mailbox with no form email keeps what is there
          // keep a name the team already has (unless it is a broken "*name*" one)
          name: (e.name && !/^\*/.test(e.name)) ? e.name : (r.name || e.name || null), phone: r.phone || e.phone || null,
          service: r.service || e.service || null, query: r.query || e.query || null,
          form_at: minDate(e.form_at, r.form_at),
          call_at: e.call_at ?? null, call_booked_at: e.call_booked_at ?? null, call_with: e.call_with ?? null,
        };
        if (r.call_at && (!e.call_at || r.call_at > e.call_at)) {
          m.call_at = r.call_at; m.call_booked_at = r.call_booked_at; m.call_with = b.mailbox;
        }
        let status = e.status || "New";
        if (status === "New" && m.call_at) status = "Call booked";

        const mailCols = [`${box}_last_at`, `${box}_last_from`, `${box}_said`, `${box}_count`, `${box}_link`];
        const mailVals = r.last_at && !(r.partial && e[`${box}_last_at`] > r.last_at) // a part never puts an older email over a newer one
          ? [r.last_at, r.last_from, r.said, r.count ?? e[`${box}_count`] ?? null, r.link || e[`${box}_link`] || null]
          : mailCols.map(c => e[c] ?? null);

        return env.DB.prepare(`INSERT INTO enquiries (email, name, phone, service, query, form_at, call_at, call_booked_at, call_with,
            ${mailCols.join(", ")}, status, created_at, synced_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(email) DO UPDATE SET name = excluded.name, phone = excluded.phone, service = excluded.service, query = excluded.query,
            form_at = excluded.form_at, call_at = excluded.call_at, call_booked_at = excluded.call_booked_at, call_with = excluded.call_with,
            ${mailCols.map(c => `${c} = excluded.${c}`).join(", ")}, status = excluded.status, synced_at = excluded.synced_at`)
          .bind(r.email, m.name, m.phone, m.service, m.query, m.form_at, m.call_at, m.call_booked_at, m.call_with,
            ...mailVals, status, e.created_at || now, now, e.updated_at || now);
      });
      await env.DB.batch(stmts);
      saved += chunk.length;

      // full email conversation, each message stored once (by Gmail message id)
      const msgStmts = [];
      for (const r of chunk) {
        for (const m of r.messages) {
          msgStmts.push(env.DB.prepare(`INSERT INTO enquiry_messages (msg_id, email, mailbox, at, side, sender, subject, body, synced_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(msg_id) DO UPDATE SET body = excluded.body, subject = excluded.subject, synced_at = excluded.synced_at`)
            .bind(m.id, r.email, b.mailbox, m.at, m.side, m.sender, m.subject, m.body, now));
        }
      }
      for (let j = 0; j < msgStmts.length; j += 80) await env.DB.batch(msgStmts.slice(j, j + 80));
      // what Gmail no longer has in that period (an unsent draft, a deleted email) is removed here too
      const gone = [];
      for (const r of chunk) {
        if (!r.messages.length || r.partial) continue; // only a complete reading of a period can show what was deleted
        const from = r.messages.reduce((a, m) => (m.at < a ? m.at : a), r.messages[0].at);
        gone.push(env.DB.prepare(`DELETE FROM enquiry_messages WHERE email = ? AND mailbox = ? AND at >= ? AND msg_id NOT IN (${r.messages.map(() => "?").join(",")})`)
          .bind(r.email, b.mailbox, from, ...r.messages.map(m => m.id)));
      }
      for (let j = 0; j < gone.length; j += 40) await env.DB.batch(gone.slice(j, j + 40));
      const parts = chunk.filter(r => r.partial && r.messages.length);
      if (parts.length) await env.DB.batch(parts.map(r => env.DB.prepare(`UPDATE enquiries SET ${box}_count = MAX(COALESCE(${box}_count, 0), (SELECT COUNT(*) FROM enquiry_messages m WHERE m.email = enquiries.email AND m.mailbox = ?)) WHERE email = ?`).bind(mailbox, r.email)));
    }
    // when each mailbox last reported in: the "client is waiting" reminder only trusts fresh mailboxes
    // Only a post that follows a real read of the inbox counts: the every-minute outbox check also posts here, and it
    // still arrives when Gmail refuses the script (daily limit), which made an unsynced inbox look up to date.
    // (version 2 of the script says so itself in its status)
    if (!(b.v >= 2) && (rows.length || b.read_ok === true)) await markOk(env, mailbox);
    await maybeSyncAlert(env);
    await maybeRunReminders(env, request);
    try { const { maybeRunChatEmails } = await import("../_shared/chat.js"); await maybeRunChatEmails(env, request); } catch (e) { console.log("chat emails failed", e && e.message); }
    await autoRefund(env); await maybeSendStatements(env); // partner portal housekeeping
    if (waitUntil) waitUntil(import("../_shared/finance.js").then(f => f.financeHourly(env, request)).catch(() => {})); // reads Stripe and Wise once an hour, after this answer
    if (waitUntil) waitUntil(import("../_shared/crm.js").then(c => c.crmTick(env)).catch(() => {})); // follow-up drafts and staff reminders, after this answer
    await maybeNagWaiting(env, { force: env.DEV_MODE === "1" && b.nag_force === true });
    return json({ ok: true, saved, outbox, cancel_calls, sync_now });
  } catch (e) {
    console.log("enquiries-sync error", e && e.message);
    return bad("Server error.", 500);
  }
}

function clean(r) {
  const email = enqEmail(r && r.email);
  if (!email || email.endsWith("@nextgenca.co.uk")) return null;
  const count = Number.isFinite(+r.count) ? Math.max(0, Math.min(100000, Math.floor(+r.count))) : null;
  const lastFrom = r.last_from === "Client" ? "Client" : (r.last_from ? "NextGen" : null);
  return {
    email,
    name: enqText(r.name, 120), phone: enqText(r.phone, 40), service: enqText(r.service, 150), query: enqBody(r.query, 6000),
    form_at: enqDate(r.form_at), call_at: enqDate(r.call_at), call_booked_at: enqDate(r.call_booked_at),
    last_at: enqDate(r.last_at), last_from: lastFrom, partial: r.partial === true, known_only: r.known_only === true, said: enqText(r.said, 400), count, link: enqLink(r.link),
    messages: (Array.isArray(r.messages) ? r.messages.slice(0, 60) : []).map(m => ({
      id: /^[A-Za-z0-9]{6,40}$/.test(String(m && m.id)) ? String(m.id) : null,
      at: enqDate(m && m.at),
      side: m && m.side === "Client" ? "Client" : "NextGen",
      sender: enqText(m && m.sender, 120),
      subject: enqText(m && m.subject, 200),
      body: enqBody(m && m.body, 8000),
    })).filter(m => m.id && m.at),
  };
}

function minDate(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return a < b ? a : b;
}
