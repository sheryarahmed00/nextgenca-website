// Refer a friend. Every client has a personal link (nextgenca.co.uk/portal?ref=CODE).
// When someone signs up through it and pays their first invoice, the client who referred them
// earns a cashback of REFERRAL percent (Settings: referral_percent, default 20) of that first invoice.
// Staff pay the cashback by bank transfer and mark it paid in the admin page.
import { nowIso, sendEmail, audit, gbp, cleanText } from "./portal.js";

let ready = false;
export async function ensureReferralSchema(env) {
  if (ready) return;
  for (const col of ["referred_by INTEGER", "referred_at TEXT"]) {
    try { await env.DB.prepare("ALTER TABLE clients ADD COLUMN " + col).run(); } catch (e) { /* already there */ }
  }
  await env.DB.batch([
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS referral_codes (client_id INTEGER PRIMARY KEY, code TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL,
      payout_name TEXT, payout_sort TEXT, payout_account TEXT, payout_requested_at TEXT)`),
    env.DB.prepare(`CREATE TABLE IF NOT EXISTS referral_rewards (id INTEGER PRIMARY KEY AUTOINCREMENT, referrer_id INTEGER NOT NULL, referred_id INTEGER NOT NULL UNIQUE,
      invoice_id INTEGER, invoice_pence INTEGER NOT NULL, percent INTEGER NOT NULL, reward_pence INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'earned',
      created_at TEXT NOT NULL, paid_at TEXT, paid_method TEXT, paid_by TEXT)`),
    env.DB.prepare(`CREATE INDEX IF NOT EXISTS i_ref_referrer ON referral_rewards(referrer_id)`),
  ]);
  ready = true;
}

export async function referralPercent(env) {
  const r = await env.DB.prepare("SELECT v FROM settings WHERE k = 'referral_percent'").first();
  const n = r ? Number(r.v) : 20;
  return Number.isFinite(n) && n >= 0 && n <= 50 ? Math.round(n) : 20;
}

const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O/1/I so codes are easy to read out
export async function codeFor(env, client) {
  await ensureReferralSchema(env);
  const row = await env.DB.prepare("SELECT code FROM referral_codes WHERE client_id = ?").bind(client.id).first();
  if (row) return row.code;
  const stem = String(client.name || "").toUpperCase().replace(/[^A-Z]/g, "").slice(0, 4) || "NGCA";
  for (let tries = 0; tries < 6; tries++) {
    const a = crypto.getRandomValues(new Uint8Array(4));
    const code = stem + [...a].map(x => ALPHA[x % ALPHA.length]).join("");
    const r = await env.DB.prepare("INSERT OR IGNORE INTO referral_codes (client_id, code, created_at) VALUES (?, ?, ?)").bind(client.id, code, nowIso()).run();
    if (r.meta.changes) return code;
    const again = await env.DB.prepare("SELECT code FROM referral_codes WHERE client_id = ?").bind(client.id).first();
    if (again) return again.code;
  }
  throw new Error("Could not make a referral code");
}

export function cleanCode(v) {
  const c = String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length >= 5 && c.length <= 12 ? c : null;
}

// Links a brand-new client to the client whose code they used. Ignores self-referrals and unknown codes.
export async function linkReferral(env, request, newClientId, code, how) {
  try {
    await ensureReferralSchema(env);
    code = cleanCode(code);
    if (!code) return false;
    const ref = await env.DB.prepare("SELECT r.client_id, c.email, c.phone, c.active FROM referral_codes r JOIN clients c ON c.id = r.client_id WHERE r.code = ?").bind(code).first();
    const me = await env.DB.prepare("SELECT id, email, phone, referred_by FROM clients WHERE id = ?").bind(newClientId).first();
    if (!ref || !me || !ref.active || me.referred_by || ref.client_id === me.id) return false;
    const digits = v => String(v || "").replace(/\D/g, "").slice(-9);
    if (ref.email === me.email || (digits(ref.phone) && digits(ref.phone) === digits(me.phone))) {
      await audit(env, request, me.email, "referral_ignored_self", code);
      return false;
    }
    await env.DB.prepare("UPDATE clients SET referred_by = ?, referred_at = ? WHERE id = ? AND referred_by IS NULL").bind(ref.client_id, nowIso(), me.id).run();
    await audit(env, request, me.email, "referral_linked", `${code} -> client#${ref.client_id} (${how})`);
    return true;
  } catch (e) { console.log("referral link failed", e && e.message); return false; }
}

// Works out cashback for every referred client who has now paid their first invoice. Safe to run any time.
// New cashback is emailed to the referrer (and so also reaches their phone as a notification).
export async function syncReferrals(env, request) {
  try {
    await ensureReferralSchema(env);
    const pct = await referralPercent(env);
    const due = await env.DB.prepare(`SELECT c.id, c.name, c.referred_by,
        (SELECT i.id FROM invoices i WHERE i.client_id = c.id AND i.status = 'paid' ORDER BY i.paid_at, i.id LIMIT 1) AS inv_id,
        (SELECT i.amount_pence FROM invoices i WHERE i.client_id = c.id AND i.status = 'paid' ORDER BY i.paid_at, i.id LIMIT 1) AS inv_pence
      FROM clients c WHERE c.referred_by IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM referral_rewards r WHERE r.referred_id = c.id)
        AND EXISTS (SELECT 1 FROM invoices i WHERE i.client_id = c.id AND i.status = 'paid')`).all();
    let made = 0;
    for (const x of due.results) {
      const reward = Math.round(x.inv_pence * pct / 100);
      const r = await env.DB.prepare("INSERT OR IGNORE INTO referral_rewards (referrer_id, referred_id, invoice_id, invoice_pence, percent, reward_pence, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'earned', ?)")
        .bind(x.referred_by, x.id, x.inv_id, x.inv_pence, pct, reward, nowIso()).run();
      if (!r.meta.changes) continue;
      made++;
      const ref = await env.DB.prepare("SELECT email, name FROM clients WHERE id = ?").bind(x.referred_by).first();
      const first = String(x.name || "").trim().split(/\s+/)[0] || "your friend";
      if (request) await audit(env, request, "system", "referral_earned", `client#${x.referred_by} earned ${gbp(reward)} (${pct}% of ${gbp(x.inv_pence)}) for client#${x.id}`);
      if (ref && reward > 0) await sendEmail(env, ref.email, `You earned ${gbp(reward)} cashback`,
        `Dear ${ref.name},\n\nGood news: ${first}, who you referred to NextGen, has become a client. You have earned ${gbp(reward)} cashback (${pct}% of their first invoice).\n\nTo get it paid to your bank, open "Refer a friend" in your client portal and add your bank details:\n${env.SITE_URL || "https://nextgenca.co.uk"}/portal\n\nThank you for recommending us.\n\nKind regards,\nTeam NextGen Chartered Accountant`);
      if (env.NOTIFY_EMAIL) await sendEmail(env, env.NOTIFY_EMAIL, `Referral cashback earned: ${gbp(reward)}`, `${ref ? ref.name + " <" + ref.email + ">" : "client#" + x.referred_by} earned ${gbp(reward)} cashback for referring ${x.name} (client#${x.id}). Pay it from the To do tab once they add bank details.`);
    }
    return made;
  } catch (e) { console.log("referral sync failed", e && e.message); return 0; }
}

// What a client sees in "Refer a friend"
export async function referralSummary(env, client, origin) {
  const code = await codeFor(env, client);
  const pct = await referralPercent(env);
  const people = await env.DB.prepare(`SELECT c.name, c.referred_at, c.stage, r.reward_pence, r.status AS reward_status, r.paid_at
      FROM clients c LEFT JOIN referral_rewards r ON r.referred_id = c.id WHERE c.referred_by = ? ORDER BY c.referred_at DESC`).bind(client.id).all();
  const row = await env.DB.prepare("SELECT payout_name, payout_sort, payout_account, payout_requested_at FROM referral_codes WHERE client_id = ?").bind(client.id).first();
  const items = people.results.map(p => ({
    name: String(p.name || "").trim().split(/\s+/)[0] || "Friend", // first name only
    since: p.referred_at, reward_pence: p.reward_pence || 0,
    status: p.reward_status === "paid" ? "Paid to you" : p.reward_status === "earned" ? "Earned" : "Signed up – waiting for first payment",
  }));
  const sum = st => people.results.filter(p => p.reward_status === st).reduce((a, p) => a + (p.reward_pence || 0), 0);
  const acct = row && row.payout_account ? "****" + String(row.payout_account).slice(-4) : null;
  return { code, link: `${origin}/portal?ref=${code}#signup`, percent: pct, items, earned_pence: sum("earned"), paid_pence: sum("paid"),
    payout: row && row.payout_account ? { name: row.payout_name, account: acct, requested_at: row.payout_requested_at } : null };
}

export async function savePayout(env, request, s, b) {
  await ensureReferralSchema(env);
  const name = cleanText(b.name, 80), sort = String(b.sort_code || "").replace(/\D/g, ""), acc = String(b.account || "").replace(/\D/g, "");
  if (name.length < 2) return { error: "Enter the name on the bank account." };
  if (sort.length !== 6) return { error: "Sort code must be 6 digits." };
  if (acc.length !== 8) return { error: "Account number must be 8 digits." };
  const c = await env.DB.prepare("SELECT id, name FROM clients WHERE id = ?").bind(s.client_id).first();
  await codeFor(env, c);
  await env.DB.prepare("UPDATE referral_codes SET payout_name = ?, payout_sort = ?, payout_account = ?, payout_requested_at = ? WHERE client_id = ?")
    .bind(name, sort.replace(/(\d\d)(\d\d)(\d\d)/, "$1-$2-$3"), acc, nowIso(), s.client_id).run();
  await audit(env, request, s.email, "referral_payout_details", "account ****" + acc.slice(-4));
  const owed = await env.DB.prepare("SELECT COALESCE(SUM(reward_pence),0) AS p FROM referral_rewards WHERE referrer_id = ? AND status = 'earned'").bind(s.client_id).first();
  if (env.NOTIFY_EMAIL && owed.p > 0) await sendEmail(env, env.NOTIFY_EMAIL, `Referral cashback to pay: ${gbp(owed.p)}`, `${c.name} <${s.email}> added bank details for their referral cashback (${gbp(owed.p)} owed). Pay it and mark it paid in the To do tab: ${env.SITE_URL || "https://nextgenca.co.uk"}/portal-admin`);
  return { ok: true };
}
