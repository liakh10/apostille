// MCP handshake and tools with the official client (@modelcontextprotocol/sdk) over stdio and Streamable HTTP,
// against a local world (log + indexer files) and a stand-in gateway for seal_call.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as sdk from "../../sdk/dist/index.js";
import { makeWorld, startApi, PROGRAM_ID, DOMAIN } from "../../api/v1/_test/fixtures.mjs";
import { mcpHttp, setRate } from "../http.js";
import { localBackend, handleMessage, configFromEnv } from "../core.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const FAKE_KEY = "sk-ant-test-" + "x".repeat(24);
let w, api, gw, httpServer, mcpUrl, readOnlyUrl, readOnlyServer, gatewaySaw = [];

before(async () => {
  setRate({ perMinute: 100000, burst: 100000 });
  w = await makeWorld();
  api = await startApi(w);
  // stand-in gateway: answers like Anthropic, adds the Apostille headers, refuses a wrong key
  gw = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    gatewaySaw.push({ url: req.url, headers: req.headers, body: JSON.parse(body) });
    if (req.headers["x-api-key"] !== FAKE_KEY && req.headers.authorization !== `Bearer ${FAKE_KEY}`) {
      res.writeHead(401, { "content-type": "application/json", "apostille-id": w.ids[7] });
      return res.end(JSON.stringify({ type: "error", error: { type: "authentication_error", message: `invalid x-api-key ${req.headers["x-api-key"]}` } }));
    }
    res.writeHead(200, { "content-type": "application/json", "apostille-id": w.ids[0], "apostille-salt": "ab".repeat(32) });
    res.end(JSON.stringify({ id: "msg_1", model: "claude-haiku-5-5-20261101", content: [{ type: "text", text: "Yes, 7 is prime." }], usage: { input_tokens: 9, output_tokens: 6 } }));
  });
  await new Promise((r) => gw.listen(0, "127.0.0.1", r));
  const config = { gateway: `http://127.0.0.1:${gw.address().port}`, site: "https://apostille.test", tabToken: await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab: w.tab, expiresSlot: 99999, sessionSecretKey: w.session.seed }), providerKeys: { anthropic: FAKE_KEY, openai: FAKE_KEY } };
  const backend = await localBackend(w.source, config);
  httpServer = http.createServer((req, res) => mcpHttp(req, res, backend));
  await new Promise((r) => httpServer.listen(0, "127.0.0.1", r));
  mcpUrl = new URL(`http://127.0.0.1:${httpServer.address().port}/mcp`);
  const ro = await localBackend(w.source, { site: "https://apostille.test" });
  readOnlyServer = http.createServer((req, res) => mcpHttp(req, res, ro));
  await new Promise((r) => readOnlyServer.listen(0, "127.0.0.1", r));
  readOnlyUrl = new URL(`http://127.0.0.1:${readOnlyServer.address().port}/mcp`);
});
after(async () => {
  for (const s of [httpServer, readOnlyServer, gw]) await new Promise((r) => s.close(r));
  await api.close();
  w.cleanup();
});

