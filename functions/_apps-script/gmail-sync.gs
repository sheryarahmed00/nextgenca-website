/**
 * NextGen – Enquiries & Calls sync, version 2 (Google Apps Script). Runs inside ONE person's Google account (Sheryar or Fiza)
 * and sends that person's client emails and booked calls to the portal (nextgenca.co.uk/portal-admin, "Enquiries & Calls").
 *
 * Why version 2: version 1 read every conversation of the last 2 days again on each new email. That used up Gmail's daily limit
 * and the sync then slept for 6 hours. Version 2:
 *   - reads only threads that changed since the last successful sync (the checkpoint), oldest first;
 *   - moves the checkpoint only after the portal has saved the emails, so nothing is missed after a stop: it catches up by itself;
 *   - after a Gmail limit tries again after 30 minutes, then 1 hour, then every 2 hours;
 *   - tells the portal how it is doing every minute, so the portal can show it and raise an alert;
 *   - "Sync now" in the portal starts it within about a minute.
 * Same permissions as version 1. After pasting: run "setup" once.
 */
var ENDPOINT = 'https://nextgenca.co.uk/api/enquiries-sync';
var OWN_DOMAIN = 'nextgenca.co.uk';
var FORM_SUBJECT = 'New website enquiry';
var FUTURE_DAYS = 60;
var FIRST_DAYS = 7;          // how far back the very first run of version 2 looks (version 1 already sent the rest)
var OVERLAP = 10 * 60000;    // look 10 minutes behind the checkpoint, for emails that arrive late
var MAX_THREADS = 40;        // per run; the rest follow in the next run
var MAX_MS = 4 * 60000;      // stop well before Google's 6 minutes

function setup() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (/^sync/.test(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(15).create();
  ScriptApp.newTrigger('syncQuick').timeBased().everyMinutes(1).create();
  var n = run_({ manual: true });
  Logger.log('Auto-sync on for ' + Session.getEffectiveUser().getEmail() + '. Threads read: ' + n);
}
function stop() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (/^sync/.test(t.getHandlerFunction())) ScriptApp.deleteTrigger(t);
  });
}
// Read the last 90 days again (only if the portal is ever missing older emails). Safe to run: every email is stored once.
function backfill90() { props_().setProperty('wm', String(Date.now() - 90 * 864e5)); return run_({ manual: true }); }

// Every 15 minutes: safety net, booked calls and the nightly tidy.
function sync() { return run_({ calls: true }); }

// Every minute: send replies written in the portal, report in, and look for new email every 5 minutes (or at once when asked).
function syncQuick() {
  var res = null;
  try { res = sendOutbox_(); } catch (e) { console.log('outbox: ' + e); }
  var p = props_(), last = Number(p.getProperty('quick_at') || 0);
  var asked = !!(res && res.sync_now);
  if (!asked && !(res && res.did) && Date.now() - last < 5 * 60000) return 0;
  p.setProperty('quick_at', String(Date.now()));
  return run_({ manual: asked });
}

function props_() { return PropertiesService.getScriptProperties(); }
function me_() { return (Session.getEffectiveUser().getEmail() || '').toLowerCase(); }
function mailbox_() { var me = me_(); return me.indexOf('fiza') === 0 || me.indexOf('info@') === 0 ? 'Fiza' : 'Sheryar'; }
function isQuota_(e) { return /too many times|Service invoked|quota|rate limit|limit exceeded/i.test(String(e)); }

function post_(payload) {
  payload.mailbox = mailbox_(); payload.v = 2;
  if (!payload.rows) payload.rows = [];
  var res = UrlFetchApp.fetch(ENDPOINT, {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getIdentityToken() },
    payload: JSON.stringify(payload), muteHttpExceptions: true
  });
  if (res.getResponseCode() !== 200) throw new Error('Portal answered ' + res.getResponseCode() + ' ' + String(res.getContentText()).slice(0, 100));
  return JSON.parse(res.getContentText());
}

