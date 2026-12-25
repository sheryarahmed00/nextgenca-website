// The shorter onboarding (Settings: onboarding_v2, off until switched on):
//   accept the quote and sign the conditional letter on one screen -> confirm "ready to pay" and start the ID check with one button
//   -> compliance approval -> invoice and payment -> documents -> work.
// The paid Didit check starts only after the client has confirmed they are ready to pay.
import { nowIso, audit, getSettings } from "./portal.js";

export const onboardingV2 = st => !!st && st.onboarding_v2 === "1";
// Added to every engagement letter signed before the checks are complete. Staff can change the wording in Settings.
export const DEFAULT_CONDITION = "CONDITIONAL ENGAGEMENT\nThis engagement is conditional. We cannot start work until we have completed the identity and anti-money-laundering checks that the law requires, and we have confirmed this to you. If we cannot complete the checks, this engagement does not take effect and no fee is due.";
export function withCondition(letter, st) {
  if (!onboardingV2(st)) return letter;
  const c = String(st.letter_condition || "").trim() || DEFAULT_CONDITION;
  return letter.includes(c) ? letter : letter.trimEnd() + "\n\n" + c + "\n";
}
let ready = false;
export async function ensureOnboarding(env) {
  if (ready) return;
  try { await env.DB.prepare("ALTER TABLE quotes ADD COLUMN ready_to_pay_at TEXT").run(); } catch (e) { /* already there */ }
  ready = true;
}
// What the client is asked to confirm before the ID check. null = nothing to confirm (old flow, no fee yet, or already paid).
export function readyAsk(st, q) {
  if (!onboardingV2(st) || !q || q.kind === "invite" || q.prepaid || !q.fee_pence) return null;
  return { quote: q.number, service: q.service, fee_pence: q.fee_pence, ready: !!q.ready_to_pay_at };
}
// Returns "" when the check may start, otherwise what to tell the client.
export async function confirmReady(env, request, email, q, said) {
  const ask = readyAsk(await getSettings(env), q);
  if (!ask || ask.ready) return "";
  if (!said) return "Please confirm that you are ready to pay once your ID is approved.";
  await env.DB.prepare("UPDATE quotes SET ready_to_pay_at = ? WHERE id = ? AND ready_to_pay_at IS NULL").bind(nowIso(), q.id).run();
  await audit(env, request, email, "ready_to_pay", q.number);
  return "";
}