async function exercise(client, label, { full = true } = {}) {
  assert.equal(client.getServerVersion().name, "apostille", label);
  assert.match(client.getInstructions(), /never proves which weights ran/);
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  const expected = full ? ["get_receipt", "get_stats", "model_census", "my_tab", "register_feed", "seal_call", "verify_receipt"] : ["get_receipt", "get_stats", "model_census", "my_tab", "verify_receipt"];
  assert.deepEqual(names, expected, label);

  let r = await client.callTool({ name: "verify_receipt", arguments: { id: w.ids[1] } });
  assert.equal(r.isError, false, label);
  assert.match(r.content[0].text, /^VALID: inside a batch root the notary signed\. Chain status: witnessed/);
  assert.equal(r.structuredContent.level, "included");

  r = await client.callTool({ name: "verify_receipt", arguments: { id: w.ids[2], ...w.reveals[w.ids[2]] } });
  assert.match(r.content[0].text, /content matches the commits/);
  r = await client.callTool({ name: "verify_receipt", arguments: { id: w.ids[2], ...w.reveals[w.ids[3]] } });
  assert.match(r.content[0].text, /^INVALID: failed request matches request_commit, response matches response_commit/);

  const bundle = (await client.callTool({ name: "get_receipt", arguments: { id: w.ids[4] } })).structuredContent;
  assert.equal(bundle.page, `https://apostille.test/r/${w.ids[4]}`);
  bundle.receipt.usage_out += 1;
  r = await client.callTool({ name: "verify_receipt", arguments: { bundle } });
  assert.match(r.content[0].text, /^INVALID/);

  r = await client.callTool({ name: "get_receipt", arguments: { id: w.ids[6] } });
  assert.match(r.content[0].text, /promised for batch 1, index 1; status promised/);
  r = await client.callTool({ name: "get_receipt", arguments: { id: "nope" } });
  assert.equal(r.isError, true);

  r = await client.callTool({ name: "my_tab", arguments: { tab: w.tab } });
  assert.match(r.content[0].text, /remaining 0\.00085 SOL; reserved by notaries: #0 holds 0\.00025 SOL, not reserved 0\.0006 SOL/);
  r = await client.callTool({ name: "get_stats", arguments: {} });
  assert.match(r.content[0].text, /^7 paid \+ 1 exempt calls sealed/);
  r = await client.callTool({ name: "model_census", arguments: { window: "all" } });
  assert.match(r.content[0].text, /anthropic claude-haiku-5-5-20261101: \d+ calls/);
  if (!full) {
    await assert.rejects(client.callTool({ name: "seal_call", arguments: { model: "m", prompt: "p" } }), /unknown tool/);
    return;
  }
  gatewaySaw = [];
  r = await client.callTool({ name: "seal_call", arguments: { model: "claude-haiku-5-5", prompt: "Is 7 prime?", max_tokens: 50 } });
  assert.equal(r.isError, false, r.content[0].text);
  assert.match(r.content[0].text, /^Yes, 7 is prime\.\n\n---\nSealed by Apostille: receipt /);
  assert.equal(r.structuredContent.id, w.ids[0]);
  assert.equal(r.structuredContent.page, `https://apostille.test/r/${w.ids[0]}`);
  assert.equal(gatewaySaw[0].url, "/anthropic/v1/messages");
  assert.ok(gatewaySaw[0].headers["apostille-tab"]);
  assert.equal(gatewaySaw[0].body.max_tokens, 50);
  assert.ok(!JSON.stringify(r).includes(FAKE_KEY), "the provider key never comes back");
  r = await client.callTool({ name: "seal_call", arguments: { provider: "openai", model: "gpt-6-mini", prompt: "hi", system: "be brief" } });
  assert.equal(gatewaySaw[1].url, "/openai/v1/chat/completions");
  assert.equal(gatewaySaw[1].body.messages[0].role, "system");
  r = await client.callTool({ name: "seal_call", arguments: { provider: "xai", model: "grok", prompt: "hi" } });
  assert.match(r.content[0].text, /set XAI_API_KEY/);
  r = await client.callTool({ name: "register_feed", arguments: { name: `Agent ${label}`, url: "https://example.org" } });
  assert.equal(r.isError, false, r.content[0].text);
  assert.match(r.content[0].text, /^Registered "Agent/);
  r = await client.callTool({ name: "my_tab", arguments: {} });
  assert.match(r.content[0].text, new RegExp(`^Tab ${w.tab}`));
}

test("Streamable HTTP: the official client lists and calls every tool", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(mcpUrl));
  await exercise(client, "http");
  await client.close();
});

test("hosted mode (no gateway, no tab) lists only read tools", async () => {
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StreamableHTTPClientTransport(readOnlyUrl));
  await exercise(client, "hosted", { full: false });
  await client.close();
});

