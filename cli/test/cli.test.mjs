import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as sdk from "../../sdk/dist/index.js";
import { makeWorld, startApi, PROGRAM_ID, DOMAIN } from "../../api/v1/_test/fixtures.mjs";

const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apostille.js");
let w, api, tmp;
const run = (args, env = {}) =>
  new Promise((resolve) => {
    execFile(process.execPath, [bin, ...args], { env: { PATH: process.env.PATH, HOME: tmp, APOSTILLE_PQ_PUB: process.env.APOSTILLE_PQ_PUB, APOSTILLE_API: api.url, ...env } }, (err, stdout, stderr) => resolve({ code: err ? err.code : 0, stdout, stderr }));
  });

before(async () => {
  w = await makeWorld();
  api = await startApi(w);
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "apostille-cli-"));
});
after(async () => {
  await api.close();
  w.cleanup();
  fs.rmSync(tmp, { recursive: true, force: true });
});

test("verify by id, by file, with a reveal, and a tampered file", async () => {
  let r = await run(["verify", w.ids[0]]);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /^ok +receipt encodes/m);
  assert.match(r.stdout, /VALID · level included · chain status witnessed/);
  const rv = w.reveals[w.ids[0]];
  fs.writeFileSync(path.join(tmp, "req.json"), JSON.stringify(rv.request));
  fs.writeFileSync(path.join(tmp, "res.json"), JSON.stringify(rv.response));
  r = await run(["verify", w.ids[0], "--salt", rv.salt, "--request", path.join(tmp, "req.json"), "--response", path.join(tmp, "res.json"), "--json"]);
  const j = JSON.parse(r.stdout);
  assert.equal(j.ok, true);
  assert.equal(j.checks.filter((c) => c.name.includes("commit")).length, 2);
  const bundle = JSON.parse((await run(["receipt", w.ids[3]])).stdout);
  fs.writeFileSync(path.join(tmp, "b.json"), JSON.stringify(bundle));
  assert.equal((await run(["verify", path.join(tmp, "b.json")])).code, 0);
  bundle.receipt.model_reported = "something-else";
  fs.writeFileSync(path.join(tmp, "bad.json"), JSON.stringify(bundle));
  r = await run(["verify", path.join(tmp, "bad.json")]);
  assert.equal(r.code, 1);
  assert.match(r.stdout, /INVALID/);
  r = await run(["verify", "missing-id"]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no receipt/);
});

test("wrap sets the env for the child and passes its exit code; env prints exports", async () => {
  const token = "TOKEN123";
  let r = await run(["wrap", "--gateway", "http://127.0.0.1:5891", "--tab", token, "--", process.execPath, "-e", "console.log(JSON.stringify({a:process.env.ANTHROPIC_BASE_URL,h:process.env.ANTHROPIC_CUSTOM_HEADERS,o:process.env.OPENAI_BASE_URL,k:process.env.ANTHROPIC_API_KEY||null}));process.exit(3)"], { ANTHROPIC_API_KEY: "keep-me" });
  assert.equal(r.code, 3);
  assert.deepEqual(JSON.parse(r.stdout), { a: "http://127.0.0.1:5891/anthropic", h: "Apostille-Tab: TOKEN123", o: "http://127.0.0.1:5891/t/TOKEN123/openai/v1", k: "keep-me" });
  r = await run(["env"], { APOSTILLE_GATEWAY: "http://g" });
  assert.match(r.stdout, /^export APOSTILLE_GATEWAY='http:\/\/g'$/m);
  assert.match(r.stdout, /^export ANTHROPIC_BASE_URL='http:\/\/g\/anthropic'$/m);
  assert.equal((await run(["env"])).code, 2);
  assert.equal((await run(["wrap", "--gateway", "http://g"])).code, 2);
});

