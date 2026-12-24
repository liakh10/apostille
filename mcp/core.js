// A small, dependency-free MCP server core (JSON-RPC 2.0). Transports call handlePayload() and write what it returns.
import { TOOLS, callTool, ToolError } from "./tools.js";

export const SERVER_INFO = { name: "apostille", title: "Post-Quantum Apostille", version: "0.1.0" };
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

export const INSTRUCTIONS =
  "Post-Quantum Apostille seals AI calls: every call through its gateway gets a receipt (provider, exact model, salted hashes of the request and " +
  "the response, token usage, slot window) anchored on Solana and co-signed by witnesses. When you quote a model's answer publicly, " +
  "make the call with seal_call and attach the receipt link. When someone shows you a receipt, check it with verify_receipt. A receipt " +
  "proves what a provider's API returned for a request and model string; it never proves which weights ran, and it never says a provider lied.";

const err = (id, code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });
const ok = (id, result) => ({ jsonrpc: "2.0", id, result });

/** Tools a backend can serve: the hosted server (no gateway, no keys) lists only the read tools. */
export function toolsFor(backend) {
  const c = backend.config ?? {};
  return TOOLS.filter((t) => {
    if (t.name === "seal_call") return !!c.gateway;
    if (t.name === "register_feed") return !!c.tabToken;
    return true;
  });
}

export async function handleMessage(msg, backend) {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") return err(null, -32600, "invalid request");
  const isRequest = typeof msg.method === "string" && msg.id !== undefined && msg.id !== null;
  if (!isRequest) return null;
  const { id, method, params = {} } = msg;
  try {
    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion;
        const protocolVersion = PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0];
        return ok(id, { protocolVersion, capabilities: { tools: { listChanged: false } }, serverInfo: SERVER_INFO, instructions: INSTRUCTIONS });
      }
      case "ping":
        return ok(id, {});
      case "tools/list":
        return ok(id, { tools: toolsFor(backend) });
      case "tools/call": {
        if (!toolsFor(backend).some((t) => t.name === params.name)) return err(id, -32602, `unknown tool: ${params.name}`);
        try {
          const r = await callTool(params.name, params.arguments ?? {}, backend);
          return ok(id, { content: [{ type: "text", text: r.text }], structuredContent: r.data, isError: false });
        } catch (e) {
          const message = e instanceof ToolError || e instanceof Error ? e.message : String(e);
          return ok(id, { content: [{ type: "text", text: `Error: ${message}` }], isError: true });
        }
      }
      case "resources/list":
        return ok(id, { resources: [] });
      case "prompts/list":
        return ok(id, { prompts: [] });
      default:
        return err(id, -32601, `method not found: ${method}`);
    }
  } catch (e) {
    return err(id, -32603, "internal error");
  }
}

export const MAX_BATCH = 10;
export async function handlePayload(payload, backend) {
  if (Array.isArray(payload)) {
    if (payload.length === 0) return err(null, -32600, "empty batch");
    if (payload.length > MAX_BATCH) return err(null, -32600, `a batch holds at most ${MAX_BATCH} messages`);
    const out = (await Promise.all(payload.map((m) => handleMessage(m, backend)))).filter(Boolean);
    return out.length ? out : null;
  }
  return handleMessage(payload, backend);
}

/** Config from env. Provider keys are read here and only handed to the gateway call; never logged, never returned. */
export function configFromEnv(env = process.env) {
  return {
    gateway: env.APOSTILLE_GATEWAY || null,
    site: env.APOSTILLE_SITE || null,
    tabToken: env.APOSTILLE_TAB || null,
    programId: env.APOSTILLE_PROGRAM_ID || null,
    domain: env.APOSTILLE_DOMAIN || null,
    rpc: env.APOSTILLE_RPC || null,
    // a fee-payer keypair file: lets seal_call put the notary's reservation on chain when the gateway answers 402 tab_reserve
    payerFile: env.APOSTILLE_PAYER || null,
    maxTokens: Number(env.APOSTILLE_MCP_MAX_TOKENS || 4096),
    providerKeys: {
      anthropic: env.ANTHROPIC_API_KEY || null,
      openai: env.OPENAI_API_KEY || null,
      openrouter: env.OPENROUTER_API_KEY || null,
      xai: env.XAI_API_KEY || null,
      google: env.GEMINI_API_KEY || env.GOOGLE_API_KEY || null,
    },
  };
}

/** A backend over a deployed /v1 (HTTP). */
export function httpBackend(apiBase, config = {}, f = fetch) {
  const base = apiBase.replace(/\/+$/, "");
  return {
    config,
    fetch: f,
    async get(path, query = {}) {
      const qs = new URLSearchParams(query).toString();
      const res = await f(`${base}/${path}${qs ? `?${qs}` : ""}`, { headers: { accept: "application/json" } });
      return res.json();
    },
    async post(path, body, headers = {}) {
      const res = await f(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
      return res.json();
    },
  };
}

/** A backend over the /v1 router in-process (local log + indexer files). */
export async function localBackend(source, config = {}, f = fetch) {
  const { handleV1 } = await import("../api/v1/_core.js");
  const run = async (method, path, query, body, headers) => JSON.parse((await handleV1({ method, path: `/v1/${path}`, query, body, headers, source })).body);
  return { config, fetch: f, get: (p, q = {}) => run("GET", p, q), post: (p, b, h = {}) => run("POST", p, {}, b, h) };
}
