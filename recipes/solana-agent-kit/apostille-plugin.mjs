// Apostille plugin for Solana Agent Kit v2 (`agent.use(apostille)`): two actions, both usable from the LangChain, Vercel AI and
// OpenAI tool adapters SAK builds from plugins.
//   APOSTILLE_SEAL_CALL       run one model call through the Apostille gateway; returns the answer, the receipt id and the link
//   APOSTILLE_VERIFY_RECEIPT  verify a receipt offline (leaf, promise, batch proof, signed head)
// Config on the agent: ANTHROPIC_API_KEY or OPENAI_API_KEY (your own), APOSTILLE_GATEWAY, APOSTILLE_TAB (a tab token),
// APOSTILLE_API (public /v1, optional), APOSTILLE_SITE (for receipt links), APOSTILLE_PROGRAM_ID, APOSTILLE_DOMAIN (cluster genesis hash).
import { z } from "zod";
import * as sdk from "../../sdk/dist/index.js"; // in your project: import * as sdk from "@apostille-sol/sdk"

const cfg = (agent, k) => agent?.config?.[k] ?? process.env[k];

async function sealCall(agent, { prompt, model = "claude-haiku-5-5", provider = "anthropic", max_tokens = 256 }) {
  const gateway = cfg(agent, "APOSTILLE_GATEWAY");
  if (!gateway) throw new Error("set APOSTILLE_GATEWAY");
  const tab = cfg(agent, "APOSTILLE_TAB");
  const headers = { "content-type": "application/json", ...(tab ? { "apostille-tab": tab } : {}) };
  let url, body;
  if (provider === "anthropic") {
    const key = cfg(agent, "ANTHROPIC_API_KEY");
    if (!key) throw new Error("set ANTHROPIC_API_KEY");
    Object.assign(headers, { "x-api-key": key, "anthropic-version": "2023-06-01" });
    url = `${gateway.replace(/\/+$/, "")}/anthropic/v1/messages`;
    body = { model, max_tokens, messages: [{ role: "user", content: prompt }] };
  } else {
    const key = cfg(agent, "OPENAI_API_KEY");
    if (!key) throw new Error("set OPENAI_API_KEY");
    headers.authorization = `Bearer ${key}`;
    url = `${gateway.replace(/\/+$/, "")}/openai/v1/chat/completions`;
    body = { model, max_tokens, messages: [{ role: "user", content: prompt }] };
  }
  const res = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const h = sdk.readApostilleHeaders(res.headers);
  const j = await res.json();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${j?.error?.message ?? "upstream error"}`);
  const answer = provider === "anthropic" ? j.content.filter((c) => c.type === "text").map((c) => c.text).join("") : j.choices?.[0]?.message?.content ?? "";
  const site = cfg(agent, "APOSTILLE_SITE");
  return { answer, receipt_id: h.id, salt: h.salt, link: site && h.id ? `${site.replace(/\/+$/, "")}/r/${h.id}` : null };
}

async function verifyReceipt(agent, { id }) {
  const client = new sdk.ApostilleClient({ api: cfg(agent, "APOSTILLE_API") ?? "http://127.0.0.1:5892/v1", gateway: cfg(agent, "APOSTILLE_GATEWAY"), programId: cfg(agent, "APOSTILLE_PROGRAM_ID"), domain: cfg(agent, "APOSTILLE_DOMAIN") });
  const r = await client.verify(id);
  return { valid: r.ok, level: r.level, chain_status: r.bundle.status ?? null, claimed_grade: r.claimed_grade, failed: r.checks.filter((c) => !c.ok).map((c) => c.name) };
}

const sealAction = {
  name: "APOSTILLE_SEAL_CALL",
  similes: ["sealed ai call", "notarize an answer", "ask a model with a receipt", "apostille"],
  description: "Ask a model through the Apostille gateway and get the answer with a receipt anchored on Solana. Use it for any answer you will post or act on.",
  examples: [[{ input: { prompt: "Summarize today's top Solana news in one line" }, output: { status: "success", answer: "…", receipt_id: "…" }, explanation: "A sealed model answer with its receipt id" }]],
  schema: z.object({
    prompt: z.string().min(1).max(32000),
    model: z.string().max(64).optional(),
    provider: z.enum(["anthropic", "openai"]).optional(),
    max_tokens: z.number().int().min(1).max(4096).optional(),
  }),
  handler: async (agent, input) => {
    try {
      return { status: "success", ...(await sealCall(agent, input)) };
    } catch (e) {
      return { status: "error", message: e.message };
    }
  },
};

const verifyAction = {
  name: "APOSTILLE_VERIFY_RECEIPT",
  similes: ["verify a receipt", "check an apostille", "is this ai answer sealed"],
  description: "Verify an Apostille receipt id: the notary's signature, the Merkle proof into the batch root and the chain status.",
  examples: [[{ input: { id: "7xKXtg2CW87d97TXJSDpbD5jBkheTqA8" }, output: { status: "success", valid: true, level: "included" }, explanation: "A valid receipt inside a signed batch" }]],
  schema: z.object({ id: z.string().min(1).max(128) }),
  handler: async (agent, input) => {
    try {
      return { status: "success", ...(await verifyReceipt(agent, input)) };
    } catch (e) {
      return { status: "error", message: e.message };
    }
  },
};

/** Solana Agent Kit v2 Plugin: { name, methods, actions, initialize }. */
const apostille = {
  name: "apostille",
  methods: { sealCall, verifyReceipt },
  actions: [sealAction, verifyAction],
  initialize(agent) {
    for (const [k, fn] of Object.entries(this.methods)) this.methods[k] = (...args) => fn(agent, ...args);
  },
};
export default apostille;