test("tab session (chmod 600, secret never printed), token, show", async () => {
  const file = path.join(tmp, "s", "session.json");
  let r = await run(["tab", "session", "--out", file]);
  assert.equal(r.code, 0, r.stderr);
  const info = JSON.parse(r.stdout);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const secret = Uint8Array.from(JSON.parse(fs.readFileSync(file, "utf8")));
  assert.ok(!r.stdout.includes(sdk.toHex(secret.subarray(0, 32))) && !r.stdout.includes(JSON.stringify(Array.from(secret.subarray(0, 8))).slice(1, -1)));
  assert.equal(info.session_key_hash, await sdk.sessionKeyHash(info.session_pubkey));
  assert.equal((await run(["tab", "session", "--out", file])).code, 2, "never overwrites a key");
  r = await run(["tab", "token", "--tab", w.tab, "--expires", "9000", "--session", file], { APOSTILLE_PROGRAM_ID: PROGRAM_ID, APOSTILLE_DOMAIN: DOMAIN });
  assert.equal(r.code, 0, r.stderr);
  const tok = r.stdout.trim();
  const v = await sdk.verifyTabToken(tok, { programId: PROGRAM_ID, domain: DOMAIN, sessionKeyHash: info.session_key_hash });
  assert.equal(v.ok, true);
  assert.equal(v.tab, w.tab);
  assert.equal((await run(["tab", "token", "--tab", w.tab, "--expires", "9000", "--session", file])).code, 2, "audience required");
  assert.equal((await run(["tab", "token", "--tab", w.tab, "--expires", "9000", "--session", file], { APOSTILLE_PROGRAM_ID: PROGRAM_ID })).code, 2, "cluster domain required");
  r = await run(["tab", "show", w.tab]);
  assert.equal(JSON.parse(r.stdout).remaining_lamports, "850000");
  const t2 = await sdk.makeTabToken({ programId: PROGRAM_ID, domain: DOMAIN, tab: w.tab, expiresSlot: 1, sessionSecretKey: w.session.seed });
  r = await run(["tab", "show"], { APOSTILLE_TAB: t2 });
  assert.equal(JSON.parse(r.stdout).address, w.tab);
});

test("tab open prints the open_tab instruction for the wallet (no wallet key involved)", async () => {
  const file = path.join(tmp, "s2", "session.json");
  await run(["tab", "session", "--out", file]);
  const owner = sdk.encodeBase58(new Uint8Array(32).fill(9));
  const r = await run(["tab", "open", "--owner", owner, "--id", "0", "--deposit", "100000000", "--cap", "5000000", "--session", file]);
  assert.equal(r.code, 0, r.stderr);
  const j = JSON.parse(r.stdout);
  assert.equal(j.tab, (await sdk.tabAddress(owner, 0))[0]);
  assert.equal(j.instruction.programId, sdk.PROGRAM_ID);
  assert.equal(j.instruction.keys[0].pubkey, owner);
  assert.equal(sdk.toHex(sdk.fromBase64(j.instruction.data_base64).subarray(24, 56)), await sdk.sessionKeyHash(j.session_pubkey));
  assert.equal((await run(["tab", "open", "--owner", owner])).code, 2);
});

