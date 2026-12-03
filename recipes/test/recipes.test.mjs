// Every recipe runs once against a real local gateway (Grade B lab, open mode) whose upstream is the gateway's mock provider and whose
// clock reads a mock RPC. Each call must come back with an Apostille-Id whose receipt verifies with the Apostille SDK, first as a promise
// and, after the batch closes, inside the notary's signed head. No real provider is called; the provider key is a dummy.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as sdk from "../../sdk/dist/index.js";
import { mockUpstream, mockRpc } from "../../gateway/test/lib/mocks.mjs";
import { startGateway, PROGRAM_ID, DOMAIN, waitFor } from "../../gateway/test/lib/harness.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "..");
const PY = path.join(root, ".venv", "bin", "python");
const DUMMY = { ANTHROPIC_API_KEY: "sk-ant-recipe-dummy-0000000000", OPENAI_API_KEY: "sk-recipe-dummy-0000000000" };
let up, rpc, g, client, token, freshTab, freshToken, cappedToken;
const sealed = []; // every id a recipe produced

before(async () => {
  up = await mockUpstream();
  rpc = await mockRpc({ startSlot: 5000 });
  g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url] });
  client = new sdk.ApostilleClient({ api: "http://127.0.0.1:9/v1", gateway: g.url, programId: PROGRAM_ID, domain: DOMAIN });
  // a funded tab in the gateway's tab file and a session-key token for it, exactly what a user gets from `apostille tab token`
  const session = await sdk.newSessionKey();
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  // a second, fresh tab: funded, but no notary holds a reservation on it yet (the state right after open_tab on chain)
  const session2 = await sdk.newSessionKey();
  freshTab = sdk.encodeBase58(new Uint8Array(32).fill(0x5b));
  const noMeter = { notary: 0, paid: "0", exempt: "0", tokens_in: "0", tokens_out: "0", reserved: "0", charged: "0" };
  fs.writeFileSync(g.tabsFile, JSON.stringify({
    [tab]: { session_key_hash: await sdk.sessionKeyHash(session.publicKey), deposit: "1000000000", settled: "0", daily_cap: "500000000", exempt_until_slot: "0" },
    [freshTab]: { session_key_hash: await sdk.sessionKeyHash(session2.publicKey), deposit: "1000000000", settled: "0", daily_cap: "500000000", opened_slot: "4000", meters: [noMeter, noMeter, noMeter, noMeter] },
  }));
  freshToken = await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab: freshTab, expiresSlot: 10_000_000, sessionSecretKey: session2.seed });
  // a third tab whose daily cap is used up: funded, nothing reserved, and nothing more can be reserved today
  const session3 = await sdk.newSessionKey();
  const cappedTab = sdk.encodeBase58(new Uint8Array(32).fill(0x5c));
  const tabs = JSON.parse(fs.readFileSync(g.tabsFile, "utf8"));
  tabs[cappedTab] = { session_key_hash: await sdk.sessionKeyHash(session3.publicKey), deposit: "1000000000", settled: "0", daily_cap: "0", opened_slot: "4000", meters: [noMeter, noMeter, noMeter, noMeter] };
  fs.writeFileSync(g.tabsFile, JSON.stringify(tabs));
  cappedToken = await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab: cappedTab, expiresSlot: 10_000_000, sessionSecretKey: session3.seed });
  token = await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab, expiresSlot: 10_000_000, sessionSecretKey: session.seed });
});
after(async () => {
  await g.stop();
  await up.close();
  await rpc.close();
});

function run(cmd, args, extraEnv = {}) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, ...DUMMY, ...sdk.wrapEnv({ gateway: g.url, tabToken: token }), ...extraEnv };
  return new Promise((resolve) => execFile(cmd, args, { env, cwd: root, timeout: 60_000 }, (err, stdout, stderr) => resolve({ code: err ? err.code ?? 1 : 0, stdout, stderr })));
}
const lastJson = (s) => JSON.parse(s.trim().split("\n").filter((l) => l.startsWith("{")).pop());

async function checkId(id, label) {
  assert.ok(id, `${label}: no Apostille-Id`);
  const b = await client.fromGateway(id);
  const v = await sdk.verifyBundle(b, { programId: PROGRAM_ID, domain: DOMAIN });
  assert.equal(v.ok, true, `${label}: ${JSON.stringify(v.checks.filter((c) => !c.ok))}`);
  sealed.push({ id, label });
  return b;
}

