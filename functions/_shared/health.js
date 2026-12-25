// Daily self-check of everything a client relies on. Runs once a day with the morning jobs (see reminders.js),
// and on demand from the admin (GET /api/admin/health). Emails Sheryar the result: a short "all OK" or the list of problems.
// It only reads, or writes and removes its own test values: it never touches client data and never emails a client.
import { nowIso, sendEmail, files } from "./portal.js";
import { stripePing } from "./stripe.js";
import { diditOn, diditPing } from "./autoflow.js";
import { MAILBOXES } from "./enquiries.js";
import { backupHealth } from "./backup.js";

const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + " did not answer in " + ms / 1000 + "s")), ms))]);

export async function runHealth(env, request) {
  const out = [];
  const check = async (name, fn, { warnOnly = false } = {}) => {
    try {
      const r = await withTimeout(Promise.resolve().then(fn), 20000, name);
      const ok = r === true || (r && r.ok !== false);
      out.push({ name, ok, warn: !ok && warnOnly, detail: (r && r.detail) || "" });
    } catch (e) { out.push({ name, ok: false, warn: warnOnly, detail: String(e && e.message || e).slice(0, 200) }); }
  };
  const site = env.SITE_URL || "https://nextgenca.co.uk";
  const q1 = async (sql, ...b) => env.DB.prepare(sql).bind(...b).first();
  const since = new Date(Date.now() - 24 * 3600e3).toISOString();

  // 1. Database: write, read back, remove
  await check("Database", async () => {
    const v = "t" + Date.now();
    await env.DB.prepare("INSERT INTO settings (k, v) VALUES ('health_probe', ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v").bind(v).run();
    const r = await q1("SELECT v FROM settings WHERE k = 'health_probe'");
    await env.DB.prepare("DELETE FROM settings WHERE k = 'health_probe'").run();
    return r && r.v === v ? true : { ok: false, detail: "could not read back a test value" };
  });

  // 2. File storage (client documents)
  await check("Document storage", async () => {
    const f = files(env); const k = "health/probe-" + Date.now();
    await f.put(k, new File(["ok"], "probe.txt"), "text/plain");
    const s = await f.get(k); const txt = s ? await new Response(s).text() : "";
    await f.del(k);
    return txt === "ok" ? true : { ok: false, detail: "test file could not be saved and read back" };
  });

  // 3. Email sending (quotes, sign-in links, invoices all go through Resend)
  await check("Email sending (Resend)", async () => {
    if (env.DEV_MODE === "1") return true;
    if (!env.RESEND_API_KEY) return { ok: false, detail: "RESEND_API_KEY missing" };
    const r = await fetch("https://api.resend.com/domains", { headers: { authorization: "Bearer " + String(env.RESEND_API_KEY).trim() } });
    if (r.status === 401 || r.status === 403) {
      // a send-only key cannot list domains: that still means the key works
      const j = await r.json().catch(() => ({}));
      if (/restricted|only send/i.test(JSON.stringify(j))) return true;
      return { ok: false, detail: "Resend refused the key (" + r.status + ")" };
    }
    if (!r.ok) return { ok: false, detail: "Resend answered " + r.status };
    const j = await r.json().catch(() => ({}));
    const bad = (j.data || []).filter(d => d.status && d.status !== "verified").map(d => d.name + " " + d.status);
    return bad.length ? { ok: false, detail: "domain not verified: " + bad.join(", ") } : true;
  });

  // 4. ID check (Didit) and the photo upload fallback
  await check("ID check", async () => {
    const fails = await q1("SELECT COUNT(*) AS n, MAX(detail) AS d FROM audit WHERE action = 'kyc_auto_failed' AND at >= ?", since);
    let paused = false; try { paused = !!(env.DOCS_KV && await env.DOCS_KV.get("didit_off")); } catch (e) {}
    if (!diditOn(env)) return { ok: true, detail: "automatic check off – clients use photo upload" };
    const ping = await diditPing(env);
    if (/rejected/.test(ping)) return { ok: false, detail: "Didit key rejected (" + ping + "). Clients get photo upload instead." };
    if (paused || (fails && fails.n)) return { ok: false, detail: `automatic check failing${fails && fails.n ? " (" + fails.n + "× in 24h: " + String(fails.d || "").slice(0, 90) + ")" : ""}. Clients get photo upload instead. Top up Didit credits if you want it back.` };
    return true;
  });

  // 5. Card / Direct Debit payments
  await check("Payments (Stripe)", async () => {
    const s = await stripePing(env);
    if (s === "off") return { ok: true, detail: "not set up" };
    return /status_(200|403)/.test(s) ? true : { ok: false, detail: s };
  });

  // 6. Companies House (deadlines for Ltd clients)
  await check("Companies House", async () => {
    if (!env.CH_API_KEY) return { ok: true, detail: "not set up" };
    if (env.DEV_MODE === "1") return true;
    const r = await fetch("https://api.company-information.service.gov.uk/company/00000006", { headers: { authorization: "Basic " + btoa(String(env.CH_API_KEY).trim() + ":") } });
    return r.status === 200 || r.status === 404 ? true : { ok: false, detail: "Companies House answered " + r.status };
  }, { warnOnly: true });

  // 7. AI reply drafts
  await check("AI drafts", async () => {
    if (!env.AI) return { ok: false, detail: "Workers AI binding missing" };
    if (env.DEV_MODE === "1") return true;
    for (const m of ["@cf/meta/llama-3.1-8b-instruct", "@cf/google/gemma-4-26b-a4b-it"]) {
      try { const r = await env.AI.run(m, { messages: [{ role: "user", content: "Reply with the word OK." }], max_tokens: 5 }); if (r) return true; } catch (e) {}
    }
    return { ok: false, detail: "no AI model answered" };
  }, { warnOnly: true });

  // 8. Gmail sync from both mailboxes (enquiries, replies, Reply needed)
  await check("Gmail sync", async () => {
    const late = [];
    for (const name of Object.keys(MAILBOXES)) {
      const x = await q1("SELECT v FROM settings WHERE k = ?", "mailbox_sync_" + name);
      const age = x ? (Date.now() - Date.parse(x.v)) / 60000 : Infinity;
      if (age > 90) late.push(name + (x ? " last synced " + Math.round(age / 60) + "h ago" : " never synced"));
    }
    return late.length ? { ok: false, detail: late.join("; ") + " – check its Apps Script (Gmail limit or stopped)" } : true;
  });

  // 9. Public pages a client opens
  for (const [name, path] of [["Website home + enquiry form", "/"], ["Client portal page", "/portal"], ["Booking page", "/book"]]) {
    await check(name, async () => {
      if (env.DEV_MODE === "1") return true;
      const r = await fetch(site + path, { headers: { "user-agent": "NextGen-health-check" }, redirect: "follow" });
      const t = await r.text();
      if (!r.ok) return { ok: false, detail: path + " answered " + r.status };
      if (path === "/" && !/id="enquiry"/.test(t)) return { ok: false, detail: "enquiry form missing from the home page" };
      return true;
    });
  }

  // 10. Enquiry form actually saving (end-to-end, then removed again)
  await check("Enquiry form saves", async () => {
    const em = "health-probe@example.com";
    await env.DB.prepare("DELETE FROM enquiries WHERE email = ?").bind(em).run();
    await env.DB.prepare("INSERT INTO enquiries (email, name, query, form_at, status, created_at, updated_at) VALUES (?, 'Health probe', 'probe', ?, 'Not a lead', ?, ?)").bind(em, nowIso(), nowIso(), nowIso()).run();
    const r = await q1("SELECT id FROM enquiries WHERE email = ?", em);
    await env.DB.prepare("DELETE FROM enquiries WHERE email = ?").bind(em).run();
    return r ? true : { ok: false, detail: "enquiries table not writable" };
  });

  // Open jobs without a deadline they must have (Settings, Job deadlines)
  await check("Job deadlines", async () => {
    const { listJobs } = await import("./jobs.js"), { ensureDeadlines, withDeadlines, rulesOf, missingDeadlines } = await import("./deadlines.js"), { getSettings } = await import("./portal.js");
    await ensureDeadlines(env);
    const items = withDeadlines((await listJobs(env)).items, (await env.DB.prepare("SELECT * FROM job_meta").all()).results, rulesOf(await getSettings(env))), m = await missingDeadlines(env, items);
    const late = items.filter(j => j.stage !== "Done" && j.internal_left != null && j.internal_left < 0);
    if (!m.length && !late.length) return true;
    return { ok: false, detail: [m.length ? `${m.length} open job(s) without a deadline: ` + m.slice(0, 8).map(j => `#${j.client_no} ${j.service.slice(0, 40)} (${j.deadline_missing.join(" and ")})`).join("; ") : "", late.length ? `${late.length} past our internal date: ` + late.slice(0, 8).map(j => "#" + j.client_no).join(", ") : ""].filter(Boolean).join(". ") };
  }, { warnOnly: true });

  // Didit credits (an alert is emailed once when they run low)
  await check("Didit credits", async () => {
    const { diditWatch } = await import("./kyc.js");
    if (!diditOn(env) || (env.DEV_MODE === "1" && !env.DIDIT_TEST_URL)) return { ok: true, detail: "not checked" };
    return await diditWatch(env);
  }, { warnOnly: true });

  // Nightly backup to Google Drive (see backup.js)
  await check("Backup", () => backupHealth(env));

  // 11. Things that went wrong for real clients in the last 24 hours
  await check("Client errors (24h)", async () => {
    const rows = (await env.DB.prepare("SELECT action, COUNT(*) AS n FROM audit WHERE at >= ? AND (action LIKE '%failed%' OR action LIKE '%error%') AND action NOT IN ('password_login_failed', 'kyc_auto_failed') GROUP BY action").bind(since).all()).results;
    return rows.length ? { ok: false, detail: rows.map(r => r.action + " ×" + r.n).join(", ") } : true;
  }, { warnOnly: true });

  // 12. Leads: no website enquiry for a while is worth knowing (not necessarily a fault)
  await check("New enquiries", async () => {
    const r = await q1("SELECT MAX(form_at) AS last FROM enquiries WHERE form_at IS NOT NULL AND email != 'health-probe@example.com' AND COALESCE(status, '') != 'Not a lead'");
    const days = r && r.last ? (Date.now() - Date.parse(r.last)) / 864e5 : Infinity;
    return days > 4 ? { ok: false, detail: "no website enquiry for " + (isFinite(days) ? Math.floor(days) + " days" : "a long time") + " – check the form and the ads" } : { ok: true, detail: "last " + Math.floor(days * 24) + "h ago" };
  }, { warnOnly: true });

  const problems = out.filter(x => !x.ok && !x.warn), warnings = out.filter(x => !x.ok && x.warn);
  return { at: nowIso(), ok: !problems.length, problems: problems.length, warnings: warnings.length, checks: out };
}

export function healthText(r) {
  const line = x => (x.ok ? "✓ " : x.warn ? "! " : "✗ ") + x.name + (x.detail ? " – " + x.detail : "");
  const bad = r.checks.filter(x => !x.ok), good = r.checks.filter(x => x.ok);
  return (bad.length ? "Needs attention:\n" + bad.map(line).join("\n") + "\n\n" : "Everything checked is working.\n\n") + "Working:\n" + good.map(line).join("\n");
}

export async function sendHealth(env, request, r) {
  const to = env.HEALTH_EMAIL || env.NOTIFY_EMAIL;
  if (!to) return;
  const subject = r.ok && !r.warnings ? "Daily check: all OK" : r.ok ? `Daily check: OK, ${r.warnings} to look at` : `Daily check: ${r.problems} problem${r.problems === 1 ? "" : "s"} – ${r.checks.filter(x => !x.ok && !x.warn).map(x => x.name).join(", ")}`;
  await sendEmail(env, to, subject, healthText(r) + `\n\nRun it again any time: ${env.SITE_URL || "https://nextgenca.co.uk"}/api/admin/health (signed in as staff)`, { toStaff: true });
}
