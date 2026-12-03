import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import * as sdk from "../dist/index.js";

import { PID, DOMAIN, key, fakeGateway, fakeChainRpc } from "./lab.mjs";

test("ensureReserve: fetch the offer, verify it, send the Ed25519 + reserve instructions; reservingFetch repeats a 402 tab_reserve once", async () => {
  const notary = await key(1), session = await key(2);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  const token = await sdk.makeTabToken({ programId: PID, domain: DOMAIN, tab, expiresSlot: 10n ** 9n, sessionSecretKey: session.seed });
  const g = await fakeGateway({ notary, tab });
  try {
    const sent = [];
    const send = async (ixs) => {
      // what the program checks: the Ed25519 instruction right before `reserve`, signed by the notary over the 131-byte message
      assert.equal(ixs.length, 2);
      assert.equal(ixs[0].programId, sdk.ED25519_PROGRAM_ID);
      const msg = ixs[0].data.subarray(112);
      assert.equal(msg.length, 131);
      assert.ok(await sdk.ed25519Verify(ixs[0].data.subarray(16, 48), msg, ixs[0].data.subarray(48, 112)));
      assert.equal(sdk.encodeBase58(ixs[0].data.subarray(16, 48)), notary.address);
      assert.equal(ixs[1].keys[2].pubkey, tab);
      g.state.reserved = new DataView(ixs[1].data.buffer, ixs[1].data.byteOffset).getBigUint64(8, true); // the chain now holds it
      sent.push(ixs);
      return "SIG";
    };
    const opts = { gateway: g.url, tabToken: token, programId: PID, domain: DOMAIN, send };
    const events = [];
    const f = sdk.reservingFetch({ ...opts, onReserve: (r) => events.push(r) });
    const call = (i) => f(`${g.url}/anthropic/v1/messages`, { method: "POST", headers: { "content-type": "application/json", "apostille-tab": token }, body: JSON.stringify({ n: i }) });
    // three calls at once on a fresh tab: all refused, ONE reserve round, all repeated and served
    const rs = await Promise.all([call(1), call(2), call(3)]);
    assert.deepEqual(rs.map((r) => r.status), [200, 200, 200]);
    assert.equal(sent.length, 1, "one reserve for the concurrent refusals");
    assert.equal(g.state.refused, 3);
    assert.equal(g.state.calls, 3);
    assert.equal(g.state.reserved, 10_000_000n);
    assert.deepEqual(g.state.bodies.slice().sort(), ['{"n":1}', '{"n":1}', '{"n":2}', '{"n":2}', '{"n":3}', '{"n":3}'], "each body is repeated exactly once");
    assert.deepEqual([events[0].needed, events[0].sent, events[0].signature], [true, true, "SIG"]);
    // afterwards: no refusals, no more reserves; a Request object works too
    const r4 = await f(new Request(`${g.url}/x`, { method: "POST", body: "{}" }));
    assert.equal(r4.status, 200);
    assert.equal(sent.length, 1);
    const again = await sdk.ensureReserve(opts);
    assert.deepEqual([again.needed, again.sent], [false, false]);
    assert.equal(sent.length, 1);
    // other 402s and errors pass through untouched
    assert.equal(sdk.isTabReserve({ status: 402, headers: new Headers({ "apostille-error": "tab_empty" }) }), false);
    assert.equal(sdk.isTabReserve({ status: 402, headers: new Headers({ "apostille-error": "tab_reserve" }) }), true);
    await assert.rejects(sdk.fetchReserveOffer({ gateway: g.url, tabToken: "" }), (e) => e instanceof sdk.GatewayError && e.status === 401 && e.code === "tab_required");
  } finally {
    await g.close();
  }
});