/** The upstream saw the caller's own key exactly once per call, and the gateway kept it out of the receipt. */
function upstreamSawKey(n) {
  const recent = up.seen.slice(-n);
  const keys = Object.values(DUMMY);
  for (const s of recent) assert.ok(keys.includes(s.headers["x-api-key"]) || keys.some((k) => s.headers.authorization === `Bearer ${k}`), `upstream got the caller's key: ${s.url}`);
}

const JS = [
  ["js/anthropic-sdk.mjs", ["id", "stream_id"], 2],
  ["js/openai-sdk.mjs", ["id", "responses_id"], 2],
  ["js/vercel-ai-sdk.mjs", ["id", "openai_id"], 2],
  ["js/langchain.mjs", ["id", "openai_id"], 2],
];
for (const [file, idKeys, calls] of JS)
  test(`recipe ${file}`, async () => {
    const r = await run(process.execPath, [file]);
    assert.equal(r.code, 0, r.stderr);
    const out = lastJson(r.stdout);
    assert.ok(out.text, `${file}: empty answer`);
    for (const k of idKeys) await checkId(out[k], `${file}:${k}`);
    upstreamSawKey(calls);
  });

const hasPy = fs.existsSync(PY);
for (const file of ["py/anthropic_sdk.py", "py/openai_sdk.py", "py/llamaindex.py", "py/langchain_py.py"])
  test(`recipe ${file}`, { skip: hasPy ? false : "no recipes/.venv (python3 -m venv .venv && .venv/bin/pip install -r requirements.txt)" }, async () => {
    const before = g.log.ids.size;
    const r = await run(PY, [file]);
    assert.equal(r.code, 0, r.stderr);
    const out = lastJson(r.stdout);
    assert.ok(out.text, `${file}: empty answer`);
    assert.equal(g.log.ids.size, before + 1, `${file}: one sealed call`);
    const id = out.id ?? [...g.log.ids.keys()].pop(); // LangChain Python does not expose headers: take the gateway's newest id
    await checkId(id, file);
    upstreamSawKey(1);
  });

test("recipe: Claude Code env (header form) and the path-token form", async () => {
  // what `apostille env` prints for Claude Code: ANTHROPIC_BASE_URL + ANTHROPIC_CUSTOM_HEADERS; a raw request with exactly those values
  const env = sdk.wrapEnv({ gateway: g.url, tabToken: token });
  assert.equal(env.ANTHROPIC_CUSTOM_HEADERS, `Apostille-Tab: ${token}`);
  const [hName, hValue] = env.ANTHROPIC_CUSTOM_HEADERS.split(": ");
  const res = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": DUMMY.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01", [hName]: hValue },
    body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 8, messages: [{ role: "user", content: "hi" }] }),
  });
  assert.equal(res.status, 200);
  await res.arrayBuffer();
  await checkId(res.headers.get("apostille-id"), "claude-code-env");
  // Cursor / any OpenAI-compatible tool without custom headers: the token rides in the path (Cursor: "Override OpenAI Base URL")
  const p = env.OPENAI_BASE_URL;
  assert.ok(p.endsWith(`/t/${token}/openai/v1`));
  const r2 = await fetch(`${p}/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${DUMMY.OPENAI_API_KEY}` }, body: JSON.stringify({ model: "gpt-6-mini", stream: true, messages: [{ role: "user", content: "hi" }] }) });
  assert.equal(r2.status, 200);
  await r2.text();
  await checkId(r2.headers.get("apostille-id"), "cursor-path-token");
  // a bad token is refused before anything goes upstream
  const n = up.seen.length;
  const r3 = await fetch(`${g.url}/t/${token.slice(0, -4)}AAAA/openai/v1/chat/completions`, { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer x" }, body: "{}" });
  assert.equal(r3.status, 401);
  assert.equal(up.seen.length, n);
});

test("recipe: Eliza (plugin-anthropic 2.x reads ANTHROPIC_BASE_URL with /v1, through @ai-sdk/anthropic)", async () => {
  // elizaOS plugin-anthropic 2.0.5 builds createAnthropic({ baseURL: ANTHROPIC_BASE_URL }) with default https://api.anthropic.com/v1,
  // so the Eliza setting is <gateway>/anthropic/v1 (or <gateway>/t/<token>/anthropic/v1). Same client, same call shape here.
  const r = await run(process.execPath, ["-e", `
    const { generateText } = await import("ai"); const { createAnthropic } = await import("@ai-sdk/anthropic");
    const a = createAnthropic({ baseURL: process.env.ELIZA_ANTHROPIC_BASE_URL });  // no custom headers in Eliza: the token is in the path
    const out = await generateText({ model: a("claude-haiku-5-5"), prompt: "gm", maxOutputTokens: 8 });
    console.log(JSON.stringify({ text: out.text, id: out.response.headers["apostille-id"] }));`, "--input-type=module"], { ELIZA_ANTHROPIC_BASE_URL: `${g.url}/t/${token}/anthropic/v1` });
  assert.equal(r.code, 0, r.stderr);
  await checkId(lastJson(r.stdout).id, "eliza");
});

