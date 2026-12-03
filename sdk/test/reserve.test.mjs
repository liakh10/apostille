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
