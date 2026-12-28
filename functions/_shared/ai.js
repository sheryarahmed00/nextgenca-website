// AI help for staff only (Cloudflare Workers AI, free daily allowance). Nothing here ever sends anything or is
// shown to a client: it returns a DRAFT that a staff member reads, edits and sends themselves.
// There is no price list: every client's fee is set by hand, for that client.
// Needs the "AI" Workers AI binding on the Pages project (Settings → Bindings). Without it aiReady() is false.
const MODELS = ["@cf/google/gemma-4-26b-a4b-it", "@cf/zai-org/glm-4.7-flash", "@cf/meta/llama-3.3-70b-instruct-fp8-fast", "@cf/meta/llama-3.1-8b-instruct"]; // both on the Workers Free plan
export const aiReady = env => !!(env.AI || env.AI_TEST_URL);

export async function aiRun(env, system, user) {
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

// Reading a picture. Only models that can see.
const SEE = ["@cf/google/gemma-4-26b-a4b-it", "@cf/mistralai/mistral-small-3.1-24b-instruct"];
export async function aiSee(env, system, user, image) {
  if (env.AI_TEST_URL) { const r = await fetch(env.AI_TEST_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ system, user, image }) }); return (await r.json()).response; }
  let last; const messages = [{ role: "system", content: system }, { role: "user", content: [{ type: "text", text: user }, { type: "image_url", image_url: { url: image } }] }];
  for (const model of SEE) for (const extra of [{ chat_template_kwargs: { enable_thinking: false } }, {}]) {
    try {
      const r = await env.AI.run(model, { messages, max_tokens: 1800, temperature: 0, ...extra }), text = typeof r === "string" ? r : r.response || (r.choices && r.choices[0] && r.choices[0].message && r.choices[0].message.content) || "";
      if (String(text).trim()) return String(text); last = new Error(model + ": empty answer");
    } catch (e) { last = new Error(model + ": " + (e && e.message || e)); console.log("ai picture failed", last.message); }
  }
  throw last || new Error("The AI gave no answer.");
}

// A client must never get a price from the AI: any sentence with an amount is taken out of the draft.
function stripPrices(text) {
  const out = text.split(/\n/).map(line => line.split(/(?<=[.!?])\s+/).filter(sn => !/£\s?\d|\b\d+\s?(gbp|pounds)\b/i.test(sn)).join(" ")).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return out;
}

// conversation: [{ who: "Client" | "NextGen", text }], oldest first. Returns { draft, removedPrice }
export async function suggestReply(env, { name, context, conversation, signature }) {
  const first = String(name || "").trim().split(/\s+/)[0] || "there";
  const convo = conversation.slice(-12).map(m => m.who + ": " + String(m.text || "").replace(/\s+/g, " ").slice(0, 700)).join("\n");
  const system = `You help the staff of NextGen Chartered Accountant, a UK accountancy practice, by drafting a reply that a staff member will check, edit and send themselves.
Rules for the draft:
- Plain, warm, professional British English. Short: 2 to 6 sentences. Start with "Hi ${first}," and end with "Kind regards,".
- NEVER state a price, a fee, an amount of money or a discount. If the client asks about cost, say we will send them a fixed-fee quote.
- Do not give tax or legal advice or figures. For a technical question, say we will check their details and confirm.
- Do not promise dates. Do not invent facts that are not in the conversation or the context.
Output exactly:
DRAFT:
<the reply>`;
  const raw = await aiRun(env, system, `Context: ${context || "none"}\n\nConversation (oldest first):\n${convo || "(no messages yet)"}\n\nWrite the draft reply to the client's last message.`);
  const m = String(raw).match(/DRAFT:\s*([\s\S]*?)(?:\n\s*SERVICES:\s*(.*))?$/i);
  let draft = (m ? m[1] : String(raw)).replace(/^\s*DRAFT:\s*/i, "").trim();
  const clean = stripPrices(draft);
  const removedPrice = clean !== draft;
  draft = clean.replace(/\n*Kind regards,?[\s\S]*$/i, "").trim() + "\n\nKind regards,\n" + (signature || "NextGen Chartered Accountant");
  return { draft, removedPrice };
}