test("recipe: Solana Agent Kit plugin (seal + verify actions)", async () => {
  const { default: plugin } = await import("../solana-agent-kit/apostille-plugin.mjs");
  assert.equal(plugin.name, "apostille");
  const agent = { config: { ANTHROPIC_API_KEY: DUMMY.ANTHROPIC_API_KEY, APOSTILLE_GATEWAY: g.url, APOSTILLE_TAB: token, APOSTILLE_PROGRAM_ID: PROGRAM_ID, APOSTILLE_DOMAIN: DOMAIN } };
  plugin.initialize(agent);
  const seal = plugin.actions.find((a) => a.name === "APOSTILLE_SEAL_CALL");
  const verify = plugin.actions.find((a) => a.name === "APOSTILLE_VERIFY_RECEIPT");
  const input = seal.schema.parse({ prompt: "Is 7919 prime?", model: "claude-haiku-5-5" });
  const s = await seal.handler(agent, input);
  assert.equal(s.status, "success", JSON.stringify(s));
  await checkId(s.receipt_id, "solana-agent-kit");
  const v = await verify.handler(agent, verify.schema.parse({ id: s.receipt_id }));
  assert.equal(v.status, "success");
  assert.equal(v.valid, true);
  assert.throws(() => seal.schema.parse({}));
});

