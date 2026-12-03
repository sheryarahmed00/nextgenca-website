// Companies House deadlines. Staff link a client to its company number; we read the public register
// (free API key: secret CH_API_KEY from developer.company-information.service.gov.uk) and keep work lines with due dates:
//   accounts   Annual accounts (Companies House)      due = accounts.next_due
//   cs         Confirmation statement                 due = confirmation_statement.next_due
//   ct_pay     Corporation tax payment                due = period end + 9 months + 1 day
//   ct600      Corporation tax return (CT600)         due = period end + 12 months
// The usual deadline reminders (60, 45, 30, 15, 10, 5 days) then email the client. Checked again every day;
// when the register shows a filing, the matching work line is marked Submitted automatically.
import { nowIso, audit } from "./portal.js";

let ready = false;
export async function ensureChSchema(env) {
  if (ready) return;
  await env.DB.prepare("CREATE TABLE IF NOT EXISTS ch_companies (client_id INTEGER PRIMARY KEY, company_number TEXT NOT NULL, company_name TEXT, company_status TEXT, accounts_due TEXT, accounts_period_end TEXT, accounts_last TEXT, cs_due TEXT, cs_made_up_to TEXT, cs_last TEXT, track TEXT NOT NULL, fetched_at TEXT, error TEXT, created_at TEXT NOT NULL)").run();
  for (const col of ["due_date TEXT", "due_label TEXT", "ch_key TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE services ADD COLUMN " + col).run(); } catch (e) { /* already there */ }
  }
  ready = true;
}
export const TRACK = {
  accounts: { service: "Annual accounts (Companies House)", label: "Companies House filing deadline" },
  cs: { service: "Confirmation statement", label: "Companies House filing deadline" },
  ct_pay: { service: "Corporation tax payment", label: "HMRC payment deadline" },
  ct600: { service: "Corporation tax return (CT600)", label: "HMRC filing deadline" },
};
export const cleanNumber = n => String(n || "").toUpperCase().replace(/\s/g, "").replace(/^(\d{1,7})$/, m => m.padStart(8, "0"));
const validNumber = n => /^[A-Z0-9]{8}$/.test(n);

async function chGet(env, path) {
  if (!env.CH_API_KEY) throw new Error("The Companies House key is not set up yet (secret CH_API_KEY).");
  const base = env.DEV_MODE === "1" && env.CH_API_BASE ? env.CH_API_BASE : "https://api.company-information.service.gov.uk";
  const r = await fetch(base + path, { headers: { authorization: "Basic " + btoa(String(env.CH_API_KEY).trim() + ":") } });
  if (r.status === 404) throw new Error("Companies House has no company with that number.");
  if (r.status === 401) throw new Error("Companies House did not accept the API key.");
  if (r.status === 429) throw new Error("Companies House is busy, please try again in a few minutes.");
  if (!r.ok) throw new Error("Companies House error " + r.status + ".");
  return r.json();
}
export async function chSearch(env, q) {
  const j = await chGet(env, "/search/companies?items_per_page=8&q=" + encodeURIComponent(q));
  return (j.items || []).map(x => ({ number: x.company_number, name: x.title, status: x.company_status, address: x.address_snippet, created: x.date_of_creation }));
}

const addMonths = (iso, m, plusDays = 0) => {
  const d = new Date(iso + "T00:00:00Z"), day = d.getUTCDate();
  d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() + m);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last) + plusDays);
  return d.toISOString().slice(0, 10);
};
const nice = iso => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// The deadlines this company has now, as work lines to keep.
export function linesFor(row) {
  const track = JSON.parse(row.track || "[]"), out = [];
  const pe = row.accounts_period_end;
  if (track.includes("accounts") && row.accounts_due && pe) out.push({ kind: "accounts", key: "accounts:" + pe, period: "Year ended " + nice(pe), due: row.accounts_due, end: pe });
  if (track.includes("cs") && row.cs_due && row.cs_made_up_to) out.push({ kind: "cs", key: "cs:" + row.cs_made_up_to, period: "Made up to " + nice(row.cs_made_up_to), due: row.cs_due, end: row.cs_made_up_to });
  if (track.includes("ct_pay") && pe) out.push({ kind: "ct_pay", key: "ct_pay:" + pe, period: "Year ended " + nice(pe), due: addMonths(pe, 9, 1), end: pe });
  if (track.includes("ct600") && pe) out.push({ kind: "ct600", key: "ct600:" + pe, period: "Year ended " + nice(pe), due: addMonths(pe, 12), end: pe });
  return out;
}

