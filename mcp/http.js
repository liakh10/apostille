// Apostille MCP over Streamable HTTP: stateless, JSON responses (POST /mcp). Used by the hosted endpoint (api/mcp.js, read tools only)
// and by the local server below (node mcp/http.js --port 5894, binds 127.0.0.1; seal_call works when a gateway and keys are set).
import http from "node:http";
import { handlePayload } from "./core.js";

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, GET, DELETE, OPTIONS",
  "access-control-allow-headers": "content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id, authorization",
  "access-control-expose-headers": "mcp-session-id, mcp-protocol-version",
};
const MAX_BODY = 64 * 1024;
const RATE = { perMinute: Number(process.env.MCP_RATE_PER_MIN || 120), burst: Number(process.env.MCP_RATE_BURST || 40) };
const buckets = new Map();
export function setRate(r) {
  Object.assign(RATE, r);
  buckets.clear();
}
function allow(ip, now = Date.now()) {
  const b = buckets.get(ip) ?? { tokens: RATE.burst, at: now };
  b.tokens = Math.min(RATE.burst, b.tokens + ((now - b.at) / 60_000) * RATE.perMinute);
  b.at = now;
  buckets.set(ip, b);
  if (buckets.size > 5000) buckets.delete(buckets.keys().next().value);
  if (b.tokens < 1) return false;
  b.tokens -= 1;
  return true;
}
const clientIp = (req) => String(req.headers["x-real-ip"] || req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "?").split(",")[0].trim();

async function readBody(req) {
  if (req.body !== undefined && req.body !== null) return typeof req.body === "string" ? req.body : Buffer.isBuffer(req.body) ? req.body.toString("utf8") : JSON.stringify(req.body);
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > MAX_BODY) throw Object.assign(new Error("too large"), { tooLarge: true });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString("utf8");
}

const send = (res, status, body, extra = {}) => {
  res.statusCode = status;
  res.setHeader("content-type", "application/json");
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(JSON.stringify(body));
};

export async function mcpHttp(req, res, backend) {
  for (const [k, v] of Object.entries(CORS)) res.setHeader(k, v);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }
  if (req.method !== "POST") return send(res, 405, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "use POST (Streamable HTTP, stateless)" } }, { allow: "POST, OPTIONS" });
  if (!allow(clientIp(req))) return send(res, 429, { jsonrpc: "2.0", id: null, error: { code: -32000, message: "rate limited: slow down" } }, { "retry-after": "5" });
  if (Number(req.headers["content-length"] || 0) > MAX_BODY) return send(res, 413, { jsonrpc: "2.0", id: null, error: { code: -32600, message: "request too large" } });
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    return send(res, e?.tooLarge ? 413 : 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse error" } });
  }
  const out = await handlePayload(payload, backend);
  if (!out) {
    res.statusCode = 202;
    return res.end();
  }
  send(res, 200, out, { "cache-control": "no-store" });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { configFromEnv, httpBackend, localBackend } = await import("./core.js");
  const i = process.argv.indexOf("--port");
  const port = Number(i > 0 ? process.argv[i + 1] : process.env.APOSTILLE_MCP_PORT || 5894);
  const config = configFromEnv(process.env);
  const backend = process.env.APOSTILLE_API ? httpBackend(process.env.APOSTILLE_API, config) : await localBackend((await import("../api/v1/_source.js")).sourceFromEnv(process.env), config);
  http.createServer((req, res) => (new URL(req.url, "http://x").pathname === "/mcp" ? mcpHttp(req, res, backend) : send(res, 404, { error: "POST /mcp" }))).listen(port, "127.0.0.1", () => process.stderr.write(`apostille mcp on http://127.0.0.1:${port}/mcp\n`));
}