test("stdio: the official client against the real binary over a deployed /v1", async () => {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.join(here, "..", "stdio.js")],
    env: { PATH: process.env.PATH, APOSTILLE_PQ_PUB: process.env.APOSTILLE_PQ_PUB, APOSTILLE_API: api.url, APOSTILLE_GATEWAY: `http://127.0.0.1:${gw.address().port}`, APOSTILLE_SITE: "https://apostille.test", APOSTILLE_TAB: await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab: w.tab, expiresSlot: 99999, sessionSecretKey: w.session.seed }), ANTHROPIC_API_KEY: FAKE_KEY, OPENAI_API_KEY: FAKE_KEY },
    stderr: "pipe",
  });
  const client = new Client({ name: "test", version: "1" });
  await client.connect(transport);
  await exercise(client, "stdio");
  await client.close();
});

test("a wrong key: the gateway's error comes back without the key in it", async () => {
  const backend = await localBackend(w.source, { gateway: `http://127.0.0.1:${gw.address().port}`, providerKeys: { anthropic: "sk-wrong-key-123456" } });
  const r = await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "seal_call", arguments: { model: "m", prompt: "p" } } }, backend);
  assert.equal(r.result.isError, true);
  assert.match(r.result.content[0].text, /HTTP 401 from anthropic via the gateway \(receipt \w+ records the error\)/);
  assert.ok(!r.result.content[0].text.includes("sk-wrong-key-123456"), "key echoed by upstream is scrubbed");
});