test("a reserve the gateway cannot serve: the refusal comes back once, no loop", async () => {
  const notary = await key(1), session = await key(2);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  const token = await sdk.makeTabToken({ programId: PID, domain: DOMAIN, tab, expiresSlot: 10n ** 9n, sessionSecretKey: session.seed });
  const g = await fakeGateway({ notary, tab });
  try {
    let sends = 0;
    const f = sdk.reservingFetch({ gateway: g.url, tabToken: token, domain: DOMAIN, send: async () => { sends++; } }); // the send "lands" nowhere
    const r = await f(`${g.url}/anthropic/v1/messages`, { method: "POST", body: "{}" });
    assert.equal(r.status, 402);
    assert.equal(sends, 1);
    assert.equal(g.state.refused, 2, "the original call and exactly one repeat");
  } finally {
    await g.close();
  }
});

test("a wrong offer is refused before anything is sent", async () => {
  const notary = await key(1), other = await key(9), session = await key(2);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  const tab2 = sdk.encodeBase58(new Uint8Array(32).fill(0x5b));
  const token = await sdk.makeTabToken({ programId: PID, domain: DOMAIN, tab, expiresSlot: 10n ** 9n, sessionSecretKey: session.seed });
  const lies = {
    "more than signed": [(o) => ({ ...o, reserved: String(BigInt(o.reserved) * 10n), reserve_msg: undefined }), /not the notary's/],
    "another notary's name": [(o) => ({ ...o, notary: other.address }), /not the notary's/],
    "another tab": [async (o) => o, /expected/, tab2],
    "a message for another cluster": [(o) => ({ ...o, reserve_msg: sdk.toHex(sdk.reserveMessage(PID, sdk.MAINNET_DOMAIN, tab, o.generation, o.reserved)) }), /not the reserve message/],
    "no signature": [(o) => ({ ...o, reserve_sig: undefined }), /missing/],
  };
  for (const [name, [lie, re, forTab]] of Object.entries(lies)) {
    const g = await fakeGateway({ notary, tab: forTab ?? tab, lie: forTab ? null : lie });
    try {
      let sends = 0;
      await assert.rejects(sdk.ensureReserve({ gateway: g.url, tabToken: token, programId: PID, domain: DOMAIN, send: async () => { sends++; } }), re, name);
      assert.equal(sends, 0, name);
    } finally {
      await g.close();
    }
  }
  // a signature made for another cluster's domain fails here, on this cluster
  const g = await fakeGateway({ notary, tab });
  try {
    await assert.rejects(sdk.ensureReserve({ gateway: g.url, tabToken: token, programId: PID, domain: sdk.MAINNET_DOMAIN, send: async () => {} }), /not the reserve message|not the notary's/);
  } finally {
    await g.close();
  }
});

test("compileMessage + signTransaction make a transaction web3.js reads back identically; payerSender sends and confirms", async (t) => {
  const payer = await key(7), notary = await key(1);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  const msg131 = sdk.reserveMessage(PID, DOMAIN, tab, 77, 5000);
  const ixs = await sdk.reserveIxs({ notary: notary.address, tab, generation: 77, reserved: 5000, signature: await sdk.ed25519Sign(notary.seed, msg131), domain: DOMAIN });
  const blockhash = sdk.encodeBase58(new Uint8Array(32).fill(3));
  const message = sdk.compileMessage(payer.address, ixs, blockhash);
  const { transaction, signature } = await sdk.signTransaction(message, payer.seed);
  assert.equal(transaction[0], 1);
  assert.ok(await sdk.ed25519Verify(sdk.decodeBase58(payer.address), message, transaction.subarray(1, 65)));
  assert.equal(sdk.encodeBase58(transaction.subarray(1, 65)), signature);
  assert.deepEqual([...message.subarray(0, 3)], [1, 0, 5], "1 signer, 0 read-only signers, 5 read-only accounts (2 programs, config, notary, sysvar)");
  await assert.rejects(async () => sdk.compileMessage(payer.address, [{ programId: PID, keys: [{ pubkey: tab, isSigner: true, isWritable: false }], data: new Uint8Array(0) }], blockhash), /signs with the payer only/);

  const web3Path = new URL("../../log/node_modules/@solana/web3.js/package.json", import.meta.url);
  if (fs.existsSync(web3Path)) {
    const web3 = createRequire(import.meta.url)(web3Path.pathname.replace(/package\.json$/, ""));
    const tx = web3.Transaction.from(Buffer.from(transaction));
    assert.equal(tx.verifySignatures(), true);
    assert.equal(tx.feePayer.toBase58(), payer.address);
    assert.equal(tx.recentBlockhash, blockhash);
    assert.equal(tx.instructions.length, 2);
    for (const [i, ix] of tx.instructions.entries()) {
      assert.equal(ix.programId.toBase58(), ixs[i].programId);
      assert.deepEqual([...ix.data], [...ixs[i].data]);
      assert.deepEqual(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]), ixs[i].keys.map((k) => [k.pubkey, k.isSigner, k.isWritable]));
    }
  } else t.diagnostic("log/node_modules/@solana/web3.js not installed: web3 read-back skipped");

  // payerSender against a scripted RPC: blockhash → send → pending → confirmed; a failed transaction throws
  const calls = [];
  let polls = 0, fail = false;
  const rpc = async (method, params) => {
    calls.push(method);
    if (method === "getLatestBlockhash") return { value: { blockhash } };
    if (method === "sendTransaction") { assert.deepEqual([...sdk.fromBase64(params[0])], [...transaction]); return signature; }
    if (method === "getSignatureStatuses") return { value: [++polls < 2 ? null : fail ? { err: { InstructionError: [1, { Custom: 6000 }] } } : { confirmationStatus: "confirmed", err: null }] };
    throw new Error(method);
  };
  const send = sdk.payerSender({ rpc, payerSecretKey: payer.seed });
  assert.equal(await send(ixs), signature);
  assert.deepEqual(calls, ["getLatestBlockhash", "sendTransaction", "getSignatureStatuses", "getSignatureStatuses"]);
  fail = true; polls = 0;
  await assert.rejects(send(ixs), /failed/);
});

test("the whole round over HTTP: gateway offer → payerSender → a chain that checks the transaction like the program", async () => {
  const notary = await key(1), session = await key(2), payer = await key(7);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  const token = await sdk.makeTabToken({ programId: PID, domain: DOMAIN, tab, expiresSlot: 10n ** 9n, sessionSecretKey: session.seed });
  const g = await fakeGateway({ notary, tab });
  const chain = await fakeChainRpc({ onReserve: (r) => { assert.equal(r.notary, notary.address); assert.equal(r.tab, tab); g.state.reserved = r.reserved; } });
  try {
    const f = sdk.reservingFetch({ gateway: g.url, tabToken: token, domain: DOMAIN, send: sdk.payerSender({ rpc: sdk.httpRpc(chain.url), payerSecretKey: payer.seed }) });
    const r = await f(`${g.url}/anthropic/v1/messages`, { method: "POST", body: "{}" });
    assert.equal(r.status, 200);
    assert.equal(chain.state.reserves.length, 1);
    assert.equal(chain.state.reserves[0].payer, payer.address);
    assert.equal(g.state.reserved, 10_000_000n);
  } finally {
    await g.close();
    await chain.close();
  }
});

test("gateway refusals: 503 posting_lag / notary_* wait Retry-After and repeat; 402 tab_daily_cap is never repeated", async () => {
  const notary = await key(1), session = await key(2);
  const tab = sdk.encodeBase58(new Uint8Array(32).fill(0x5a));
  const token = await sdk.makeTabToken({ programId: PID, domain: DOMAIN, tab, expiresSlot: 10n ** 9n, sessionSecretKey: session.seed });
  const g = await fakeGateway({ notary, tab });
  g.state.reserved = 1n; // the tab is already reserved: only the scripted refusals matter
  try {
    const waits = [], retried = [];
    let sends = 0;
    const f = sdk.reservingFetch({ gateway: g.url, tabToken: token, domain: DOMAIN, send: async () => { sends++; }, sleep: async (ms) => { waits.push(ms); }, onRetry: (r, n) => retried.push([r.code, n]) });
    const call = () => f(`${g.url}/anthropic/v1/messages`, { method: "POST", body: '{"n":1}' });

    // posting lag with Retry-After 30, then the notary status unreadable (no header: the default), then served
    g.state.script.push({ status: 503, code: "posting_lag", retryAfter: 30 }, { status: 503, code: "notary_status" });
    let r = await call();
    assert.equal(r.status, 200);
    assert.deepEqual(waits, [30_000, 5_000]);
    assert.deepEqual(retried, [["posting_lag", 1], ["notary_status", 2]]);
    assert.equal(g.state.calls, 1);

    // more 503s than maxRetries (2): the third comes back to the caller, classified
    waits.length = 0;
    g.state.script.push({ status: 503, code: "notary_inactive" }, { status: 503, code: "posting_lag", retryAfter: 15 }, { status: 503, code: "posting_lag", retryAfter: 15 });
    r = await call();
    assert.equal(r.status, 503);
    assert.deepEqual(waits, [30_000, 15_000]);
    assert.deepEqual(sdk.gatewayRefusal(r), { status: 503, code: "posting_lag", action: "retry", retryAfterMs: 15_000 });
    assert.equal(g.state.script.length, 0);

    // a wait longer than the caller accepts is not taken
    waits.length = 0;
    const impatient = sdk.reservingFetch({ gateway: g.url, tabToken: token, domain: DOMAIN, maxRetryWaitMs: 10_000, sleep: async (ms) => { waits.push(ms); } });
    g.state.script.push({ status: 503, code: "posting_lag", retryAfter: 30 });
    r = await impatient(`${g.url}/x`, { method: "POST", body: "{}" });
    assert.equal(r.status, 503);
    assert.deepEqual(waits, []);

    // the daily cap: one request, no wait, no reserve round, the 402 comes back with the advice
    waits.length = 0;
    const before = { forced: g.state.forced, offers: g.state.offers };
    g.state.script.push({ status: 402, code: "tab_daily_cap" });
    r = await call();
    assert.equal(r.status, 402);
    assert.deepEqual(sdk.gatewayRefusal(r), { status: 402, code: "tab_daily_cap", action: "wait_day", retryAfterMs: null });
    assert.deepEqual([g.state.forced - before.forced, g.state.offers - before.offers, waits.length, sends], [1, 0, 0, 0]);

    // the other refusals are classified and passed through
    for (const [status, code, action] of [[402, "tab_empty", "top_up"], [402, "unsettled", "settle"], [402, "tab_closing", "fail"], [402, "tab_meter_full", "fail"], [401, "tab_token", "fail"], [503, "something_new", "fail"]]) {
      g.state.script.push({ status, code });
      r = await call();
      assert.equal(sdk.gatewayRefusal(r).action, action, code);
      assert.equal(r.status, status);
    }
    assert.equal(waits.length, 0);
    assert.equal(sdk.gatewayRefusal(new Response("{}", { status: 200, headers: { "apostille-error": "x" } })), null);
    assert.equal(sdk.gatewayRefusal(new Response("{}", { status: 500 })), null, "a provider's own error is not a gateway refusal");

    // a 503 and then a fresh tab: wait, then the reserve round, then the call
    g.state.reserved = 0n;
    g.state.script.push({ status: 503, code: "posting_lag", retryAfter: 1 });
    const chainLike = sdk.reservingFetch({ gateway: g.url, tabToken: token, domain: DOMAIN, sleep: async () => {}, send: async (ixs) => { g.state.reserved = new DataView(ixs[1].data.buffer, ixs[1].data.byteOffset).getBigUint64(8, true); } });
    r = await chainLike(`${g.url}/x`, { method: "POST", body: "{}" });
    assert.equal(r.status, 200);
    // without `send`, a 402 tab_reserve comes back as it is
    g.state.reserved = 0n;
    const noSend = sdk.reservingFetch({ gateway: g.url, tabToken: token, domain: DOMAIN });
    r = await noSend(`${g.url}/x`, { method: "POST", body: "{}" });
    assert.deepEqual([r.status, sdk.gatewayRefusal(r).action], [402, "reserve"]);
  } finally {
    await g.close();
  }
});
