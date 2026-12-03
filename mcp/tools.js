// The Apostille MCP tools (CONTRACT §10). Reads go through a backend that speaks /v1 (in-process router or a deployed API);
// seal_call goes through the gateway with the caller's own provider key, which this process reads from its env and never echoes.
import fs from "node:fs";
import * as sdk from "../sdk/dist/index.js";

export class ToolError extends Error {}

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true };
const ID = { type: "string", minLength: 1, maxLength: 128, description: "the Apostille-Id from the response header, or the 64-hex leaf" };

export const TOOLS = [
  {
    name: "verify_receipt",
    title: "Verify an AI-call receipt",
    description:
      "Verify an Apostille receipt: fetches the receipt bundle by id (or takes a bundle you pass), then checks it locally: the leaf hash, the notary's " +
      "promise signature, the Merkle proof into the batch root, the notary's signed head, and, if you pass salt + request/response, that the content " +
      "matches the salted commits. Then reports the chain status (promised, batched, witnessed, faulted). A receipt proves what a provider's API " +
      "endpoint returned for a request and model string in a slot window; it does not prove which weights ran.",
    inputSchema: {
      type: "object",
      properties: {
        id: ID,
        bundle: { type: "object", description: "or: a full receipt bundle (apostille-bundle-1) to verify without fetching" },
        salt: { type: "string", pattern: "^[0-9a-fA-F]{64}$", description: "the per-call salt (Apostille-Salt header) to check content" },
        request: { description: "the canonical request object (CONTRACT §4) to check against request_commit" },
        response: { description: "the canonical response object to check against response_commit" },
      },
      additionalProperties: false,
    },
    annotations: { title: "Verify an AI-call receipt", ...READ_ONLY },
  },
  {
    name: "get_receipt",
    title: "Get a receipt",
    description: "The receipt of one sealed AI call: provider, exact model requested and reported, token usage, slot window, grade, status, batch and witnesses, and the public receipt page link.",
    inputSchema: { type: "object", properties: { id: ID }, required: ["id"], additionalProperties: false },
    annotations: { title: "Get a receipt", ...READ_ONLY },
  },
  {
    name: "seal_call",
    title: "Make a sealed AI call",
    description:
      "Run one model call through the Apostille gateway with the provider key configured on this MCP server, and return the answer with its receipt id, " +
      "the receipt page link and the salt. Use it when an answer will be quoted publicly: attach the receipt link to the claim. Costs one provider call plus the Apostille fee on the configured tab.",
    inputSchema: {
      type: "object",
      properties: {
        provider: { type: "string", enum: ["anthropic", "openai", "openrouter", "xai", "google"], default: "anthropic" },
        model: { type: "string", minLength: 1, maxLength: 64, description: "exact model id, e.g. claude-haiku-5-5" },
        prompt: { type: "string", minLength: 1, maxLength: 32000 },
        system: { type: "string", maxLength: 8000 },
        max_tokens: { type: "integer", minimum: 1, maximum: 4096, default: 512 },
        publish: { type: "boolean", default: false, description: "publish the plaintext to the public Register (opt-in)" },
      },
      required: ["model", "prompt"],
      additionalProperties: false,
    },
    annotations: { title: "Make a sealed AI call", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
  },
  {
    name: "my_tab",
    title: "My tab",
    description: "The payment tab this server is configured with (or any tab address): deposit, settled fees, remaining balance, what each notary holds reserved, daily cap, holder exemption, calls in the log.",
    inputSchema: { type: "object", properties: { tab: { type: "string", description: "tab address (base58); default: the configured tab token's tab" } }, additionalProperties: false },
    annotations: { title: "My tab", ...READ_ONLY },
  },
  {
    name: "register_feed",
    title: "Register a sealed feed",
    description: "List this agent or app on the public sealed-agents wall under its tab (proved by the configured tab token). Registering again updates the entry.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1, maxLength: 48 }, url: { type: "string", maxLength: 200, description: "https link to the feed (an X profile, a site)" } },
      required: ["name"],
      additionalProperties: false,
    },
    annotations: { title: "Register a sealed feed", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  },
  {
    name: "get_stats",
    title: "Apostille counters",
    description: "Live counters: calls sealed (paid, exempt), tokens sealed, batches, witnesses, the Fidelity Fund (unclaimed), programs that called verify, tabs open.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Apostille counters", ...READ_ONLY },
  },
  {
    name: "model_census",
    title: "Model census",
    description: "Which exact model versions answered through Apostille, by provider, over a day, a week or all time (counted from receipts).",
    inputSchema: { type: "object", properties: { window: { type: "string", enum: ["day", "week", "all"], default: "day" }, provider: { type: "string" } }, additionalProperties: false },
    annotations: { title: "Model census", ...READ_ONLY },
  },
];