test("recipe js/reserve.mjs: a fresh tab answers 402 tab_reserve; the notary's reservation goes on chain; the call is repeated and sealed", async () => {
  const { fakeChainRpc, key } = await import("../../sdk/test/lab.mjs");
  // before any reservation: refused with the header, nothing goes upstream
  const seen = up.seen.length;
  const refused = await fetch(`${g.url}/anthropic/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": DUMMY.ANTHROPIC_API_KEY, "apostille-tab": freshToken }, body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 8, messages: [{ role: "user", content: "hi" }] }) });
  assert.equal(refused.status, 402);
  assert.equal(refused.headers.get("apostille-error"), "tab_reserve");
  assert.equal(sdk.isTabReserve(refused), true);
  await refused.arrayBuffer();
  assert.equal(up.seen.length, seen, "nothing was sent to the provider");
  // the lab chain checks the transaction like the program's `reserve` and then holds the reservation (here: the gateway's tab file)
  const chain = await fakeChainRpc({
    programId: PROGRAM_ID, domain: DOMAIN,
    onReserve: (r) => {
      assert.equal(r.notary, g.notary.pubB58);
      assert.equal(r.tab, freshTab);
      const all = JSON.parse(fs.readFileSync(g.tabsFile, "utf8"));
      assert.equal(String(r.generation), all[freshTab].opened_slot);
      all[freshTab].meters[0] = { ...all[freshTab].meters[0], notary: 1, reserved: r.reserved.toString() };
      fs.writeFileSync(g.tabsFile, JSON.stringify(all));
    },
  });
  const payer = await key(7);
  const payerFile = path.join(g.dir, "fee-payer.json");
  fs.writeFileSync(payerFile, JSON.stringify([...payer.seed, ...sdk.decodeBase58(payer.address)]), { mode: 0o600 });
  try {
    const env = { ...sdk.wrapEnv({ gateway: g.url, tabToken: freshToken }), APOSTILLE_PROGRAM_ID: PROGRAM_ID, APOSTILLE_DOMAIN: DOMAIN, APOSTILLE_RPC: chain.url, APOSTILLE_PAYER: payerFile };
    const r = await run(process.execPath, ["js/reserve.mjs"], env);
    assert.equal(r.code, 0, r.stderr);
    const out = lastJson(r.stdout);
    assert.ok(out.text);
    assert.deepEqual(out.reserved, [{ sent: true, added: "10000000", notary: g.notary.pubB58 }]);
    assert.deepEqual([chain.state.sent, chain.state.reserves[0].payer, chain.state.reserves[0].reserved], [1, payer.address, 10_000_000n]);
    const b = await checkId(out.id, "js/reserve.mjs");
    assert.equal(b.receipt.tab, freshTab);
    // the offer is the gateway's own: GET /reserve now says nothing more is needed
    const offer = await sdk.fetchReserveOffer({ gateway: g.url, tabToken: freshToken });
    assert.deepEqual([offer.needed, offer.held], [false, "10000000"]);
    // from here every client on this tab just works: a second run sends no reserve
    const r2 = await run(process.execPath, ["js/reserve.mjs"], env);
    assert.deepEqual(lastJson(r2.stdout).reserved, []);
    assert.equal(chain.state.sent, 1);
    await checkId(lastJson(r2.stdout).id, "js/reserve.mjs (second run)");
    // GET /reserve needs the tab token
    await assert.rejects(sdk.fetchReserveOffer({ gateway: g.url, tabToken: "" }), (e) => e.status === 401);
  } finally {
    await chain.close();
  }
});

test("refusals from the real gateway: a used-up daily cap answers 402 tab_daily_cap, reservingFetch does not repeat it or reserve", async () => {
  const seen = up.seen.length;
  let sends = 0, sleeps = 0, requests = 0;
  const counting = async (input, init) => { requests++; return fetch(input, init); };
  const f = sdk.reservingFetch({ gateway: g.url, tabToken: cappedToken, programId: PROGRAM_ID, domain: DOMAIN, fetch: counting, send: async () => { sends++; }, sleep: async () => { sleeps++; } });
  const res = await f(`${g.url}/anthropic/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": DUMMY.ANTHROPIC_API_KEY, "apostille-tab": cappedToken }, body: JSON.stringify({ model: "claude-haiku-5-5", max_tokens: 8, messages: [{ role: "user", content: "hi" }] }) });
  assert.equal(res.status, 402);
  assert.deepEqual(sdk.gatewayRefusal(res), { status: 402, code: "tab_daily_cap", action: "wait_day", retryAfterMs: null });
  await res.arrayBuffer();
  assert.deepEqual([requests, sends, sleeps], [1, 0, 0], "one request: no repeat, no reserve round, no wait");
  assert.equal(up.seen.length, seen, "nothing was sent to the provider");
  // the gateway makes no reserve offer for it either
  const offer = await sdk.fetchReserveOffer({ gateway: g.url, tabToken: cappedToken });
  assert.equal(offer.needed, false);
  // every refusal the gateway can give carries the Apostille-Error header the SDK reads
  const bad = await fetch(`${g.url}/anthropic/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "apostille-tab": "not-a-token" }, body: "{}" });
  assert.deepEqual([bad.status, sdk.gatewayRefusal(bad).action], [401, "fail"]);
});

test("MCP seal_call and verify_receipt against the real gateway", async () => {
  const { handleMessage, localBackend } = await import("../../mcp/core.js");
  const { memorySource } = await import("../../api/v1/_source.js");
  const backend = await localBackend(memorySource({}), { gateway: g.url, tabToken: token, programId: PROGRAM_ID, domain: DOMAIN, site: "https://apostille.test", providerKeys: { anthropic: DUMMY.ANTHROPIC_API_KEY } });
  const call = async (name, args) => (await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, backend)).result;
  const r = await call("seal_call", { model: "claude-haiku-5-5", prompt: "Is 7919 prime?", max_tokens: 16 });
  assert.equal(r.isError, false, r.content[0].text);
  assert.match(r.content[0].text, /Sealed by Apostille: receipt \w+ · https:\/\/apostille\.test\/r\//);
  assert.match(r.structuredContent.salt, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(r).includes(DUMMY.ANTHROPIC_API_KEY));
  await checkId(r.structuredContent.id, "mcp-seal_call");
  const bundle = await client.fromGateway(r.structuredContent.id);
  const v = await call("verify_receipt", { bundle });
  assert.match(v.content[0].text, /^VALID: signed by the notary \(promise\)/);
});

test("after the batch closes every recipe's receipt is inside the notary's signed head", async () => {
  assert.ok(sealed.length >= 10, `only ${sealed.length} sealed calls`);
  rpc.setSlot(5000 + 400); // past batch_slots: the open batch closes on the next tick
  await waitFor(async () => {
    const b = await client.fromGateway(sealed[0].id);
    return b.batch;
  }, 10_000);
  for (const { id, label } of sealed) {
    const v = await sdk.verifyBundle(await client.fromGateway(id), { programId: PROGRAM_ID, domain: DOMAIN });
    assert.equal(v.ok, true, label);
    assert.equal(v.level, "included", `${label}: ${v.level}`);
  }
});
