// Staff API for the CRM (admin login is checked by the caller). Reads, notes, stages, follow-ups, consultations, reports.
import { json, bad, audit, nowIso, cleanText, cleanEmail, parsePence, SERVICES } from "./portal.js";
import { MAILBOXES, enqBody, isAutomatic } from "./enquiries.js";
import { crm, ensureCrm, addLeads, leadFrom, event, standing, alerts, rules, phoneKey, coKey, isTest, SOURCES, STAGES, CLOSED, PEOPLE, LOST_WHY, KINDS, RULES, WON, HOLD, LOST, SPAM, PAY, ONBOARD, ACCEPTED, QUOTED, NEW, BOOKED } from "./crm.js";
import { ukDate, ukDayStart, nextOpen, isWorkDay } from "./crm-time.js";
import { waApi } from "./crm-wa.js";
import { draft, aiDraft } from "./crm-draft.js";

const T = v => Date.parse(v || "") || 0, n1 = v => Number(v) || 0, who = e => (/^fiza|^info@/i.test(e) ? "Fiza" : /^sheryar/i.test(e) ? "Sheryar" : e), when = v => new Date(v).toLocaleString("en-GB", { timeZone: "Europe/London", weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const inDay = (at, day) => !!at && ukDate(at) === day, real = l => !l.test && l.stage !== SPAM, dupOf = l => l.dup.some(x => x.id < l.id);
const slim = l => ({ id: l.id, number: l.number, name: l.name, company: l.company, email: l.email, phone: l.phone, source: l.source, service: l.service, assigned: l.assigned, value: l.value || 0, stage: l.stage, by: l.stage_by, why: l.why, created_at: l.created_at, last: l.last, wait: l.wait, never: l.talk.never, silence: l.talk.silence, hint: l.talk.hint, again: l.again, unread: l.unread, test: !!l.test, historic: !!l.historic, opt_out: !!l.opt_out, lost_why: l.lost_why,
  next: l.open[0] ? { id: l.open[0].id, kind: l.open[0].kind, label: KINDS[l.open[0].kind], due_at: l.open[0].due_at, note: l.open[0].note } : null, call: (l.appts.find(a => a.status === "booked") || {}).at || null, client_id: l.client && l.client.id, client_no: l.client && l.client.client_no, dup: l.dup.length, related: l.related.length,
  quote: l.q ? { id: l.q.id, number: l.q.number, fee: l.q.fee_pence, status: l.q.status, at: l.q.created_at, chased: l.q.reminded_at } : null, inv: l.inv ? { number: l.inv.number, status: l.inv.status, pence: l.inv.amount_pence } : null });

// The figures and the records behind each: the page shows exactly these ids when a figure is pressed.
function board(d) {
  const today = ukDate(Date.now()), now = d.now, L = d.leads.filter(l => !l.test), V = {}, put = (k, rows, p) => { V[k] = { ids: rows.map(l => l.id), n: rows.length, p: p === undefined ? rows.reduce((t, l) => t + (l.value || 0), 0) : p }; };
  const live = L.filter(l => !CLOSED.includes(l.stage) && l.stage !== HOLD), qs = L.filter(l => l.quotes.some(q => inDay(q.created_at, today) && !["withdrawn", "replaced"].includes(q.status))), won = L.filter(l => l.paid.some(i => inDay(i.paid_at, today)) && l.paid.every(i => i.paid_at >= new Date(ukDayStart(today)).toISOString())), paidNow = L.filter(l => l.paid.some(i => inDay(i.paid_at, today)));
  put("today_new", L.filter(l => l.stage !== SPAM && inDay(l.created_at, today)));
  put("unanswered", live.filter(l => l.wait && l.talk.never));
  put("due", live.filter(l => l.open.some(f => f.due_at <= now || ukDate(f.due_at) === today)));
  put("calls", L.filter(l => l.appts.some(a => ["booked", "done", "missed"].includes(a.status) && inDay(a.at, today))));
  put("quoted", qs, qs.reduce((t, l) => t + l.quotes.filter(q => inDay(q.created_at, today)).reduce((s, q) => s + q.fee_pence, 0), 0));
  put("converted", won); put("revenue", paidNow, paidNow.reduce((t, l) => t + l.paid.filter(i => inDay(i.paid_at, today)).reduce((s, i) => s + i.amount_pence, 0), 0));
  put("active", live); put("open_quotes", live.filter(l => l.q && ["sent", "viewed"].includes(l.q.status))); put("waiting", live.filter(l => l.wait)); put("onboarding", live.filter(l => [ACCEPTED, ONBOARD].includes(l.stage))); put("payment", live.filter(l => l.stage === PAY));
  put("overdue", live.filter(l => l.open.some(f => f.due_at < now && ukDate(f.due_at) < today))); put("lost", L.filter(l => l.stage === LOST)); put("dups", L.filter(l => l.dup.length)); put("silent_quotes", live.filter(l => l.q && ["sent", "viewed"].includes(l.q.status) && !l.wait && T(now) - T(l.q.created_at) > 864e5 && !(l.talk.lastThem > l.q.created_at)));
  put("later", live.filter(l => l.talk.hint)); put("again", L.filter(l => l.again)); put("test", d.leads.filter(l => l.test));
  return V;
}
// Everyone we write with, enquiry or client: whose turn it is and for how long.
function replies(d) {
  const by = new Map(); for (const l of d.leads) if (l.mine) for (const e of l.emails) by.set(e, l);
  const paid = new Set(d.invs.filter(i => i.status === "paid").map(i => i.client_id)), out = [], old = Date.now() - 45 * 864e5;
  const seen = new Set();
  for (const [email, list] of d.V.by) {
    const e = d.V.E.get(email), c = d.V.C.get(email), l = by.get(email); if (d.skip.has(email) || (e && ["Not a lead", "Lost"].includes(e.status)) || (l && ([LOST, SPAM].includes(l.stage) || l.test)) || isTest(email, (l && l.name) || (e && e.name))) continue;
    const job = !!c && paid.has(c.id), s = l && !job ? l.talk : standing(list, (e && e.nag_off) || ""), at = s.wait ? s.wait.at : s.silence; if (!at) continue; if (T(at) < old && !(s.wait && !job && l)) continue;
    const quiet = !s.wait && Date.now() - T(s.silence) > 7 * 864e5, groups = [s.wait ? "ours" : "theirs"]; if (s.wait && s.wait.n > 1) groups.push("again"); if (s.never) groups.push("never"); if (quiet && !job) groups.push("quiet"); if (job) groups.push("jobs");
    seen.add(email); out.push({ email, name: (l && l.name) || (c && c.name) || (e && e.name) || email, lead_id: l ? l.id : null, enq_id: e ? e.id : null, client_id: c ? c.id : null, client_no: c ? c.client_no : null, job, at, n: s.wait ? s.wait.n : 0, never: s.never, groups, how: s.how, said: s.said, service: (l && l.service) || (e && e.service) || "" });
  }
  // written down by hand (WhatsApp, a phone call, another site): no mailbox knows about these
  for (const l of d.leads) { const s = l.talk, at = s.wait ? s.wait.at : s.silence; if (!at || out.some(o => o.lead_id === l.id) || l.emails.some(e => seen.has(e)) || l.test || CLOSED.includes(l.stage)) continue; const groups = [s.wait ? "ours" : "theirs"]; if (s.wait && s.wait.n > 1) groups.push("again"); if (s.never) groups.push("never"); if (!s.wait && Date.now() - T(at) > 7 * 864e5) groups.push("quiet"); out.push({ email: l.email, name: l.name || l.company || l.phone, lead_id: l.id, enq_id: null, client_id: null, client_no: null, job: false, at, n: s.wait ? s.wait.n : 0, never: s.never, groups, how: s.how, said: s.said, service: l.service || "" }); }
  return out.sort((a, b) => (a.groups[0] === b.groups[0] ? (a.at < b.at ? 1 : -1) : a.groups[0] === "ours" ? -1 : 1));
}
const appt = (a, l) => ({ id: a.id, lead_id: l.id, name: l.name || l.email, client_id: l.client && l.client.id, service: l.service, tz: l.tz, at: a.at, minutes: a.minutes, staff: a.staff, link: a.link, notes: a.notes, status: a.status, outcome: a.outcome, moved_to: a.moved_to, calendar: !!a.cal, late: a.status === "booked" && T(a.at) + a.minutes * 60000 < Date.now() });
function clashes(rows) { const b = rows.filter(a => a.status === "booked").sort((x, y) => (x.at < y.at ? -1 : 1)); for (const a of b) for (const c of b) if (a !== c && a.staff === c.staff && T(a.at) < T(c.at) + c.minutes * 60000 && T(c.at) < T(a.at) + a.minutes * 60000) a.clash = c.name; return rows; }

// Where leads come from. A lead counts in the period it arrived; money is what those leads have paid so far.
async function report(env, d, from, to) {
  const a = from ? new Date(ukDayStart(from)).toISOString() : "", b = to ? new Date(ukDayStart(to) + 26 * 36e5).toISOString() : "9999", within = at => at >= a && (!to || (at < b && ukDate(at) <= to));
  // money spent on advertising is read from Finance > Expenses, so it is typed in once
  let spend = []; try { spend = (await env.DB.prepare("SELECT day, supplier, what, pence FROM expenses e WHERE category = 'Advertising and marketing' AND NOT EXISTS (SELECT 1 FROM exp_events v WHERE v.kind = 'cancel' AND v.expense_id = e.id)").all()).results; } catch (e) { /* no expenses yet */ }
  const S = [["Google Business Profile", /google/i], ["Facebook", /facebook|meta|instagram/i], ["LinkedIn", /linkedin/i], ["Bark", /\bbark/i], ["Fiverr", /fiverr/i], ["Upwork", /upwork/i], ["WhatsApp", /whatsapp/i]], cost = {}; let other = 0;
  for (const x of spend) { if ((from && x.day < from) || (to && x.day > to)) continue; const p = n1(x.pence), s = S.find(([, re]) => re.test((x.supplier || "") + " " + (x.what || ""))); if (s) cost[s[0]] = (cost[s[0]] || 0) + p; else other += p; }
  const rows = SOURCES.map(src => {
    const all = d.leads.filter(l => l.source === src && within(l.created_at)), good = all.filter(l => real(l) && !dupOf(l)), ids = f => good.filter(f).map(l => l.id), q = ids(l => l.quotes.some(x => !["withdrawn", "replaced"].includes(x.status))), ac = ids(l => l.quotes.some(x => ["accepted", "invoiced"].includes(x.status))), pay = ids(l => l.paid.length), money = good.reduce((t, l) => t + l.paid.reduce((s, i) => s + i.amount_pence, 0), 0), sp = cost[src] || 0;
    return { source: src, total: all.map(l => l.id), genuine: good.map(l => l.id), quoted: q, accepted: ac, paying: pay, rate: good.length ? Math.round((pay.length / good.length) * 1000) / 10 : null, revenue: money, spend: sp || null, per_lead: sp && good.length ? Math.round(sp / good.length) : null, per_client: sp && pay.length ? Math.round(sp / pay.length) : null, roas: sp ? Math.round((money / sp) * 100) / 100 : null };
  });
  return { rows: rows.filter(r => r.total.length || r.spend), other_spend: other, left_out: { test: d.leads.filter(l => l.test && within(l.created_at)).length, spam: d.leads.filter(l => !l.test && l.stage === SPAM && within(l.created_at)).length, dup: d.leads.filter(l => real(l) && dupOf(l) && within(l.created_at)).length } };
}
function summary(d, V) {
  const y = ukDate(ukDayStart(ukDate(Date.now())) - 12 * 36e5), L = d.leads.filter(l => !l.test), pick = f => L.filter(f), s = l => ({ id: l.id, name: l.name || l.email, sub: [l.stage, l.service].filter(Boolean).join(" · "), value: l.value || 0 }), R = replies(d).filter(r => r.groups.includes("ours"));
  const urgent = pick(l => !CLOSED.includes(l.stage) && ((l.wait && Date.now() - T(l.wait.at) > 864e5) || (l.wait && l.wait.n > 1) || (l.value >= 50000 && l.open.some(f => f.due_at <= d.now)))), ids = k => V[k].ids.map(i => L.find(l => l.id === i)).filter(Boolean).map(s);
  return { day: y, enquiries: pick(l => l.stage !== SPAM && inDay(l.created_at, y)).map(s), clients: pick(l => l.paid.length && inDay(l.paid[0].paid_at, y)).map(s), value: { n: V.active.n, p: V.active.p }, unanswered: R.map(r => ({ id: r.lead_id, client_id: r.client_id, name: r.name, sub: (r.job ? "Existing client" : "Enquiry") + " · waiting since " + when(r.at) })), overdue: ids("overdue"), calls: ids("calls"), quotes: ids("open_quotes"), urgent: urgent.map(s), lost: pick(l => l.stage === LOST && Date.now() - T(l.stage_at) < 30 * 864e5).map(l => ({ ...s(l), sub: l.lost_why || "No reason written" })) };
}

// ---------- old records: looked at first, added only by a person ----------
function history(d) {
  const have = new Set(d.all.map(l => l.email).filter(Boolean)), qs = new Map(); for (const q of d.quotes) (qs.get(q.email) || qs.set(q.email, []).get(q.email)).push(q);
  const out = [];
  for (const e of d.enq) {
    if (have.has(e.email) || d.skip.has(e.email)) continue;
    const c = d.V.C.get(e.email), q = (qs.get(e.email) || []).filter(x => !["withdrawn", "replaced"].includes(x.status)), s = standing(d.V.by.get(e.email) || [], e.nag_off || ""), inv = c ? d.invs.filter(i => i.client_id === c.id) : [], b = leadFrom(e, d), lq = q[q.length - 1];
    let g, stage, why;
    if (isAutomatic("", "", e.email)) [g, stage, why] = ["other", SPAM, "Automatic sender"]; else if (isTest(e.email, e.name)) [g, stage, why] = ["other", SPAM, "Test record"]; else if (e.status === "Not a lead") [g, stage, why] = ["other", SPAM, "Marked as not a lead"];
    else if (inv.some(i => i.status === "paid")) [g, stage, why] = ["won", WON, "Paid " + inv.filter(i => i.status === "paid").length + " invoice(s)"]; else if (inv.some(i => i.status === "unpaid")) [g, stage, why] = ["won", PAY, "Invoice not paid yet"];
    else if (lq && ["accepted", "invoiced"].includes(lq.status)) [g, stage, why] = ["won", ONBOARD, "Quote accepted"];
    else if (e.status === "Lost") [g, stage, why] = ["lost", LOST, "Marked as lost"];
    else if (s.wait) [g, stage, why] = ["ours", s.never ? NEW : "Awaiting Our Reply", s.never ? "Nobody has answered" : "Waiting for our reply"];
    else if (lq && ["sent", "viewed"].includes(lq.status)) [g, stage, why] = ["quote", QUOTED, "Quote " + lq.number + " has no answer"];
    else if (lq || e.call_at || s.theirs) [g, stage, why] = ["interest", lq ? "Follow-up Required" : s.silence ? "Awaiting Client Reply" : "Contacted", lq ? "Quote " + lq.number + " ran out" : e.call_at ? "Had a call, did not become a client" : "Was interested, no result"];
    else [g, stage, why] = ["other", s.silence ? "Awaiting Client Reply" : "Contacted", "We wrote; they never did"];
    out.push({ id: e.id, name: e.name || e.email, email: e.email, group: g, stage, why, source: b.source, service: b.service || (lq && lq.service) || "", at: s.wait ? s.wait.at : s.last || b.created_at, quotes: q.length, value: inv.filter(i => i.status === "paid").reduce((t, i) => t + i.amount_pence, 0) || (lq ? lq.fee_pence : 0) });
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : -1));
}

export async function crmApi(env, request, s, sub, owner) {
  await ensureCrm(env); const m = request.method, url = new URL(request.url), body = async () => { try { return await request.json(); } catch (e) { return {}; } }, me = s.email, now = nowIso(); let x;
  const load = () => crm(env, { write: true }), look = (l, d) => d.leads.find(z => z.id === n1(l)), one = id => env.DB.prepare("SELECT * FROM crm_leads WHERE id = ?").bind(n1(id)).first();
  if (sub === "" && m === "GET") {
    const d = await load(); await alerts(env, d); const views = board(d), stages = STAGES.map(st => { const r = d.leads.filter(l => l.stage === st && !l.test); return { stage: st, n: r.length, p: r.reduce((t, l) => t + (l.value || 0), 0) }; }), H = history(d);
    return json({ owner, me: who(me), now: d.now, leads: d.leads.map(slim).sort((a, b) => (a.last < b.last ? 1 : -1)), views, stages, replies: replies(d), appts: clashes(d.leads.flatMap(l => l.appts.map(a => appt(a, l)))).sort((a, b) => (a.at < b.at ? 1 : -1)), old: H.length, rules: d.rules, services: SERVICES, sources: SOURCES, people: PEOPLE, lostWhy: LOST_WHY, kinds: KINDS, autoQuote: d.autoQuote });
  }
  if (sub === "report" && m === "GET") { const ok = v => (/^\d{4}-\d\d-\d\d$/.test(v || "") ? v : ""); return json(await report(env, await load(), ok(url.searchParams.get("from")), ok(url.searchParams.get("to")))); }
  if (sub === "summary" && m === "GET") { if (!owner) return bad("Only the owner can see this.", 403); const d = await load(); return json(summary(d, board(d))); }
  if (sub === "history" && m === "GET") return json({ items: history(await load()) });
  if ((x = sub.match(/^history\/(add|skip)$/)) && m === "POST") {
    const b = await body(), d = await load(), H = new Map(history(d).map(h => [h.id, h])), pick = (Array.isArray(b.items) ? b.items : []).slice(0, 300).map(i => ({ h: H.get(n1(i.id)), stage: i.stage })).filter(i => i.h); if (!pick.length) return bad("Nothing to do: these records were already handled.");
    if (x[1] === "skip") { for (let i = 0; i < pick.length; i += 60) await env.DB.batch(pick.slice(i, i + 60).map(p => env.DB.prepare("INSERT OR IGNORE INTO crm_skip (email, by, at) VALUES (?, ?, ?)").bind(p.h.email, me, now))); await audit(env, request, me, "crm_history_skipped", pick.length + " record(s)"); return json({ ok: true, n: pick.length }); }
    const E = new Map(d.enq.map(e => [e.id, e])); await addLeads(env, pick.map(p => { const st = STAGES.includes(p.stage) ? p.stage : p.h.stage; return leadFrom(E.get(p.h.id), d, { historic: true, by: me, service: p.h.service || null, stage: st, stage_by: st !== p.h.stage || [LOST, SPAM].includes(st) ? me : "auto" }); }));
    await audit(env, request, me, "crm_history_added", pick.length + " record(s)"); await crm(env, { write: true }); return json({ ok: true, n: pick.length });
  }
  if (sub === "rules" && m === "PUT") {
    if (!owner) return bad("Only the owner can change these rules.", 403); const b = await body(), N = (v, a, z, d) => (Number(v) >= a && Number(v) <= z ? Math.round(Number(v)) : d), R = await rules(env);
    const steps = (Array.isArray(b.steps) ? b.steps : R.steps).map(Number).filter(v => v >= 1 && v <= 2160).slice(0, 3); if (steps.length !== 3 || !(steps[0] < steps[1] && steps[1] < steps[2])) return bad("Each follow-up must come later than the one before.");
    const days = [...new Set((Array.isArray(b.days) ? b.days : R.days).map(Number).filter(v => v >= 0 && v <= 6))]; if (!days.length) return bad("Choose at least one working day.");
    const v = { on: b.on !== false, alert: N(b.alert, 5, 1440, R.alert), steps, pay: N(b.pay, 1, 2160, R.pay), from: N(b.from, 0, 22, R.from), to: N(b.to, 1, 24, R.to), days, bank: b.bank !== false, closed: (Array.isArray(b.closed) ? b.closed : R.closed).filter(z => /^\d{4}-\d\d-\d\d$/.test(z)).slice(0, 60), push: b.push !== false }; if (v.to <= v.from) return bad("The closing time must be after the opening time.");
    await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('crm_rules', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(JSON.stringify(v)).run(); await audit(env, request, me, "crm_rules", JSON.stringify(v)); return json({ ok: true, rules: v });
  }
  if (/^whatsapp(\/(add|hide))?$/.test(sub) && m === "POST") return await waApi(env, request, me, sub, await body());
  // ---- one record
  if (sub === "leads" && m === "POST") {
    const b = await body(), email = b.email ? cleanEmail(b.email) : ""; if (b.email && !email) return bad("Please check the email address."); const name = cleanText(b.name, 120), phone = cleanText(b.phone, 40), company = cleanText(b.company, 150); if (!name && !company) return bad("Write a name or a company."); if (!email && !phoneKey(phone) && !b.force) return bad("Add an email or a phone number, so we can find them again.");
    const all = (await env.DB.prepare("SELECT * FROM crm_leads WHERE merged_into IS NULL").all()).results, same = all.filter(l => (email && l.email === email) || (phoneKey(phone) && phoneKey(l.phone) === phoneKey(phone)) || (coKey(company).length > 3 && coKey(l.company) === coKey(company)));
    if (same.length && !b.force) return json({ error: "This may already be here.", same: same.slice(0, 5).map(l => ({ id: l.id, number: l.number, name: l.name, service: l.service, stage: l.stage })) }, 409);
    const at = b.at && T(b.at) && T(b.at) <= Date.now() ? new Date(b.at).toISOString() : now, [id] = await addLeads(env, [{ email: email || null, name, phone, company, source: SOURCES.includes(b.source) ? b.source : "Manual", service: cleanText(b.service, 150), about: enqBody(b.about, 3000), assigned: PEOPLE.includes(b.assigned) ? b.assigned : null, value_pence: parsePence(b.value) || null, tz: cleanText(b.tz, 60), created_at: at, by: me }]);
    // with an email, their mail is picked up by the Gmail sync from now on
    if (email) await env.DB.prepare("INSERT OR IGNORE INTO enquiries (email, name, phone, service, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'New', ?, ?)").bind(email, name || null, phone || null, cleanText(b.service, 150) || null, at, now).run();
    if (b.about) await env.DB.prepare("INSERT INTO crm_comms (lead_id, at, channel, side, text, by, added_at) VALUES (?, ?, ?, 'client', ?, ?, ?)").bind(id, at, ["WhatsApp", "Phone"].includes(b.channel) ? b.channel : "Message", enqBody(b.about, 3000), me, now).run();
    await audit(env, request, me, "crm_added", `lead#${id} ${email || phone || name}`); return json({ ok: true, id });
  }
  if ((x = sub.match(/^leads\/(\d+)$/)) && m === "GET") {
    const d = await load(), l = look(x[1], d); if (!l) return bad("Not found.", 404); const ids = d.all.filter(z => z.id === l.id || z.merged_into === l.id).map(z => z.id), mk = ids.map(() => "?").join(","), em = l.emails, ek = em.map(() => "?").join(",") || "''";
    await env.DB.prepare("UPDATE crm_leads SET seen_at = ? WHERE id = ?").bind(now, l.id).run();
    const [ev, cm, fu, mail, box, chat, docs] = (await env.DB.batch([env.DB.prepare(`SELECT * FROM crm_events WHERE lead_id IN (${mk}) ORDER BY id DESC LIMIT 200`).bind(...ids), env.DB.prepare(`SELECT * FROM crm_comms WHERE lead_id IN (${mk}) ORDER BY at`).bind(...ids), env.DB.prepare(`SELECT * FROM crm_followups WHERE lead_id IN (${mk}) ORDER BY id DESC LIMIT 60`).bind(...ids),
      env.DB.prepare(`SELECT at, side, mailbox, sender, subject, substr(body, 1, 4000) AS body FROM enquiry_messages WHERE email IN (${ek}) ORDER BY at DESC LIMIT 150`).bind(...em), env.DB.prepare(`SELECT created_at AS at, mailbox, body, status, error FROM enquiry_outbox WHERE email IN (${ek}) AND status != 'sent' ORDER BY id DESC LIMIT 10`).bind(...em),
      env.DB.prepare("SELECT at, side, author, body FROM client_messages WHERE client_id = ? ORDER BY at DESC LIMIT 60").bind(l.client ? l.client.id : 0), env.DB.prepare("SELECT title FROM documents WHERE client_id = ? AND uploaded_by = 'client' LIMIT 60").bind(l.client ? l.client.id : 0)])).map(r => r.results);
    const talk = [...mail.map(z => ({ at: z.at, us: z.side !== "Client", how: z.mailbox === "WhatsApp" ? "WhatsApp" : z.mailbox + "'s Gmail", who: z.sender, subject: z.subject, text: z.body })), ...box.map(z => ({ at: z.at, us: true, how: z.mailbox + "'s Gmail", text: z.body, state: z.status, error: z.error })), ...chat.map(z => ({ at: z.at, us: z.side !== "client", how: "Portal chat", who: z.author, text: z.body })), ...cm.map(z => ({ at: z.at, us: z.side === "us", how: z.channel, who: who(z.by), text: z.text })), ...(l.enq && l.enq.form_at ? [{ at: l.enq.form_at, us: false, how: "Website form", text: l.enq.query }] : [])].sort((a, b) => (a.at < b.at ? -1 : 1));
    const reply = l.wait ? (l.talk.never ? "new" : "reply") : "", box1 = l.talk.box && MAILBOXES[l.talk.box] ? l.talk.box : who(me) === "Fiza" ? "Fiza" : "Sheryar", kind = reply || (l.open[0] ? l.open[0].kind : l.q && ["sent", "viewed"].includes(l.q.status) ? "q1" : "hand"), D = {}; for (const w of PEOPLE) D[w] = { email: draft(kind, l, w), whatsapp: draft(kind, l, w, "whatsapp") };
    return json({ ...slim(l), about: l.about, notes: l.notes, tz: l.tz, prefer: l.prefer, auto_off: !!l.auto_off, emails: em, dups: l.dup, relatedTo: l.related, merged: d.all.filter(z => z.merged_into === l.id).map(z => ({ id: z.id, number: z.number, name: z.name, email: z.email })), quotes: l.quotes.map(q => ({ id: q.id, number: q.number, service: q.service, fee: q.fee_pence, status: q.status, at: q.created_at, accepted_at: q.accepted_at, valid_until: q.valid_until, chased: q.reminded_at, inv: (z => (z ? { number: z.number, status: z.status, pence: z.amount_pence } : null))(d.invs.find(i => i.number === q.invoice_number)) })), invs: l.invs.map(i => ({ number: i.number, status: i.status, pence: i.amount_pence })), appts: l.appts.map(a => appt(a, l)), followups: fu.map(f => ({ ...f, label: KINDS[f.kind] })), events: ev, talk, received: docs.map(z => z.title), mailbox: box1, drafts: D, enq_id: l.enq ? l.enq.id : null, own_email: l.email });
  }
  if ((x = sub.match(/^leads\/(\d+)$/)) && m === "PUT") {
    const l = await one(x[1]); if (!l) return bad("Not found.", 404); const b = await body(), sql = [], set = (c, v, label) => { if ((l[c] ?? null) === (v ?? null)) return; sql.push(env.DB.prepare(`UPDATE crm_leads SET ${c} = ?, updated_at = ? WHERE id = ?`).bind(v ?? null, now, l.id)); if (label) sql.push(event(env, l.id, me, "edit", label, l[c] == null ? null : String(l[c]).slice(0, 300), v == null ? null : String(v).slice(0, 300))); };
    if ("name" in b) set("name", cleanText(b.name, 120), "Name changed"); if ("company" in b) set("company", cleanText(b.company, 150) || null, "Company changed"); if ("phone" in b) set("phone", cleanText(b.phone, 40) || null, "Phone changed"); if ("service" in b) set("service", cleanText(b.service, 150) || null, "Service changed"); if ("about" in b) set("about", enqBody(b.about, 3000), "Description changed"); if ("tz" in b) set("tz", cleanText(b.tz, 60) || null, "Time zone changed");
    if ("email" in b) { const e = b.email ? cleanEmail(b.email) : null; if (b.email && !e) return bad("Please check the email address."); set("email", e, "Email changed"); if (e) sql.push(env.DB.prepare("INSERT OR IGNORE INTO enquiries (email, name, phone, status, created_at, updated_at) VALUES (?, ?, ?, 'New', ?, ?)").bind(e, l.name, l.phone, l.created_at, now)); }
    if ("source" in b) { if (!SOURCES.includes(b.source)) return bad("Choose a source."); set("source", b.source, "Source changed"); } if ("assigned" in b) set("assigned", PEOPLE.includes(b.assigned) ? b.assigned : null, "Given to"); if ("notes" in b) set("notes", enqBody(b.notes, 4000), "Notes changed"); if ("prefer" in b) set("prefer", ["Email", "WhatsApp", "Phone"].includes(b.prefer) ? b.prefer : null, "Contact preference");
    if ("value" in b) { const v = b.value === "" || b.value == null ? null : parsePence(b.value); if (b.value && !v) return bad("Write the value as an amount, e.g. 350."); set("value_pence", v, "Estimated value"); }
    if ("opt_out" in b) set("opt_out", b.opt_out ? 1 : 0, b.opt_out ? "Asked not to be contacted" : "May be contacted again"); if ("auto_off" in b) set("auto_off", b.auto_off ? 1 : 0, b.auto_off ? "Follow-ups switched off" : "Follow-ups switched on"); if ("test" in b) set("test", b.test ? 1 : 0, b.test ? "Marked as a test" : "Not a test");
    if (b.stage === "auto") sql.push(env.DB.prepare("UPDATE crm_leads SET stage_by = 'auto', stage_at = ?, updated_at = ? WHERE id = ?").bind(now, now, l.id), event(env, l.id, me, "stage", "Stage follows the facts again", l.stage, null));
    else if ("stage" in b) {
      if (!STAGES.includes(b.stage)) return bad("Choose a stage."); const why = b.stage === LOST ? cleanText(b.lost_why, 200) : null; if (b.stage === LOST && !why) return bad("Choose why it was lost.");
      if (b.stage === WON) { const d = await crm(env), z = look(l.id, d); if (!z || !z.i_paid) return bad("Converted / Paid is set by the portal when an invoice is paid. Mark the invoice as paid first."); }
      sql.push(env.DB.prepare("UPDATE crm_leads SET stage = ?, stage_by = ?, stage_at = ?, lost_why = ?, updated_at = ? WHERE id = ?").bind(b.stage, me, now, why, now, l.id), event(env, l.id, me, "stage", why ? "Reason: " + why : cleanText(b.reason, 200) || "Set by hand", l.stage, b.stage));
      // the Enquiries tab and its reminders follow, unless the same person has another open enquiry
      if ([LOST, SPAM].includes(b.stage) && l.email) sql.push(env.DB.prepare(`UPDATE enquiries SET status = ?, updated_at = ? WHERE email = ? AND status IN ('New','Call booked','Quote sent','Engagement sent') AND NOT EXISTS (SELECT 1 FROM crm_leads o WHERE o.email = ? AND o.id != ? AND o.merged_into IS NULL AND o.stage NOT IN ('${LOST}','${SPAM}'))`).bind(b.stage === LOST ? "Lost" : "Not a lead", new Date(Date.now() - 1000).toISOString(), l.email, l.email, l.id));
      if (CLOSED.includes(l.stage) && !CLOSED.includes(b.stage) && l.email) sql.push(env.DB.prepare("UPDATE enquiries SET status = 'New', updated_at = ? WHERE email = ? AND status IN ('Lost','Not a lead')").bind(now, l.email));
    }
    if (!sql.length) return json({ ok: true, same: true }); await env.DB.batch(sql); if ("stage" in b) await audit(env, request, me, "crm_stage", `lead#${l.id} ${l.stage} > ${b.stage}`); await crm(env, { write: true }); return json({ ok: true });
  }
  if ((x = sub.match(/^leads\/(\d+)\/(log|send|followup|ai|merge|unmerge|notdup|noreply)$/)) && m === "POST") {
    const b = await body(), d = await load(), l = look(x[1], d), act = x[2]; if (!l) return bad("Not found.", 404); const done = f => [env.DB.prepare("UPDATE crm_followups SET status = 'done', why = ?, closed_at = ? WHERE id = ? AND lead_id = ? AND status = 'open'").bind("Done by " + who(me), now, n1(f), l.id)], finish = async a => { await env.DB.batch(a); await crm(env, { write: true }); return json({ ok: true }); };
    if (act === "log") {   // a call, a WhatsApp or a message that happened somewhere else
      const ch = ["Phone", "WhatsApp", "Email", "Message", "Note"].includes(b.channel) ? b.channel : "Note", text = enqBody(b.text, 4000); if (!text) return bad("Write what was said."); const at = T(b.at) && T(b.at) <= Date.now() + 60000 ? new Date(b.at).toISOString() : now, us = b.side !== "client";
      if (us && l.opt_out && ch !== "Note") return bad("They asked not to be contacted.", 409);
      return await finish([env.DB.prepare("INSERT INTO crm_comms (lead_id, at, channel, side, text, by, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(l.id, at, ch, us ? "us" : "client", text, me, now), event(env, l.id, me, ch === "Note" ? "note" : "contact", ch === "Note" ? "Note: " + text.slice(0, 200) : (us ? "We contacted them by " : "They contacted us by ") + ch.toLowerCase()), ...(b.followup ? done(b.followup) : [])]);
    }
    if (act === "send") {  // only ever started by a person pressing Send
      if (l.opt_out) return bad("They asked not to be contacted.", 409); const to = l.emails.includes(b.to) ? b.to : l.email || l.emails[0]; if (!to) return bad("There is no email address for this enquiry."); if (!MAILBOXES[b.mailbox]) return bad("Choose who the email is from."); const text = enqBody(b.body, 20000); if (!text || text.length < 5) return bad("Write your message first.");
      if (await env.DB.prepare("SELECT 1 FROM enquiry_outbox WHERE email = ? AND status != 'failed' AND ((body = ? AND created_at > ?) OR created_at > ?)").bind(to, text, new Date(Date.now() - 864e5).toISOString(), new Date(Date.now() - 20000).toISOString()).first()) return bad("This was already sent.", 409);
      const last = await env.DB.prepare("SELECT msg_id, subject FROM enquiry_messages WHERE email = ? AND mailbox = ? ORDER BY (side = 'Client') DESC, at DESC LIMIT 1").bind(to, b.mailbox).first(), subject = (last && last.subject) || "Your enquiry" + (l.service ? ": " + l.service : "") + " - NextGen Chartered Accountant";
      await audit(env, request, me, "crm_sent", `lead#${l.id} ${to} from ${b.mailbox}`);
      return await finish([env.DB.prepare("INSERT INTO enquiry_outbox (email, mailbox, reply_to, subject, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(to, b.mailbox, last ? last.msg_id : null, subject, text, me, now), event(env, l.id, me, "contact", `Email approved and sent from ${b.mailbox}'s Gmail`), ...(b.followup ? done(b.followup) : [])]);
    }
    if (act === "followup") {
      const at = T(b.at); if (!at || at < Date.now() - 6e4) return bad("Choose a date from today on."); const kind = b.later ? "later" : "hand", due = new Date(nextOpen(at, d.rules)).toISOString(), old = l.open.filter(f => f.id && f.kind === kind);
      return await finish([...old.map(f => env.DB.prepare("UPDATE crm_followups SET status = 'stopped', why = 'Another date was chosen', closed_at = ? WHERE id = ?").bind(now, f.id)), env.DB.prepare("INSERT INTO crm_followups (lead_id, kind, k, due_at, note, by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(l.id, kind, `${l.id}:${kind}:${now}`, due, cleanText(b.note, 300) || null, me, now), event(env, l.id, me, "follow", KINDS[kind] + ": " + when(due) + (b.note ? " · " + cleanText(b.note, 200) : ""))]);
    }
    if (act === "noreply") { if (l.enq) await env.DB.prepare("UPDATE enquiries SET nag_off = ? WHERE id = ?").bind(l.talk.lastThem || now, l.enq.id).run(); else return bad("Write a note or log the contact instead."); return await finish([event(env, l.id, me, "note", "No reply needed")]); }
    if (act === "notdup") { const o = look(b.id, d); if (!o || o.id === l.id) return bad("Not found.", 404); return await finish([env.DB.prepare("INSERT OR IGNORE INTO crm_notdup (a, b, by, at) VALUES (?, ?, ?, ?)").bind(Math.min(o.id, l.id), Math.max(o.id, l.id), me, now), event(env, l.id, me, "merge", "Not the same enquiry as " + o.number)]); }
    if (act === "merge") {
      const o = look(b.id, d); if (!o || o.id === l.id) return bad("Not found.", 404); if (o.paid.length && l.paid.length) return bad("Both have paid work, so they stay two records.", 409);
      return await finish([env.DB.prepare("UPDATE crm_leads SET merged_into = ?, updated_at = ? WHERE (id = ? OR merged_into = ?) AND id != ?").bind(l.id, now, o.id, o.id, l.id), ...["phone", "company", "service", "assigned", "value_pence", "notes"].filter(c => !l[c] && o[c]).map(c => env.DB.prepare(`UPDATE crm_leads SET ${c} = ? WHERE id = ?`).bind(o[c], l.id)), event(env, l.id, me, "merge", `${o.number} (${o.name || o.email || ""}) was put together with this one`), event(env, o.id, me, "merge", "Put together with " + l.number)]);
    }
    if (act === "unmerge") { const o = d.all.find(z => z.id === n1(b.id) && z.merged_into === l.id); if (!o) return bad("Not found.", 404); return await finish([env.DB.prepare("UPDATE crm_leads SET merged_into = NULL, updated_at = ? WHERE id = ?").bind(now, o.id), env.DB.prepare("INSERT OR IGNORE INTO crm_notdup (a, b, by, at) VALUES (?, ?, ?, ?)").bind(Math.min(o.id, l.id), Math.max(o.id, l.id), me, now), event(env, l.id, me, "merge", o.number + " was taken out again")]); }
    if (act === "ai") {
      const convo = l.emails.flatMap(e => d.V.by.get(e) || []).map(z => ({ at: z.at, who: z.us ? "NextGen" : "Client", text: z.body })).concat(d.comms.filter(c => c.lead_id === l.id && c.channel !== "Note").map(c => ({ at: c.at, who: c.side === "us" ? "NextGen" : "Client", text: c.text }))).sort((a, c) => (a.at < c.at ? -1 : 1));
      if (l.emails.length) { const full = (await env.DB.prepare(`SELECT at, side, substr(body, 1, 900) AS text FROM enquiry_messages WHERE email IN (${l.emails.map(() => "?").join(",")}) AND side != 'Client' ORDER BY at DESC LIMIT 14`).bind(...l.emails).all()).results; for (const c of convo) if (c.who === "NextGen" && !c.text) c.text = (full.find(f => f.at === c.at) || {}).text || ""; }
      if (!convo.some(c => c.text)) return bad("There is no conversation to read yet."); const got = l.client ? (await env.DB.prepare("SELECT title FROM documents WHERE client_id = ? AND uploaded_by = 'client' LIMIT 60").bind(l.client.id).all()).results.map(z => z.title) : [];
      try { return json(await aiDraft(env, l, convo.filter(c => c.text), got, PEOPLE.includes(b.mailbox) ? b.mailbox : "Fiza", l.open[0] && l.open[0].due_at <= now ? KINDS[l.open[0].kind] : "")); } catch (e) { console.log("crm ai", e && e.message); return bad("The AI could not write a draft just now (the free daily allowance may be used up). The normal draft is still there.", 503); }
    }
  }
  if ((x = sub.match(/^followups\/(\d+)$/)) && m === "PUT") {
    const f = await env.DB.prepare("SELECT * FROM crm_followups WHERE id = ?").bind(n1(x[1])).first(), b = await body(); if (!f) return bad("Not found.", 404); if (f.status !== "open") return bad("This follow-up is already closed.", 409); let up, text;
    if (b.do === "move") { const at = T(b.at); if (!at || at < Date.now() - 6e4) return bad("Choose a date from today on."); const due = new Date(nextOpen(at, await rules(env))).toISOString(); up = env.DB.prepare("UPDATE crm_followups SET due_at = ?, moved = 1 WHERE id = ?").bind(due, f.id); text = " moved to " + when(due); }
    else if (b.do === "cancel") { up = env.DB.prepare("UPDATE crm_followups SET status = 'cancelled', why = ?, closed_at = ? WHERE id = ?").bind("Cancelled by " + who(me), now, f.id); text = " cancelled"; } else if (b.do === "done") { up = env.DB.prepare("UPDATE crm_followups SET status = 'done', why = ?, closed_at = ? WHERE id = ?").bind("Done by " + who(me), now, f.id); text = " done"; } else return bad("Choose what to do.");
    await env.DB.batch([up, event(env, f.lead_id, me, "follow", KINDS[f.kind] + text)]); await crm(env, { write: true }); return json({ ok: true });
  }
  // ---- consultations. Kept in the portal; the client is not told by this page.
  const busy = async (staff, at, min, not) => (await env.DB.prepare("SELECT a.*, l.name, l.email FROM crm_appts a JOIN crm_leads l ON l.id = a.lead_id WHERE a.staff = ? AND a.status = 'booked' AND a.id != ?").bind(staff, not || 0).all()).results.find(a => T(a.at) < at + min * 60000 && at < T(a.at) + a.minutes * 60000);
  const link = v => { const z = String(v || "").trim(); return /^https:\/\/[^\s"'<>]{4,500}$/.test(z) ? z : null; };
  if (sub === "appts" && m === "POST" || ((x = sub.match(/^appts\/(\d+)\/move$/)) && m === "POST")) {
    const b = await body(), old = x ? await env.DB.prepare("SELECT * FROM crm_appts WHERE id = ?").bind(n1(x[1])).first() : null; if (x && !old) return bad("Not found.", 404); if (old && old.status !== "booked") return bad("This consultation is already closed.", 409); if (old && old.cal && T(old.at) > Date.now()) return bad("This call is in Google Calendar. Cancel it in Enquiries & Calls and let the client book again, so the calendar stays right.", 409);
    const l = await one(old ? old.lead_id : b.lead_id), at = T(b.at), min = Math.min(240, Math.max(10, n1(b.minutes) || (old && old.minutes) || 30)), staff = PEOPLE.includes(b.staff) ? b.staff : old && old.staff; if (!l) return bad("Choose the enquiry."); if (!at || at < Date.now()) return bad("Choose a time in the future."); if (!staff) return bad("Choose who takes it."); if (b.link && !link(b.link)) return bad("The meeting link must start with https://");
    const c = await busy(staff, at, min, old && old.id); if (c) return bad(`${staff} already has a consultation with ${c.name || c.email} at ${when(c.at)}.`, 409);
    if (l.email && !old) { const e = await env.DB.prepare("SELECT email, call_at, call_with, name FROM enquiries WHERE call_with = ? AND call_at > ? AND call_at < ? AND COALESCE(CASE WHEN call_result_for = call_at THEN call_result END,'') != 'cancelled'").bind(staff, new Date(at - 30 * 60000).toISOString(), new Date(at + min * 60000).toISOString()).first(); if (e) return bad(`${staff} has a call with ${e.name || e.email} at ${when(e.call_at)} in the calendar.`, 409); }
    const r = await env.DB.prepare("INSERT INTO crm_appts (lead_id, at, minutes, staff, link, notes, by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(l.id, new Date(at).toISOString(), min, staff, link(b.link) || (old && old.link) || null, enqBody(b.notes, 3000) || (old && old.notes) || null, me, now, now).run(), id = r.meta.last_row_id;
    await env.DB.batch([...(old ? [env.DB.prepare("UPDATE crm_appts SET status = 'moved', moved_to = ?, updated_at = ? WHERE id = ?").bind(id, now, old.id)] : []), event(env, l.id, me, "call", (old ? "Consultation moved to " : "Consultation booked: ") + when(at) + " with " + staff, old ? old.at : null, new Date(at).toISOString())]);
    await audit(env, request, me, "crm_call", `lead#${l.id} ${new Date(at).toISOString()}`); await crm(env, { write: true }); return json({ ok: true, id, day_off: !isWorkDay(at, await rules(env)) });
  }
  if ((x = sub.match(/^appts\/(\d+)$/)) && m === "PUT") {
    const a = await env.DB.prepare("SELECT * FROM crm_appts WHERE id = ?").bind(n1(x[1])).first(), b = await body(), sql = []; if (!a) return bad("Not found.", 404);
    if ("notes" in b) sql.push(env.DB.prepare("UPDATE crm_appts SET notes = ? WHERE id = ?").bind(enqBody(b.notes, 3000), a.id)); if ("link" in b) { if (b.link && !link(b.link)) return bad("The meeting link must start with https://"); sql.push(env.DB.prepare("UPDATE crm_appts SET link = ? WHERE id = ?").bind(link(b.link), a.id)); }
    if ("status" in b) {
      if (!["done", "missed", "cancelled"].includes(b.status)) return bad("Choose what happened."); if (["done", "missed"].includes(b.status) && T(a.at) > Date.now()) return bad("This consultation has not started yet."); if (a.cal && b.status === "cancelled" && T(a.at) > Date.now()) return bad("This call is in Google Calendar. Cancel it in Enquiries & Calls, so the calendar and the client are told.", 409);
      sql.push(env.DB.prepare("UPDATE crm_appts SET status = ?, outcome = ?, updated_at = ? WHERE id = ?").bind(b.status, cleanText(b.outcome, 500) || null, now, a.id), event(env, a.lead_id, me, "call", { done: "Consultation done", missed: "Consultation missed", cancelled: "Consultation cancelled" }[b.status] + (b.outcome ? ": " + cleanText(b.outcome, 300) : "")));
      if (a.cal) { const [e, at] = a.cal.split("|"); sql.push(env.DB.prepare("UPDATE enquiries SET call_result = ?, call_result_for = ?, updated_at = ? WHERE email = ? AND call_at = ?").bind(b.status, at, now, e, at)); }
    }
    if (sql.length) await env.DB.batch(sql); await crm(env, { write: true }); return json({ ok: true });
  }
  return bad("Not found.", 404);
}