test("tab show --rpc and notary --rpc read the chain accounts (reservations per notary, registered grade and status)", async () => {
  const http = await import("node:http");
  const owner = sdk.encodeBase58(new Uint8Array(32).fill(9));
  const [tab] = await sdk.tabAddress(owner, 0);
  const nkey = sdk.encodeBase58(await sdk.ed25519PublicKey(new Uint8Array(32).fill(5)));
  const [npda] = await sdk.notaryAddress(nkey);
  const Z = (name) => sdk.borsh.zeroValue(sdk.APOSTILLE_IDL, { defined: { name } });
  const accounts = {
    [tab]: sdk.borsh.encodeAccountPartial(sdk.APOSTILLE_IDL, "Tab", { owner, deposit: 900_000n, settled: 100_000n, daily_cap: 50_000n, min_grade: 1, opened_slot: 77n, meters: [{ ...Z("Meter"), notary: 3, reserved: 250_000n, charged: 100_000n, paid: 2n }, Z("Meter"), Z("Meter"), Z("Meter")] }),
    [npda]: sdk.borsh.encodeAccountPartial(sdk.APOSTILLE_IDL, "Notary", { key: nkey, index: 2, grade: 1, status: 3, fault_seq: 40n, next_seq: 41n }),
  };
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    const j = JSON.parse(body);
    const data = accounts[j.params[0]];
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ jsonrpc: "2.0", id: j.id, result: { context: { slot: 1 }, value: data ? { data: [sdk.toBase64(data), "base64"], owner: sdk.PROGRAM_ID } : null } }));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const rpc = `http://127.0.0.1:${server.address().port}`;
  try {
    let r = await run(["tab", "show", tab, "--rpc", rpc]);
    assert.equal(r.code, 0, r.stderr);
    const t = JSON.parse(r.stdout);
    assert.deepEqual([t.owner, t.deposit, t.min_grade, t.closing, t.opened_slot], [owner, "900000", "A", false, "77"]);
    assert.deepEqual(t.reserves, { remaining: "800000", held: "150000", unreserved: "650000", free_slots: 3, meters: [{ notary_index: 2, reserved: "250000", charged: "100000", unspent: "150000", paid_calls: "2", exempt_calls: "0" }] });
    r = await run(["notary", nkey, "--rpc", rpc]);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { notary: nkey, index: 2, grade: "A", status: "faulted", faulted: true, fault_seq: "40", next_seq: "41", activated_slot: "0", retired_slot: "0" });
    assert.equal((await run(["notary", owner, "--rpc", rpc])).code, 1, "no such notary");
    assert.equal((await run(["tab", "show", owner, "--rpc", rpc])).code, 1, "no such tab");
    assert.equal((await run(["notary", nkey])).code, 2, "an RPC is required");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("tab reserve: the gateway's signed reservation goes on chain with a fee payer; without one the checked instructions are printed; wrap does it first", async () => {
  const { DOMAIN: LAB_DOMAIN, key, fakeGateway, fakeChainRpc } = await import("../../sdk/test/lab.mjs");
  const notary = await key(1), session = await key(2), payer = await key(7);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  const token = await sdk.makeTabToken({ programId: sdk.PROGRAM_ID, domain: LAB_DOMAIN, tab, expiresSlot: 10n ** 9n, sessionSecretKey: session.seed });
  const g = await fakeGateway({ notary, tab });
  const chain = await fakeChainRpc({ onReserve: (r) => { g.state.reserved = r.reserved; } });
  const payerFile = path.join(tmp, "payer.json");
  fs.writeFileSync(payerFile, JSON.stringify([...payer.seed, ...sdk.decodeBase58(payer.address)]), { mode: 0o600 });
  const base = ["--gateway", g.url, "--tab", token, "--domain", LAB_DOMAIN];
  try {
    // no payer: instructions for a wallet, nothing sent
    let r = await run(["tab", "reserve", ...base]);
    assert.equal(r.code, 0, r.stderr);
    let j = JSON.parse(r.stdout);
    assert.deepEqual([j.tab, j.notary, j.needed, j.added, j.instructions.length], [tab, notary.address, true, "10000000", 2]);
    assert.equal(j.instructions[0].programId, sdk.ED25519_PROGRAM_ID);
    assert.equal(chain.state.sent, 0);
    // wrap with a payer: the reservation is placed before the child starts, the child runs with the env
    r = await run(["wrap", ...base, "--payer", payerFile, "--rpc", chain.url, "--", process.execPath, "-e", "console.log(process.env.ANTHROPIC_BASE_URL)"]);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.stderr, /apostille: reserved 10000000 lamports of the tab for notary /);
    assert.equal(r.stdout.trim(), `${g.url}/anthropic`);
    assert.deepEqual([chain.state.sent, chain.state.reserves[0].payer, chain.state.reserves[0].tab, g.state.reserved], [1, payer.address, tab, 10_000_000n]);
    assert.ok(!r.stderr.includes(sdk.toHex(payer.seed)));
    // again: nothing needed, nothing sent
    r = await run(["tab", "reserve", ...base, "--payer", payerFile, "--rpc", chain.url]);
    j = JSON.parse(r.stdout);
    assert.deepEqual([j.needed, j.sent, j.signature], [false, false, null]);
    assert.equal(chain.state.sent, 1);
    // a fresh tab again, sent by `tab reserve` itself (env form)
    g.state.reserved = 0n;
    r = await run(["tab", "reserve"], { APOSTILLE_GATEWAY: g.url, APOSTILLE_TAB: token, APOSTILLE_DOMAIN: LAB_DOMAIN, APOSTILLE_PAYER: payerFile, APOSTILLE_RPC: chain.url });
    j = JSON.parse(r.stdout);
    assert.deepEqual([j.needed, j.sent, j.reserved], [true, true, "10000000"]);
    assert.equal(chain.state.sent, 2);
    // the wrong cluster: the offer is refused before anything is sent
    g.state.reserved = 0n;
    r = await run(["tab", "reserve", "--gateway", g.url, "--tab", token, "--domain", sdk.MAINNET_DOMAIN, "--payer", payerFile, "--rpc", chain.url]);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /not the reserve message/);
    assert.equal(chain.state.sent, 2);
    assert.equal((await run(["tab", "reserve", "--gateway", g.url])).code, 2);
    // wrap without a payer still runs the child (the first paid call may then answer 402 tab_reserve)
    r = await run(["wrap", ...base, "--", process.execPath, "-e", "process.exit(4)"]);
    assert.equal(r.code, 4);
  } finally {
    await g.close();
    await chain.close();
  }
});

test("stats, census, help, unknown command", async () => {
  assert.equal(JSON.parse((await run(["stats"])).stdout).calls_logged, 8);
  assert.ok(JSON.parse((await run(["census", "--window", "all"])).stdout).rows.length > 0);
  assert.match((await run(["help"])).stdout, /apostille verify/);
  assert.equal((await run(["frobnicate"])).code, 2);
});
