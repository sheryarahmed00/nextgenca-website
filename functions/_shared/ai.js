// AI help for staff only (Cloudflare Workers AI, free daily allowance). Nothing here ever sends anything or is
// shown to a client: it returns a DRAFT and a price suggestion that a staff member reads, edits and sends themselves.
// Needs the "AI" Workers AI binding on the Pages project (Settings → Bindings). Without it aiReady() is false.
const MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/zai-org/glm-4.7-flash", "@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-3.1-8b-instruct"]; // both on the Workers Free plan
export const aiReady = env => !!(env.AI || env.AI_TEST_URL);

// Close price / lowest / monthly, from the rate schedule (Dec 2026). Prices come from this table, never from the model.
export const RATE_CARD = {
  ltd_package: ["Ltd package: accounts + CT600 + director's tax return + confirmation statement", "£549 a year", "£449", "£46/mo"],
  ltd_small: ["Ltd accounts + CT600 – small (no VAT, under £90k)", "£399", "£299", "£35/mo"],
  ltd_medium: ["Ltd accounts + CT600 – medium (VAT registered or £90k–£250k)", "£599", "£449", "£50/mo"],
  ltd_large: ["Ltd accounts + CT600 – larger or messy books", "£899+", "£699", "£75/mo"],
  contractor_monthly: ["Contractor / one-person Ltd, all-in monthly", "£79 a month", "£65/mo", "£79/mo"],
  dormant: ["Dormant company accounts", "£99", "£69", ""],
  strike_off: ["Never-traded company: final accounts + strike-off (DS01)", "£149 + fee", "£99", ""],
  confirmation_statement: ["Confirmation statement", "£39 + fee", "£29", ""],
  sa_simple: ["Self Assessment – employed, pension or one simple income", "£129", "£99", ""],
  sa_sole_trader: ["Self Assessment – sole trader", "£199", "£149", "£17/mo"],
  sa_director: ["Self Assessment – company director", "£149", "£99", ""],
  sa_landlord: ["Self Assessment – landlord (one property, +£50 each extra)", "£199", "£149", ""],
  sa_foreign_cgt: ["Self Assessment with foreign income or capital gains", "£299", "£199", ""],
  vat_registration: ["VAT registration", "£79", "£49", ""],
  vat_return: ["VAT return", "£99 a quarter", "£75/qtr", ""],
  payroll_director: ["Director-only payroll", "£15 a month", "£10/mo", ""],
  payroll_staff: ["Staff payroll, up to 5 employees", "£39 a month", "£25/mo", ""],
  bookkeeping: ["Monthly bookkeeping", "£79 a month", "£49/mo", ""],
  formation_uk: ["Company formation (UK resident)", "£79 + fee", "£49", ""],
  formation_nonresident: ["UK company formation for non-residents", "£249 + fee", "£179", ""],
  accountant_letter: ["Accountant's letter (mortgage, visa)", "£150", "£99", ""],
  partnership: ["Partnership accounts + return", "£449", "£349", ""],
};

async function run(env, system, user) {
  if (env.AI_TEST_URL) { // dev only
    const r = await fetch(env.AI_TEST_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ system, user }) });
    return (await r.json()).response;
  }
  let last;
  for (const model of [env.AI_MODEL, ...MODELS].filter(Boolean)) {
    try {
      const r = await env.AI.run(model, { messages: [{ role: "system", content: system }, { role: "user", content: user }], max_tokens: 500, temperature: 0.3 });
      const text = typeof r === "string" ? r : r.response || (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content) || "";
      if (String(text).trim()) return String(text);
    } catch (e) { last = new Error(model + ": " + (e && e.message || e)); console.log("ai model failed", String(last.message)); }
  }
  throw last || new Error("The AI gave no answer.");
}

// A client must never get a price from the AI: any sentence with an amount is taken out of the draft.
function stripPrices(text) {
  const out = text.split(/\n/).map(line => line.split(/(?<=[.!?])\s+/).filter(sn => !/£\s?\d|\b\d+\s?(gbp|pounds)\b/i.test(sn)).join(" ")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return out;
}

// conversation: [{ who: "Client" | "NextGen", text }], oldest first. Returns { draft, prices: [{ label, quote, lowest, monthly }], removedPrice }
export async function suggestReply(env, { name, context, conversation, signature }) {
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const convo = conversation.slice(-12).map(m => m.who + ": " + String(m.text || "").replace(/\s+/g, " ").slice(0, 700)).join("\n");
  const system = `You help the staff of NextGen Chartered Accountant, a UK accountancy practice, by drafting a reply that a staff member will check, edit and send themselves.
Rules for the draft:
- Plain, warm, professional British English. Short: 2 to 6 sentences. Start with "Hi ${first}," and end with "Kind regards,".
- NEVER state a price, a fee, an amount of money or a discount. If the client asks about cost, say we will send them a fixed-fee quote.
- Do not give tax or legal advice or figures. For a technical question, say we will check their details and confirm.
- Do not promise dates. Do not invent facts that are not in the conversation or the context.
After the draft, on a new line, write "SERVICES:" and then the keys (comma separated, at most 3, or "none") of the services from this list that the client seems to need:
${Object.entries(RATE_CARD).map(([k, v]) => k + " = " + v[0]).join("\n")}
Output exactly:
DRAFT:
<the reply>
SERVICES: <keys or none>`;
  const raw = await run(env, system, `Context: ${context || "none"}\n\nConversation (oldest first):\n${convo || "(no messages yet)"}\n\nWrite the draft reply to the client's last message.`);
  const m = String(raw).match(/DRAFT:\s*([\s\S]*?)(?:\n\s*SERVICES:\s*(.*))?$/i);
  let draft = (m ? m[1] : String(raw)).replace(/^\s*DRAFT:\s*/i, "").trim();
  const keys = ((m && m[2]) || "").toLowerCase().split(/[^a-z_]+/).filter(k => RATE_CARD[k]).slice(0, 3);
  const clean = stripPrices(draft);
  const removedPrice = clean !== draft;
  draft = clean.replace(/\n*Kind regards,?[\s\S]*$/i, "").trim() + "\n\nKind regards,\n" + (signature || "NextGen Chartered Accountant");
  return { draft, prices: keys.map(k => ({ label: RATE_CARD[k][0], quote: RATE_CARD[k][1], lowest: RATE_CARD[k][2], monthly: RATE_CARD[k][3] })), removedPrice };
}