// Read the register for one client and bring its work lines up to date.
export async function refreshCompany(env, request, clientId, actor = "companies-house") {
  await ensureChSchema(env);
  const row = await env.DB.prepare("SELECT * FROM ch_companies WHERE client_id = ?").bind(clientId).first();
  if (!row) return { error: "Not linked to a company." };
  let p;
  try { p = await chGet(env, "/company/" + encodeURIComponent(row.company_number)); }
  catch (e) { await env.DB.prepare("UPDATE ch_companies SET error = ?, fetched_at = ? WHERE client_id = ?").bind(e.message, nowIso(), clientId).run(); return { error: e.message }; }
  const a = p.accounts || {}, cs = p.confirmation_statement || {};
  const fresh = {
    company_name: p.company_name || null, company_status: p.company_status || null,
    accounts_due: (a.next_accounts && a.next_accounts.due_on) || a.next_due || null,
    accounts_period_end: (a.next_accounts && a.next_accounts.period_end_on) || a.next_made_up_to || null,
    accounts_last: (a.last_accounts && (a.last_accounts.made_up_to || a.last_accounts.period_end_on)) || null,
    cs_due: cs.next_due || null, cs_made_up_to: cs.next_made_up_to || null, cs_last: cs.last_made_up_to || null,
  };
  await env.DB.prepare("UPDATE ch_companies SET company_name = ?, company_status = ?, accounts_due = ?, accounts_period_end = ?, accounts_last = ?, cs_due = ?, cs_made_up_to = ?, cs_last = ?, fetched_at = ?, error = NULL WHERE client_id = ?")
    .bind(fresh.company_name, fresh.company_status, fresh.accounts_due, fresh.accounts_period_end, fresh.accounts_last, fresh.cs_due, fresh.cs_made_up_to, fresh.cs_last, nowIso(), clientId).run();
  const cur = Object.assign({}, row, fresh);
  const now = nowIso();
  let added = 0, moved = 0, filed = 0;
  for (const l of linesFor(cur)) {
    const t = TRACK[l.kind];
    const have = await env.DB.prepare("SELECT id, due_date, status FROM services WHERE client_id = ? AND ch_key = ?").bind(clientId, l.key).first();
    if (!have) {
      await env.DB.prepare("INSERT INTO services (client_id, service, period, notes, status, start_date, due_date, due_label, ch_key, created_at, updated_at) VALUES (?, ?, ?, ?, 'Not started', ?, ?, ?, ?, ?, ?)")
        .bind(clientId, t.service, l.period, "Deadline from Companies House" + (l.kind.startsWith("ct") ? " (worked out from the accounts year end)" : ""), now.slice(0, 10), l.due, t.label, l.key, now, now).run();
      added++;
    } else if (have.due_date !== l.due && !["Submitted", "Completed"].includes(have.status)) {
      await env.DB.prepare("UPDATE services SET due_date = ?, updated_at = ? WHERE id = ?").bind(l.due, now, have.id).run();
      moved++;
    }
  }
  // the register shows a filing: close the matching open lines
  const open = (await env.DB.prepare("SELECT id, ch_key FROM services WHERE client_id = ? AND ch_key IS NOT NULL AND status NOT IN ('Submitted','Completed')").bind(clientId).all()).results;
  for (const s of open) {
    const [kind, end] = s.ch_key.split(":");
    const done = (kind === "accounts" && cur.accounts_last && cur.accounts_last >= end) || (kind === "cs" && cur.cs_last && cur.cs_last >= end);
    if (done) { await env.DB.prepare("UPDATE services SET status = 'Submitted', completed_date = ?, notes = 'Filed: shown on the Companies House register', updated_at = ? WHERE id = ?").bind(now.slice(0, 10), now, s.id).run(); filed++; }
  }
  if (added || moved || filed) await audit(env, request, actor, "companies_house_sync", `client#${clientId} ${cur.company_number} added ${added}, moved ${moved}, filed ${filed}`);
  return { ok: true, added, moved, filed, company: cur };
}

export async function linkCompany(env, request, actor, clientId, number, track) {
  await ensureChSchema(env);
  const n = cleanNumber(number);
  if (!validNumber(n)) return { error: "Enter the 8-character company number (for example 12345678 or SC123456)." };
  const t = JSON.stringify((Array.isArray(track) ? track : []).filter(k => TRACK[k]));
  await env.DB.prepare("INSERT INTO ch_companies (client_id, company_number, track, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(client_id) DO UPDATE SET company_number = excluded.company_number, track = excluded.track")
    .bind(clientId, n, t, nowIso()).run();
  await audit(env, request, actor, "companies_house_linked", `client#${clientId} ${n} ${t}`);
  return refreshCompany(env, request, clientId, actor);
}

export async function unlinkCompany(env, request, actor, clientId) {
  await ensureChSchema(env);
  await env.DB.prepare("DELETE FROM ch_companies WHERE client_id = ?").bind(clientId).run();
  await audit(env, request, actor, "companies_house_unlinked", `client#${clientId}`);
  return { ok: true };
}

export async function companyFor(env, clientId) {
  await ensureChSchema(env);
  const r = await env.DB.prepare("SELECT * FROM ch_companies WHERE client_id = ?").bind(clientId).first();
  if (r) r.track = JSON.parse(r.track || "[]");
  return r || null;
}

// Daily: re-read every linked company (a few at a time).
export async function refreshAllCompanies(env, request) {
  if (!env.CH_API_KEY) return { skipped: true };
  await ensureChSchema(env);
  const cut = new Date(Date.now() - 20 * 3600 * 1000).toISOString();
  const rows = (await env.DB.prepare("SELECT client_id FROM ch_companies WHERE fetched_at IS NULL OR fetched_at < ? LIMIT 40").bind(cut).all()).results;
  let done = 0;
  for (const r of rows) { const x = await refreshCompany(env, request, r.client_id); if (x.ok) done++; }
  return { done, of: rows.length };
}