test("seal_call on a fresh tab: 402 tab_reserve → the notary's reservation is sent with the fee payer → the call is repeated once", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { DOMAIN: LAB_DOMAIN, key, fakeGateway, fakeChainRpc } = await import("../../sdk/test/lab.mjs");
  const notary = await key(1), session = await key(2), payer = await key(7);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  const token = await sdk.makeTabToken({ programId: sdk.PROGRAM_ID, domain: LAB_DOMAIN, tab, expiresSlot: 10n ** 9n, sessionSecretKey: session.seed });
  const g = await fakeGateway({ notary, tab });
  const chain = await fakeChainRpc({ onReserve: (r) => { g.state.reserved = r.reserved; } });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "apostille-mcp-"));
  const payerFile = path.join(dir, "payer.json");
  fs.writeFileSync(payerFile, JSON.stringify([...payer.seed, ...sdk.decodeBase58(payer.address)]), { mode: 0o600 });
  const call = async (config) => (await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "seal_call", arguments: { model: "claude-haiku-5-5", prompt: "hi" } } }, await localBackend(w.source, config))).result;
  const base = { gateway: g.url, tabToken: token, providerKeys: { anthropic: FAKE_KEY } };
  try {
    // no payer configured: a clear instruction, nothing sent
    let r = await call(base);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /HTTP 402 tab_reserve: .* `npx github:liakh10\/apostille tab reserve --payer/);
    assert.equal(chain.state.sent, 0);
    // with APOSTILLE_PAYER + APOSTILLE_RPC + APOSTILLE_DOMAIN (configFromEnv names): reserve, then the answer
    const cfg = configFromEnv({ APOSTILLE_GATEWAY: g.url, APOSTILLE_TAB: token, APOSTILLE_DOMAIN: LAB_DOMAIN, APOSTILLE_RPC: chain.url, APOSTILLE_PAYER: payerFile, ANTHROPIC_API_KEY: FAKE_KEY });
    r = await call(cfg);
    assert.equal(r.isError, false, r.content[0].text);
    assert.match(r.content[0].text, /^ok\n\n---\nSealed by Apostille: receipt id1/);
    assert.deepEqual([chain.state.sent, chain.state.reserves[0].payer, g.state.reserved, g.state.calls], [1, payer.address, 10_000_000n, 1]);
    assert.ok(!JSON.stringify(r).includes(sdk.toHex(payer.seed)) && !JSON.stringify(r).includes(FAKE_KEY));
    r = await call(cfg);
    assert.equal(r.isError, false);
    assert.equal(chain.state.sent, 1, "no second reserve while the notary holds enough");
    // 503 posting_lag with a short Retry-After: one wait, then the answer; nothing is reserved again
    const waits = [];
    const patient = { ...cfg, sleep: async (ms) => { waits.push(ms); } };
    g.state.script.push({ status: 503, code: "posting_lag", retryAfter: 15 });
    r = await call(patient);
    assert.equal(r.isError, false, r.content[0].text);
    assert.deepEqual(waits, [15_000]);
    // still behind after the one wait: the tool says when to come back
    g.state.script.push({ status: 503, code: "posting_lag", retryAfter: 30 }, { status: 503, code: "posting_lag", retryAfter: 30 });
    r = await call(patient);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /HTTP 503 posting_lag: .* Nothing was sent to the provider\. Try again in about 30 seconds/);
    g.state.script.push({ status: 503, code: "notary_inactive" }, { status: 503, code: "notary_inactive" });
    r = await call(patient);
    assert.match(r.content[0].text, /HTTP 503 notary_inactive: .* notary is not active on chain/);
    // the daily cap: no wait, no repeat, no reserve; the tool says not to repeat today
    waits.length = 0;
    const forcedBefore = g.state.forced;
    g.state.script.push({ status: 402, code: "tab_daily_cap" });
    r = await call(patient);
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /HTTP 402 tab_daily_cap: .* Do not repeat the call today/);
    assert.deepEqual([g.state.forced - forcedBefore, waits.length, chain.state.sent], [1, 0, 1]);
    g.state.script.push({ status: 402, code: "tab_empty" });
    assert.match((await call(patient)).content[0].text, /HTTP 402 tab_empty: .* Top up the tab/);
    g.state.script.push({ status: 402, code: "unsettled" });
    assert.match((await call(patient)).content[0].text, /HTTP 402 unsettled/);

    // the wrong cluster: the offer does not verify, the tool says so, nothing is sent
    g.state.reserved = 0n;
    r = await call({ ...cfg, domain: sdk.MAINNET_DOMAIN });
    assert.equal(r.isError, true);
    assert.match(r.content[0].text, /reserve failed: reserve offer: the gateway's message is not the reserve message/);
    assert.equal(chain.state.sent, 1);
  } finally {
    await g.close();
    await chain.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("protocol edges: versions, batches, unknown tool, bad JSON, GET, rate limit", async () => {
  const backend = await localBackend(w.source, {});
  const init = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05" } }, backend);
  assert.equal(init.result.protocolVersion, "2024-11-05");
  const init2 = await handleMessage({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "1999" } }, backend);
  assert.equal(init2.result.protocolVersion, "2025-11-25");
  assert.equal((await handleMessage({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "seal_call" } }, backend)).error.code, -32602);
  assert.equal(await handleMessage({ jsonrpc: "2.0", method: "notifications/initialized" }, backend), null);
  assert.equal((await handleMessage({ jsonrpc: "2.0", id: 3, method: "nope" }, backend)).error.code, -32601);
  const post = (body, headers = {}) => fetch(mcpUrl, { method: "POST", body, headers: { "content-type": "application/json", ...headers } });
  assert.equal((await post("{bad")).status, 400);
  assert.equal((await fetch(mcpUrl)).status, 405);
  const batch = await (await post(JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }, { jsonrpc: "2.0", id: 2, method: "ping" }]))).json();
  assert.equal(batch.length, 2);
  const tooMany = await (await post(JSON.stringify(Array.from({ length: 11 }, (_, i) => ({ jsonrpc: "2.0", id: i, method: "ping" }))))).json();
  assert.equal(tooMany.error.code, -32600);
  setRate({ perMinute: 1, burst: 1 });
  await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }));
  assert.equal((await post(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }))).status, 429);
  setRate({ perMinute: 100000, burst: 100000 });
  const env = configFromEnv({ ANTHROPIC_API_KEY: "k", APOSTILLE_GATEWAY: "http://g" });
  assert.equal(env.providerKeys.anthropic, "k");
  assert.equal(env.gateway, "http://g");
});