const fmt = (n) => Number(n).toLocaleString("en-US");
const sol = (lamports) => `${(Number(lamports) / 1e9).toLocaleString("en-US", { maximumFractionDigits: 9 })} SOL`;

function receiptLine(v, site) {
  const r = v.receipt;
  const batch = v.batch?.slot ? `batch ${v.batch.seq} on chain at slot ${v.batch.slot}, ${v.batch.cosigns?.length ?? 0}/${v.batch.quorum} witness cosigns` : `promised for batch ${r.batch_seq}, index ${r.leaf_index}`;
  return `${v.provider} ${r.model_requested} → reported ${r.model_reported}; ${fmt(r.usage_in)} in / ${fmt(r.usage_out)} out tokens; after slot ${r.after_slot}; ${batch}; status ${v.status}; claimed grade ${v.grade}${site ? `; page ${site}/r/${v.id}` : ""}`;
}

async function getBundle(backend, id) {
  const v = await backend.get(`receipts/${encodeURIComponent(id)}`);
  if (v?.error) throw new ToolError(v.error.message ?? "receipt not found");
  return v;
}

/**
 * @param {string} name
 * @param {object} args
 * @param {{ get(path, query?): Promise<any>, post(path, body, headers): Promise<any>, config: object, fetch?: typeof fetch }} backend
 */
export async function callTool(name, args = {}, backend) {
  const cfg = backend.config ?? {};
  switch (name) {
    case "verify_receipt": {
      if (!args.id && !args.bundle) throw new ToolError("pass an id or a bundle");
      const bundle = args.bundle ?? (await getBundle(backend, args.id));
      const reveal = args.salt ? { salt: args.salt, request: args.request, response: args.response } : undefined;
      // pin the batch root to the indexer's on-chain copy when the API reports the batch on chain
      // with an RPC configured, the chain pins the root and supplies the registered grade; otherwise offline checks only
      const v = cfg.rpc
        ? await sdk.verifyOnChain(bundle, { rpc: sdk.httpRpc(cfg.rpc), programId: cfg.programId ?? bundle.program_id ?? undefined, domain: cfg.domain ?? undefined, reveal })
        : await sdk.verifyBundle(bundle, { programId: cfg.programId ?? bundle.program_id ?? undefined, domain: cfg.domain ?? bundle.domain ?? undefined, reveal });
      const failed = v.checks.filter((c) => !c.ok).map((c) => c.name);
      const levelText = { promised: "signed by the notary (promise), not yet in a verified batch", included: "inside a batch root the notary signed", epoch: "inside an epoch root", invalid: "INVALID" }[v.level];
      const text = v.ok
        ? `VALID: ${levelText}. Chain status: ${bundle.status ?? "unknown"}. ${v.chain ? `Registered grade ${v.chain.registered_grade}, notary #${v.chain.notary_index} ${v.chain.notary_status}, ${v.chain.cosigns ?? 0} witness cosigns on chain (bonds ${Number(v.chain.signers_bond ?? 0) / 1e9} SOL).` : `Grade claimed ${v.claimed_grade} (registered grade is read from chain on the receipt page).`} ${v.checks.length} checks passed${reveal ? ", content matches the commits" : ""}.`
        : `INVALID: failed ${failed.join(", ")}.`;
      return { text, data: { ok: v.ok, level: v.level, status: bundle.status ?? null, grade: v.grade, claimed_grade: v.claimed_grade, chain: v.chain ?? null, checks: v.checks, summary: v.summary, id: bundle.id ?? args.id ?? null } };
    }
    case "get_receipt": {
      const v = await getBundle(backend, args.id);
      return { text: receiptLine(v, cfg.site), data: { ...v, page: cfg.site ? `${cfg.site}/r/${v.id}` : null } };
    }
    case "seal_call":
      return sealCall(args, backend);
    case "my_tab": {
      let tab = args.tab;
      if (!tab && cfg.tabToken) tab = sdk.parseTabToken(cfg.tabToken).tab;
      if (!tab) throw new ToolError("no tab: pass a tab address or set APOSTILLE_TAB on this server");
      if (!sdk.isAddress(tab)) throw new ToolError("a tab address is base58, 32 bytes");
      const t = await backend.get(`tabs/${tab}`);
      if (t?.error) throw new ToolError(t.error.message);
      const res = t.reserves?.meters?.length ? `; reserved by notaries: ${t.reserves.meters.map((m) => `#${m.notary_index} holds ${sol(m.unspent)}`).join(", ")}, not reserved ${sol(t.reserves.unreserved)}` : "";
      const text = `Tab ${tab}: ${t.closed ? "closed" : "open"}; deposit ${sol(t.deposit)}, settled ${sol(t.settled)}, remaining ${sol(t.remaining_lamports ?? 0)}${res}; daily cap ${sol(t.daily_cap)}; ${fmt(t.calls_logged)} calls in the log${Number(t.exempt_until_slot) > 0 ? `; holder-exempt until slot ${t.exempt_until_slot}` : ""}.`;
      return { text, data: t };
    }
    case "register_feed": {
      if (!cfg.tabToken) throw new ToolError("set APOSTILLE_TAB (a tab token) on this server to register a feed");
      const r = await backend.post("feeds", { name: args.name, url: args.url }, { "apostille-tab": cfg.tabToken });
      if (r?.error) throw new ToolError(r.error.message);
      return { text: `Registered "${r.name}" for tab ${r.tab}.`, data: r };
    }
    case "get_stats": {
      const s = await backend.get("stats");
      const text = `${fmt(s.calls_paid)} paid + ${fmt(s.calls_exempt)} exempt calls sealed; ${fmt(s.tokens_in + s.tokens_out)} tokens; ${fmt(s.batches)} batches; ${s.witnesses_active} witnesses; Fidelity Fund ${sol(s.fidelity_lamports)} unclaimed; ${s.verify_programs} programs called verify; ${s.tabs_open} tabs open; slot ${s.slot}.`;
      return { text, data: s };
    }
    case "model_census": {
      const c = await backend.get("census", { window: args.window ?? "day", ...(args.provider ? { provider: args.provider } : {}) });
      if (c?.error) throw new ToolError(c.error.message);
      const text = c.rows.length ? c.rows.slice(0, 20).map((r) => `${r.provider} ${r.model_reported}: ${fmt(r.calls)} calls`).join("\n") : "No sealed calls in this window.";
      return { text, data: c };
    }
  }
  throw new ToolError(`unknown tool ${name}`);
}