// ------------------------------------------------------------ one sync run
var used_ = 0; // Gmail reads in this run
function run_(opt) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(500)) return 0; // another run is busy: never two at once
  var p = props_(), t0 = Date.now(), done = 0;
  used_ = 0;
  try {
    var until = Number(p.getProperty('quota_until') || 0);
    if (t0 < until && !opt.manual) return 0;
    var state = { state: 'ok', pending: 0, skipped: 0 };
    try {
      var wm = Number(p.getProperty('wm') || 0) || t0 - FIRST_DAYS * 864e5;
      var r = readSince_(wm, t0);
      done = r.done;
      state.pending = r.pending; state.skipped = r.skipped;
      if (r.pending) state.state = 'catching_up';
      if (r.error) { state.state = 'error'; state.error = r.error; }
      if (opt.calls) { postRows_(calls_(p, t0)); if (!r.pending && !r.error) tidy_(p, t0); }
      p.deleteProperty('quota_n'); p.deleteProperty('quota_until');
    } catch (e) {
      if (isQuota_(e)) {
        var n = Number(p.getProperty('quota_n') || 0) + 1, wait = Math.min(120, 30 * Math.pow(2, n - 1));
        p.setProperty('quota_n', String(n)); p.setProperty('quota_until', String(Date.now() + wait * 60000));
        state = { state: 'paused', error: 'Gmail daily limit reached', retry_at: new Date(Date.now() + wait * 60000).toISOString() };
      } else state = { state: 'error', error: String(e && e.message || e).slice(0, 200) };
      console.log(JSON.stringify(state));
    }
    state.used = countUsed_(p);
    state.checkpoint = p.getProperty('wm') ? new Date(Number(p.getProperty('wm'))).toISOString() : null;
    p.setProperty('state', JSON.stringify(state));
    try { post_({ status: state }); } catch (e) { console.log('status: ' + e); }
    return done;
  } finally { lock.releaseLock(); }
}
function countUsed_(p) {
  var day = Utilities.formatDate(new Date(), 'America/Los_Angeles', 'yyyy-MM-dd'), u = JSON.parse(p.getProperty('used') || '{}'); // Google counts days in Pacific time
  if (u.day !== day) u = { day: day, n: 0 };
  u.n += used_; used_ = 0; p.setProperty('used', JSON.stringify(u));
  return u.n;
}

// Threads that changed after the checkpoint, oldest first. The checkpoint moves only when the portal has saved them.
function readSince_(wm, t0) {
  var p = props_(), cut = wm - OVERLAP, list = changed_(cut), fails = JSON.parse(p.getProperty('fails') || '{}');
  var batch = list.slice(0, MAX_THREADS), rows = {}, ok = 0, skipped = 0, error = '', lastAt = 0;
  for (var i = 0; i < batch.length; i++) {
    if (Date.now() - t0 > MAX_MS) break;
    var id = batch[i].getId();
    try { thread_(batch[i], rows, cut); delete fails[id]; }
    catch (e) {
      if (isQuota_(e)) { if (ok) save_(rows, lastAt, p); throw e; }
      fails[id] = (fails[id] || 0) + 1;
      if (fails[id] < 3) { error = 'One conversation could not be read, trying again: ' + String(e).slice(0, 120); break; }
      skipped++; // three tries: leave this one out so the others are not held up; it is reported to the portal
    }
    ok++; lastAt = batch[i].getLastMessageDate().getTime();
  }
  p.setProperty('fails', JSON.stringify(fails));
  var left = list.length - ok;
  save_(rows, left ? lastAt : Math.max(lastAt, t0 - 60000), p);
  return { done: ok, pending: left, skipped: skipped, error: error };
}
function save_(rows, at, p) {
  postRows_(rows);
  if (at) p.setProperty('wm', String(Math.max(at, Number(p.getProperty('wm') || 0))));
}
function postRows_(rows, complete) {
  var list = Object.keys(rows).map(function (k) { if (!complete) rows[k].partial = true; return rows[k]; });
  for (var i = 0; i < list.length; i += 25) post_({ rows: list.slice(i, i + 25) });
}
function changed_(cut) {
  var q = 'after:' + Math.floor(cut / 1000), out = [], page;
  for (var s = 0; s < 1000; s += 100) {
    page = GmailApp.search(q, s, 100); used_++;
    out = out.concat(page);
    if (page.length < 100) break;
  }
  return out.filter(function (t) { return t.getLastMessageDate().getTime() > cut; })
    .sort(function (a, b) { return a.getLastMessageDate().getTime() - b.getLastMessageDate().getTime(); });
}

// One thread -> what the portal needs for each client in it. Only the emails after the cut are read in full,
// unless this is the first time we answered here: then the whole thread goes, so the portal has the beginning too.
function thread_(thread, rows, cut, onlyAfter) {
  var msgs = thread.getMessages(); used_ += 1;
  if (thread.getFirstMessageSubject().indexOf(FORM_SUBJECT) > -1) form_(msgs[0], rows, cut);
  var people = {}, wrote = false, oldReply = false, info = msgs.map(function (m) {
    if (m.isDraft()) return null;
    var from = extractEmail_(m.getFrom()).toLowerCase(), at = m.getDate().getTime(), ours = from.indexOf('@' + OWN_DOMAIN) > -1;
    if (ours) { wrote = true; if (at <= cut) oldReply = true; }
    else if (from && !SKIP.test(from)) people[from] = m.getFrom().replace(/<[^>]*>/, '').replace(/"/g, '').trim();
    return { m: m, from: from, at: at, ours: ours, to: ours ? (m.getTo() + ',' + m.getCc()).toLowerCase() : '' };
  }).filter(Boolean);
  var emails = Object.keys(people);
  // we wrote and nobody has answered yet: the people we wrote to (the portal keeps them only if it already knows them)
  if (!emails.length && wrote) info.forEach(function (x) {
    (x.to.match(/[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/g) || []).forEach(function (a) { if (a.indexOf('@' + OWN_DOMAIN) < 0 && !SKIP.test(a)) people[a] = ''; });
  });
  Object.keys(people).forEach(function (email) {
    var real = info.filter(function (x) { return x.from === email || (x.ours && x.to.indexOf(email) >= 0); });
    if (!real.length) return;
    var last = real[real.length - 1], fresh = real.filter(function (x) { return x.at > cut || (!oldReply && !onlyAfter); }).slice(-60);
    if (!fresh.length) return;
    var r = row_(rows, email);
    if (!(emails.length && wrote)) { if (r.known_only === undefined) r.known_only = true; } else r.known_only = false;
    if (!r.name && people[email] && people[email].indexOf('@') < 0) r.name = people[email];
    var iso = new Date(last.at).toISOString();
    if (!r.last_at || iso > r.last_at) {
      r.last_at = iso; r.last_from = last.ours ? 'NextGen' : 'Client';
      r.said = clip_(thread.getFirstMessageSubject() + ' — ' + cleanBody_(body_(last.m)), 380);
      r.link = 'https://mail.google.com/mail/u/?authuser=' + encodeURIComponent(me_()) + '#all/' + thread.getId();
    }
    r.messages = (r.messages || []).concat(fresh.map(function (x) {
      return { id: x.m.getId(), at: new Date(x.at).toISOString(), side: x.ours ? 'NextGen' : 'Client',
        sender: x.m.getFrom().replace(/<[^>]*>/, '').replace(/"/g, '').trim(), subject: x.m.getSubject(), body: clip_(messageText_(body_(x.m)), 8000) };
    }));
  });
}
function body_(m) { used_++; return m.getPlainBody(); }

// Once a night: the last 3 days again, complete, so an email deleted or changed in Gmail is also corrected in the portal.
function tidy_(p, t0) {
  var day = Utilities.formatDate(new Date(), 'Europe/London', 'yyyy-MM-dd');
  if (Number(Utilities.formatDate(new Date(), 'Europe/London', 'H')) < 3 || p.getProperty('tidy') === day) return;
  p.setProperty('tidy', day);
  var cut = t0 - 3 * 864e5, list = changed_(cut), rows = {};
  if (list.length > 150) return;
  for (var i = 0; i < list.length; i++) { if (Date.now() - t0 > MAX_MS) return; thread_(list[i], rows, cut, true); }
  Object.keys(rows).forEach(function (k) { rows[k].messages = (rows[k].messages || []).sort(function (a, b) { return a.at < b.at ? -1 : 1; }); });
  postRows_(rows, true);
}

// ------------------------------------------------------------ website form emails
function form_(first, rows, cut) {
  if (first.getDate().getTime() <= cut) return;
  var f = parseForm_(body_(first) || '');
  var email = (f.email || extractEmail_(first.getReplyTo()) || '').toLowerCase();
  if (!email || email.indexOf('@' + OWN_DOMAIN) > -1) return;
  var r = row_(rows, email);
  r.known_only = false;
  r.name = r.name || f.name; r.phone = r.phone || f.phone; r.service = r.service || f.service; r.query = r.query || clip_(f.message, 6000);
  var d = first.getDate().toISOString();
  if (!r.form_at || d < r.form_at) r.form_at = d;
}
function parseForm_(body) {
  // FormSubmit plain text looks like: "*name*" on one line, the value on the next
  // line(s). Works with "Field: value" too. Values run until the next field name.
  var KEYS = {
    name: 'name', 'full name': 'name', 'your name': 'name',
    email: 'email', 'e-mail': 'email', 'email address': 'email',
    phone: 'phone', mobile: 'phone', whatsapp: 'phone', 'phone number': 'phone',
    service: 'service', 'service needed': 'service',
    message: 'message', details: 'message', query: 'message', issue: 'message',
    type: 'type', 'how did you hear about us?': 'heard'
  };
  var out = {}, cur = null;
  var lines = String(body || '').replace(/\r/g, '').split('\n');
  for (var i = 0; i < lines.length; i++) {
    var raw = lines[i].trim();
    if (/^submitted at /i.test(raw) || /^sponsor$/i.test(raw)) break;
    var cleaned = raw.replace(/^\*+|\*+$/g, '').replace(/:$/, '').trim().toLowerCase();
    var inline = raw.replace(/\*/g, '').match(/^([A-Za-z \-?]{2,40}):\s+(.+)$/);
    if (KEYS[cleaned]) { cur = KEYS[cleaned]; out[cur] = out[cur] || ''; continue; }
    if (inline && KEYS[inline[1].trim().toLowerCase()]) {
      cur = KEYS[inline[1].trim().toLowerCase()]; out[cur] = inline[2].trim(); continue;
    }
    if (cur && raw) out[cur] = out[cur] ? out[cur] + '\n' + raw : raw;
  }
  return {
    name: (out.name || '').split('\n')[0],
    email: extractEmail_(out.email),
    phone: (out.phone || '').split('\n')[0],
    service: (out.service || '').split('\n')[0] + (out.type ? ' (' + out.type.split('\n')[0] + ')' : ''),
    message: out.message || ''
  };
}

// ------------------------------------------------------------ call bookings (90 days back once a day, otherwise 2)
function calls_(p, t0) {
  var rows = {}, full = t0 - Number(p.getProperty('calls_full') || 0) > 24 * 3600000;
  CalendarApp.getDefaultCalendar().getEvents(new Date(t0 - (full ? 90 : 2) * 864e5), new Date(t0 + FUTURE_DAYS * 864e5)).forEach(function (ev) {
    ev.getGuestList().forEach(function (g) {
      var email = g.getEmail().toLowerCase();
      if (email.indexOf('@' + OWN_DOMAIN) > -1) return;
      var r = row_(rows, email), start = ev.getStartTime().toISOString();
      if (!r.call_at || start > r.call_at) { r.call_at = start; r.call_booked_at = ev.getDateCreated().toISOString(); }
      if (!r.name && g.getName && g.getName()) r.name = g.getName();
    });
  });
  if (full) p.setProperty('calls_full', String(t0));
  return rows;
}

// Automated senders are never clients.
var SKIP = /(no-?reply|donotreply|notification|mailer|bounce|alerts?@|news(letter)?@|marketing@|support@|billing@|invoice|receipts?@|calendar-notification|@(.*\.)?(google|facebook|linkedin|upwork|fiverr|stripe|paypal|cloudflare|github|resend|apollo|tawk|zapier|typefully|heygen|canva|microsoft|apple|amazon|indeed|trustpilot|yell|bing|meta|instagram|tiktok|xero|intuit|quickbooks|sage|dext|hmrc\.gov|gov\.uk|icaew|accaglobal)\.)/i;

// ------------------------------------------------------------ helpers
// The message as written, without the quoted earlier emails and signatures' reply chains.
function messageText_(body) {
  var t = String(body || '').replace(/\r/g, '');
  var cut = t.search(/\n(On .{0,200}wrote:|From: .+\n|-----Original Message-----|_{10,}|Sent from my )/);
  if (cut > 0) t = t.slice(0, cut);
  t = t.split('\n').filter(function (l) { return !/^>/.test(l); }).join('\n');
  return t.replace(/\n{3,}/g, '\n\n').trim();
}
function row_(rows, email) { if (!rows[email]) rows[email] = { email: email }; return rows[email]; }
function extractEmail_(s) {
  var m = String(s || '').match(/[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/);
  return m ? m[0] : '';
}
function cleanBody_(body) {
  var t = String(body || '').replace(/\r/g, '');
  var cut = t.search(/\n(On .+ wrote:|From: .+|-----Original Message-----|Sent from my)/);
  if (cut > 0) t = t.slice(0, cut);
  return t.replace(/\s+/g, ' ').trim();
}
function clip_(s, n) { s = String(s || '').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

// ------------------------------------------------------------ replies written in the portal
// Sent from this Gmail as a normal reply in the same thread. Each one is handed out by the portal once only.
function sendOutbox_() {
  var first = post_({ want_outbox: true, want_cancels: true, beat: true });
  var out = first.outbox || [], cancelled = [];
  // calls cancelled in the portal: remove them from this calendar and tell the portal how it went
  try { cancelled = cancelCalls_(first.cancel_calls || []); } catch (e) { console.log('cancel calls: ' + e); }
  if (cancelled.length) post_({ cancelled: cancelled });
  var done = [];
  out.forEach(function (o) {
    try {
      var msg = null;
      if (o.reply_to) { try { msg = GmailApp.getMessageById(o.reply_to); } catch (e) {} }
      // reply in the thread only when that email really came from this client; otherwise a fresh email to the client
      if (msg && String(msg.getFrom()).toLowerCase().indexOf(String(o.email).toLowerCase()) >= 0 && !msg.getReplyTo()) msg.reply(o.body);
      else GmailApp.sendEmail(o.email, o.subject || 'NextGen Chartered Accountant', o.body);
      done.push({ id: o.id, ok: true });
    } catch (e) { done.push({ id: o.id, ok: false, error: String(e) }); }
  });
  if (done.length) post_({ sent: done });
  return { did: done.length + cancelled.length, sync_now: !!first.sync_now };
}

// A call cancelled in the portal (Enquiries > Hold to cancel call): the booking is deleted from this Google Calendar
// and Google emails the client that it is cancelled. Only an event at exactly that time with that client as a guest
// is ever deleted; a repeating event is never touched.
function cancelCalls_(list) {
  var done = [];
  list.forEach(function (c) {
    try {
      var at = new Date(c.call_at).getTime();
      var who = String(c.email || '').toLowerCase();
      if (!at || !who) { done.push({ id: c.id, ok: false, error: 'Bad request' }); return; }
      var hit = null;
      CalendarApp.getDefaultCalendar().getEvents(new Date(at - 60000), new Date(at + 60000)).forEach(function (ev) {
        if (Math.abs(ev.getStartTime().getTime() - at) > 60000) return;
        ev.getGuestList().forEach(function (g) { if (g.getEmail().toLowerCase() === who) hit = ev; });
      });
      if (!hit) { done.push({ id: c.id, ok: false, error: 'No event with this client at that time in this calendar' }); return; }
      if (hit.isRecurringEvent()) { done.push({ id: c.id, ok: false, error: 'It is a repeating event' }); return; }
      var id = hit.getId().replace(/@google\.com$/, '');
      var res = UrlFetchApp.fetch('https://www.googleapis.com/calendar/v3/calendars/primary/events/' + encodeURIComponent(id) + '?sendUpdates=all', {
        method: 'delete', headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
      var code = res.getResponseCode();
      if (code === 204 || code === 200 || code === 410) done.push({ id: c.id, ok: true });
      else done.push({ id: c.id, ok: false, error: 'Google Calendar answered ' + code });
    } catch (e) {
      done.push({ id: c.id, ok: false, error: String(e) });
    }
  });
  return done;
}