function readKeyFile(file) {
  const raw = fs.readFileSync(file, "utf8").trim();
  const bytes = raw.startsWith("[") ? Uint8Array.from(JSON.parse(raw)) : sdk.fromHex(raw);
  if (bytes.length !== 32 && bytes.length !== 64) throw new ToolError("APOSTILLE_PAYER: expected a Solana keypair file (64 bytes) or a 32-byte seed in hex");
  return bytes;
}

const KEY_ENV = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", openrouter: "OPENROUTER_API_KEY", xai: "XAI_API_KEY", google: "GEMINI_API_KEY" };

async function sealCall(args, backend) {
  const cfg = backend.config ?? {};
  const f = backend.fetch ?? fetch;
  if (!cfg.gateway) throw new ToolError("seal_call needs APOSTILLE_GATEWAY on this server (the hosted MCP never holds provider keys)");
  const provider = args.provider ?? "anthropic";
  const key = cfg.providerKeys?.[provider];
  if (!key) throw new ToolError(`seal_call: set ${KEY_ENV[provider]} on this MCP server (your own key; it passes through the gateway and is never stored)`);
  const maxTokens = Math.min(args.max_tokens ?? 512, cfg.maxTokens ?? 4096);
  const g = cfg.gateway.replace(/\/+$/, "");
  const headers = { "content-type": "application/json" };
  if (cfg.tabToken) headers["apostille-tab"] = cfg.tabToken;
  if (args.publish) headers["apostille-publish"] = "1";
  let url, body;
  if (provider === "anthropic") {
    url = `${g}/anthropic/v1/messages`;
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
    body = { model: args.model, max_tokens: maxTokens, messages: [{ role: "user", content: args.prompt }], ...(args.system ? { system: args.system } : {}) };
  } else {
    const route = { openai: "/openai/v1", openrouter: "/openrouter/v1", xai: "/xai/v1", google: "/google/v1beta/openai" }[provider];
    url = `${g}${route}/chat/completions`;
    headers.authorization = `Bearer ${key}`;
    body = { model: args.model, max_tokens: maxTokens, messages: [...(args.system ? [{ role: "system", content: args.system }] : []), { role: "user", content: args.prompt }] };
  }
  // the gateway's refusals (it refuses before anything goes to the provider): a fresh or topped-up tab answers 402 tab_reserve
  // (fetch the notary's signed reservation, send it with the fee payer, repeat once); a 503 "repeat later" waits Retry-After once
  // when that is short; a used-up daily cap is never repeated
  const canReserve = cfg.tabToken && cfg.domain && (cfg.send || (cfg.payerFile && cfg.rpc));
  const send = canReserve ? cfg.send ?? sdk.payerSender({ rpc: sdk.httpRpc(cfg.rpc, f), payerSecretKey: readKeyFile(cfg.payerFile) }) : undefined;
  const call = cfg.tabToken && cfg.domain
    ? sdk.reservingFetch({ gateway: g, tabToken: cfg.tabToken, domain: cfg.domain, programId: cfg.programId ?? undefined, send, fetch: f, maxRetries: 1, maxRetryWaitMs: cfg.maxRetryWaitMs ?? 30_000, sleep: cfg.sleep })
    : f;
  let res;
  try {
    res = await call(url, { method: "POST", headers, body: JSON.stringify(body) });
  } catch (e) {
    if (canReserve && !(e instanceof TypeError)) throw new ToolError(`reserve failed: ${e.message}`);
    throw new ToolError(`gateway unreachable: ${e?.cause?.code ?? e.message}`);
  }
  const refusal = sdk.gatewayRefusal(res);
  if (refusal) {
    const say = {
      reserve: canReserve
        ? "the tab's reservation for this notary could not be placed (HTTP 402 tab_reserve after one reserve round): check the tab's free deposit"
        : "HTTP 402 tab_reserve: this notary holds no reservation on the tab yet. Run `npx github:liakh10/apostille tab reserve --payer <keypair> --rpc <url>` once after opening or topping up the tab, or set APOSTILLE_PAYER, APOSTILLE_RPC and APOSTILLE_DOMAIN on this server so it does it itself",
      retry: `HTTP 503 ${refusal.code}: the gateway is not sealing calls right now (${refusal.code === "posting_lag" ? "its batches are behind on chain" : "its notary is not active on chain or its status cannot be read"}). Nothing was sent to the provider. Try again in about ${Math.ceil((refusal.retryAfterMs ?? 0) / 1000)} seconds`,
      wait_day: "HTTP 402 tab_daily_cap: the tab's daily cap is used up. Do not repeat the call today: it clears on the next day (216,000 slots), or the tab owner raises the cap",
      top_up: "HTTP 402 tab_empty: the tab's deposit is used up or held by other notaries. Top up the tab, then reserve again",
      settle: "HTTP 402 unsettled: the tab has too many unsettled calls. They settle on chain shortly (the settler does it); try again after that",
    }[refusal.action];
    if (say) throw new ToolError(say);
  }
  const h = sdk.readApostilleHeaders(res.headers);
  const text = await res.text();
  let j = null;
  try {
    j = JSON.parse(text);
  } catch {}
  if (!res.ok) {
    const msg = j?.error?.message ?? j?.error ?? text.slice(0, 300);
    throw new ToolError(`HTTP ${res.status} from ${provider} via the gateway${h.id ? ` (receipt ${h.id} records the error)` : ""}: ${typeof msg === "string" ? msg : JSON.stringify(msg)}`.replaceAll(key, "[key]"));
  }
  const answer = provider === "anthropic" ? (j?.content ?? []).filter((c) => c.type === "text").map((c) => c.text).join("") : j?.choices?.[0]?.message?.content ?? "";
  const page = h.id && cfg.site ? `${cfg.site.replace(/\/+$/, "")}/r/${h.id}` : h.receiptUrl;
  return {
    text: `${answer}\n\n---\nSealed by Apostille: receipt ${h.id ?? "(no id: was the call passthrough?)"}${page ? ` · ${page}` : ""}${h.salt ? ` · salt ${h.salt} (keep it to prove the content later)` : ""}`,
    data: { answer, id: h.id, page, salt: h.salt, model: j?.model ?? null, usage: j?.usage ?? null, provider },
  };
}
