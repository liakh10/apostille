import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import * as sdk from "../dist/index.js";
import { keypair, makeBatch, DOMAIN } from "./helpers.mjs";

const V = JSON.parse(execFileSync("git", ["show", "HEAD:program/test/vectors.json"], { cwd: new URL("..", import.meta.url).pathname }).toString());
const programIdl = JSON.parse(execFileSync("git", ["show", "HEAD:program/idl/apostille.json"], { cwd: new URL("..", import.meta.url).pathname }).toString());

test("the SDK's IDL copy is the program's committed IDL (npm run sync-idl)", () => {
  assert.deepEqual(JSON.parse(JSON.stringify(sdk.APOSTILLE_IDL)), programIdl);
  assert.equal(sdk.PROGRAM_ID, V.program_id);
});

test("tab PDA and open_tab instruction match the program", async () => {
  const [tab] = await sdk.tabAddress(V.keys.tab_owner.public_b58, 0);
  assert.equal(tab, V.tab.address_b58);
  const { tab: t2, ix } = await sdk.openTabIx({ owner: V.keys.tab_owner.public_b58, id: 0, depositLamports: 1_000_000_000n, sessionKeyHash: V.tab.session_key_hash, dailyCapLamports: 50_000_000n, minGrade: "A" });
  assert.equal(t2, tab);
  assert.equal(ix.programId, V.program_id);
  const def = programIdl.instructions.find((x) => x.name === "open_tab");
  assert.deepEqual([...ix.data.subarray(0, 8)], def.discriminator);
  assert.equal(ix.data.length, 8 + 8 + 8 + 32 + 8 + 1);
  assert.equal(sdk.toHex(ix.data.subarray(24, 56)), V.tab.session_key_hash);
  assert.equal(ix.data[ix.data.length - 1], 1, "min_grade A");
  assert.deepEqual(ix.keys.map((k) => [k.isSigner, k.isWritable]), [[true, true], [false, true], [false, true], [false, false]]);
  assert.equal(ix.keys[0].pubkey, V.keys.tab_owner.public_b58);
  for (const f of [sdk.topUpIx, sdk.requestCloseIx, sdk.closeTabIx]) {
    const i = await f({ owner: V.keys.tab_owner.public_b58, id: 0, lamports: 5 });
    assert.ok(i.keys.some((k) => k.pubkey === tab));
  }
  const s = await sdk.setTabIx({ owner: V.keys.tab_owner.public_b58, id: 0, sessionKeyHash: "00".repeat(32), dailyCapLamports: 1 });
  assert.equal(s.data.length, 8 + 32 + 8);
  const h = await sdk.refreshExemptIx({ owner: V.keys.tab_owner.public_b58, id: 0, tokenAccount: V.keys.notary.public_b58 });
  assert.equal(h.keys.length, 6);
  assert.deepEqual(h.keys[0], { pubkey: V.keys.tab_owner.public_b58, isSigner: true, isWritable: true }, "the owner signs (A2-03)");
  assert.equal(h.keys[4].pubkey, V.keys.notary.public_b58);
  assert.deepEqual((await sdk.refreshExemptIx({ owner: V.keys.tab_owner.public_b58, payer: V.keys.tab_owner.public_b58, id: 0, tokenAccount: V.keys.notary.public_b58 })).keys, h.keys);
  await assert.rejects(sdk.refreshExemptIx({ owner: V.keys.tab_owner.public_b58, payer: V.keys.notary.public_b58, id: 0, tokenAccount: V.keys.notary.public_b58 }), /owner signs/);
});

test("verifyOnChain: registered grade, ring root, cosigns, faulted notary", async () => {
  const kp = await keypair(40);
  const PID = sdk.PROGRAM_ID;
  const { bundles, root } = await makeBatch(kp, 3, 4, PID, () => ({ flags: sdk.encodeFlags({ grade: "A", salted: true }) }));
  const batchLog = sdk.encodeBase58(new Uint8Array(32).fill(0x42));
  const mkNotary = (over) => sdk.borsh.encodeAccountPartial(sdk.APOSTILLE_IDL, "Notary", { key: kp.address, grade: 1, status: 1, batch_log: batchLog, next_seq: 4n, fault_seq: 0n, ...over });
  const ring = 16;
  const bl = new Uint8Array(8 + 64 + ring * sdk.RING_ENTRY_LEN + 8 * 120);
  const dv = new DataView(bl.buffer);
  bl.set(sdk.decodeBase58(kp.address), 8);
  dv.setUint32(40, ring, true);
  dv.setUint32(44, 8, true);
  const at = 72 + (3 % ring) * sdk.RING_ENTRY_LEN;
  dv.setBigUint64(at, 3n, true);
  bl.set(sdk.fromHex(root), at + 8);
  dv.setUint32(at + 40, 4, true);
  bl[at + 44] = 3;
  bl[at + 45] = 1;
  dv.setBigUint64(at + 48, 1200n, true);
  dv.setBigUint64(at + 88, 300_000_000n, true);
  const config = sdk.borsh.encodeAccountPartial(sdk.APOSTILLE_IDL, "Config", { domain: sdk.decodeBase58(DOMAIN), params: { ...sdk.borsh.zeroValue(sdk.APOSTILLE_IDL, { defined: { name: "Params" } }), witness_quorum: 3 } });
  const [notaryPda] = await sdk.notaryAddress(kp.address, PID);
  const [configPda] = await sdk.configAddress(PID);
  let notaryData = mkNotary({});
  const rpc = async (method, [addr]) => {
    assert.equal(method, "getAccountInfo");
    const data = addr === notaryPda ? notaryData : addr === batchLog ? bl : addr === configPda ? config : null;
    return { context: { slot: 2000 }, value: data ? { data: [sdk.toBase64(data), "base64"], owner: PID } : null };
  };
  let v = await sdk.verifyOnChain(bundles[1], { rpc });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.ok)));
  assert.equal(v.grade, "A");
  assert.deepEqual({ ...v.chain, notary_index: undefined }, { notary_status: "active", notary_index: undefined, registered_grade: "A", batch_on_chain: true, root_matches: true, posted_slot: "1200", cosigns: 3, witnessed: true, signers_bond: "300000000", faulted_for_this_batch: false });
  assert.equal(v.chain.notary_index, 0);
  notaryData = mkNotary({ grade: 0 });
  v = await sdk.verifyOnChain(bundles[1], { rpc });
  assert.equal(v.ok, false, "claims A, registered B");
  assert.equal(v.grade, "B");
  notaryData = mkNotary({ status: 3, fault_seq: 2n });
  v = await sdk.verifyOnChain(bundles[1], { rpc });
  assert.equal(v.ok, false);
  assert.equal(v.chain.faulted_for_this_batch, true);
  notaryData = mkNotary({ status: 3, fault_seq: 9n });
  assert.equal((await sdk.verifyOnChain(bundles[1], { rpc })).ok, true, "faulted later: earlier batches stand");
  // AP-32: a batch the notary signed but never posted (empty ring slot) is a promise, never "included"
  bl[at + 45] = 0;
  v = await sdk.verifyOnChain(bundles[1], { rpc });
  assert.equal(v.ok, true);
  assert.equal(v.level, "promised");
  assert.equal(v.chain.batch_on_chain, false);
  bl[at + 45] = 1;
  notaryData = mkNotary({});
  bl[at + 8] ^= 1; // the chain holds another root
  v = await sdk.verifyOnChain(bundles[1], { rpc });
  assert.equal(v.ok, false);
  assert.equal(v.chain.root_matches, false);
});

test("verifyOnChain: a batch that left the ring is anchored by its Epoch account", async () => {
  const kp = await keypair(41);
  const PID = sdk.PROGRAM_ID;
  const { bundles, root } = await makeBatch(kp, 577, 2, PID);
  const sh = "cd".repeat(32);
  const leaves = [await sdk.batchLeaf(576, 1, "11".repeat(32), 900, 3, sh), await sdk.batchLeaf(577, 2, root, 1100, 3, sh)];
  const eroot = await sdk.merkleRoot(leaves);
  const b = structuredClone(bundles[0]);
  b.epoch = { n: "1", root: sdk.toHex(eroot), index: 1, size: 2, path: (await sdk.inclusionPath(1, leaves)).map(sdk.toHex), posted_slot: "1100", cosigns: 3, signers_hash: sh };
  const batchLog = sdk.encodeBase58(new Uint8Array(32).fill(0x43));
  const notary = sdk.borsh.encodeAccountPartial(sdk.APOSTILLE_IDL, "Notary", { key: kp.address, grade: 0, status: 1, batch_log: batchLog, next_seq: 2000n });
  const bl = new Uint8Array(72 + 16 * sdk.RING_ENTRY_LEN + 8 * 120);
  new DataView(bl.buffer).setUint32(40, 16, true); // empty ring: the batch left it
  let epochRootOnChain = eroot;
  const [notaryPda] = await sdk.notaryAddress(kp.address);
  const [epochPda] = await sdk.epochAddress(kp.address, 1);
  const rpc = async (_m, [addr]) => {
    const data = addr === notaryPda ? notary : addr === batchLog ? bl : addr === epochPda ? sdk.borsh.encodeAccountPartial(sdk.APOSTILLE_IDL, "Epoch", { notary: kp.address, n: 1n, root: epochRootOnChain, first_seq: 576n, count: 2 }) : null;
    return { context: { slot: 1 }, value: data ? { data: [sdk.toBase64(data), "base64"], owner: PID } : null };
  };
  let v = await sdk.verifyOnChain(b, { rpc });
  assert.equal(v.ok, true, JSON.stringify(v.checks.filter((c) => !c.ok)));
  assert.equal(v.level, "epoch");
  assert.ok(v.checks.find((c) => c.name === "epoch root on chain").ok);
  epochRootOnChain = new Uint8Array(32);
  v = await sdk.verifyOnChain(b, { rpc });
  assert.equal(v.ok, false, "epoch root differs on chain");
});

test("VerifyResult v2 and NotaryStatus v1: the decoders follow the program's interface table offset by offset", () => {
  const I = V.interface;
  assert.equal(I.verify_result.version, sdk.VERIFY_RESULT_VERSION);
  assert.equal(I.verify_result.length, sdk.VERIFY_RESULT_LEN);
  assert.equal(I.notary_status.version, sdk.NOTARY_STATUS_VERSION);
  assert.equal(I.notary_status.length, sdk.NOTARY_STATUS_LEN);
  // fill every field of the table with a value derived from its own offset, then read it back through the decoder
  const fill = (table, version) => {
    const b = new Uint8Array(table.length);
    const dv = new DataView(b.buffer);
    const want = {};
    for (const f of table.fields) {
      const o = f.offset;
      if (f.name === "version") { b[o] = version; continue; }
      switch (f.type) {
        case "u8": b[o] = 1 + (o % 2); want[f.name] = b[o]; break;
        case "bool": b[o] = 1; want[f.name] = true; break;
        case "u16": dv.setUint16(o, 1000 + o, true); want[f.name] = 1000 + o; break;
        case "u32": dv.setUint32(o, 100000 + o, true); want[f.name] = 100000 + o; break;
        case "u64": dv.setBigUint64(o, 10n ** 12n + BigInt(o), true); want[f.name] = (10n ** 12n + BigInt(o)).toString(); break;
        case "[u8;32]": b.fill(o % 251, o, o + 32); want[f.name] = sdk.toHex(b.subarray(o, o + 32)); break;
        case "pubkey": b.fill(1 + (o % 200), o, o + 32); want[f.name] = sdk.encodeBase58(b.subarray(o, o + 32)); break;
        case "[u32;16]": for (let i = 0; i < 16; i++) dv.setUint32(o + 4 * i, 7 + i, true); break;
        default: throw new Error(`unknown type ${f.type} in the interface table`);
      }
      assert.equal(o + f.size <= table.length, true);
    }
    return { b, dv, want };
  };
  const off = (table, name) => table.fields.find((f) => f.name === name).offset;

  const vr = fill(I.verify_result, 2);
  vr.b[off(I.verify_result, "signers_n")] = 3;
  vr.b[off(I.verify_result, "grade")] = 1;
  vr.b[off(I.verify_result, "notary_status")] = 3;
  const r = sdk.decodeVerifyResult(vr.b);
  const special = new Set(["grade", "notary_status", "signers_n", "notary_fault_seq"]);
  for (const [k, v] of Object.entries(vr.want)) if (!special.has(k)) assert.deepEqual(r[k], v, `verify_result.${k}`);
  assert.equal(r.grade, "A");
  assert.equal(r.notary_status, "faulted");
  assert.deepEqual(r.signers, [7, 8, 9]);
  assert.equal(r.notary_fault_seq, vr.want.notary_fault_seq);
  vr.dv.setBigUint64(off(I.verify_result, "notary_fault_seq"), (1n << 64n) - 1n, true);
  assert.equal(sdk.decodeVerifyResult(vr.b).notary_fault_seq, null, "u64::MAX = not faulted");
  // the same bytes the program writes: borsh of the IDL struct is the fixed layout
  const zero = sdk.borsh.zeroValue(sdk.APOSTILLE_IDL, { defined: { name: "VerifyResult" } });
  const enc = sdk.borsh.encode(sdk.APOSTILLE_IDL, { defined: { name: "VerifyResult" } }, { ...zero, version: 2, grade: 2, batch_seq: 9n, signers_n: 2, signers: [3, 7, ...new Array(14).fill(0)], signers_bond: 5n, witnesses: 2, witness_budget: 11n, notary_index: 4, notary_status: 1, notary_fault_seq: (1n << 64n) - 1n });
  assert.equal(enc.length, 401);
  const d = sdk.decodeVerifyResult(enc);
  assert.deepEqual([d.grade, d.batch_seq, d.signers, d.signers_bond, d.witness_budget, d.notary_index, d.notary_status, d.notary_fault_seq], ["A+", "9", [3, 7], "5", "11", 4, "active", null]);
  // a later version appends fields: a longer buffer of version 2 still reads; other versions and short data are refused
  assert.equal(sdk.decodeVerifyResult(sdk.concat(enc, new Uint8Array(8))).batch_seq, "9");
  assert.throws(() => sdk.decodeVerifyResult(enc.subarray(0, 400)), /401/);
  assert.throws(() => sdk.decodeVerifyResult(Uint8Array.of(1, ...enc.subarray(1))), /version 1/);
  assert.throws(() => sdk.decodeVerifyResult(new Uint8Array(0)), /empty/);
  const bad = enc.slice();
  bad[162] = 17;
  assert.throws(() => sdk.decodeVerifyResult(bad), /signers_n/);

  const ns = fill(I.notary_status, 1);
  ns.b[off(I.notary_status, "grade")] = 0;
  ns.b[off(I.notary_status, "status")] = 2;
  ns.b[off(I.notary_status, "fault_kind")] = 3;
  const n = sdk.decodeNotaryStatus(ns.b);
  for (const [k, v] of Object.entries(ns.want)) if (!["grade", "status", "fault_kind"].includes(k)) assert.deepEqual(n[k], v, `notary_status.${k}`);
  assert.deepEqual([n.grade, n.status, n.fault_kind, n.faulted], ["B", "retired", "equivocation", true]);
  const nenc = sdk.borsh.encode(sdk.APOSTILLE_IDL, { defined: { name: "NotaryStatus" } }, { ...sdk.borsh.zeroValue(sdk.APOSTILLE_IDL, { defined: { name: "NotaryStatus" } }), version: 1, status: 1, index: 6, fault_seq: (1n << 64n) - 1n, next_seq: 12n });
  assert.equal(nenc.length, 79);
  assert.deepEqual([sdk.decodeNotaryStatus(nenc).status, sdk.decodeNotaryStatus(nenc).index, sdk.decodeNotaryStatus(nenc).fault_seq, sdk.decodeNotaryStatus(nenc).next_seq], ["active", 6, null, "12"]);
  assert.throws(() => sdk.decodeNotaryStatus(nenc.subarray(0, 78)), /79/);
  assert.throws(() => sdk.decodeNotaryStatus(Uint8Array.of(2, ...nenc.subarray(1))), /version 2/);
});

test("notary_status instruction and return data only from the Apostille program", async () => {
  const i = await sdk.notaryStatusIx({ notary: V.keys.notary.public_b58 });
  assert.deepEqual(i.keys, [{ pubkey: (await sdk.notaryAddress(V.keys.notary.public_b58))[0], isSigner: false, isWritable: false }]);
  assert.deepEqual([...i.data], programIdl.instructions.find((x) => x.name === "notary_status").discriminator);
  const data = sdk.toBase64(new Uint8Array(79).fill(1));
  assert.equal(sdk.returnDataOf({ value: { returnData: { programId: sdk.PROGRAM_ID, data: [data, "base64"] } } }).length, 79);
  assert.throws(() => sdk.returnDataOf({ value: { returnData: { programId: V.keys.notary.public_b58, data: [data, "base64"] } } }), /not the Apostille program/);
  assert.throws(() => sdk.returnDataOf({ value: {} }), /no return data/);
});

test("reserve: the notary's 131-byte message, the exact Ed25519 layout, reserve and free_meter instructions, tab reserves", async () => {
  const R = V.reserve;
  const msg = sdk.reserveMessage(V.program_id, V.domain.genesis_b58, R.tab_b58, R.generation, R.reserved);
  assert.equal(sdk.toHex(msg), R.msg);
  assert.equal(msg.length, 131);
  assert.equal(V.tags.reserve.ascii, sdk.TAG_RESERVE);
  assert.ok(await sdk.ed25519Verify(sdk.fromHex(V.keys.notary.public_hex), msg, sdk.fromHex(R.sig)));
  const [ed, res] = await sdk.reserveIxs({ notary: V.keys.notary.public_b58, tab: R.tab_b58, generation: R.generation, reserved: R.reserved, signature: R.sig, domain: V.domain.hex });
  // the only layout the program's ext::signed accepts
  assert.equal(ed.programId, "Ed25519SigVerify111111111111111111111111111");
  assert.deepEqual(ed.keys, []);
  assert.equal(ed.data.length, 112 + 131);
  assert.deepEqual([...ed.data.subarray(0, 16)], [1, 0, 48, 0, 0xff, 0xff, 16, 0, 0xff, 0xff, 112, 0, 131, 0, 0xff, 0xff]);
  assert.equal(sdk.toHex(ed.data.subarray(16, 48)), V.keys.notary.public_hex);
  assert.equal(sdk.toHex(ed.data.subarray(48, 112)), R.sig);
  assert.equal(sdk.toHex(ed.data.subarray(112)), R.msg);
  const def = programIdl.instructions.find((x) => x.name === "reserve");
  assert.deepEqual([...res.data.subarray(0, 8)], def.discriminator);
  assert.equal(new DataView(res.data.buffer, res.data.byteOffset).getBigUint64(8, true), BigInt(R.reserved));
  assert.deepEqual(res.keys.map((k) => [k.pubkey, k.isSigner, k.isWritable]), [
    [(await sdk.configAddress())[0], false, false],
    [(await sdk.notaryAddress(V.keys.notary.public_b58))[0], false, false],
    [R.tab_b58, false, true],
    ["Sysvar1nstructions1111111111111111111111111", false, false],
  ]);
  assert.throws(() => sdk.ed25519Ix(V.keys.notary.public_b58, msg, new Uint8Array(63)), /64 bytes/);
  const fm = await sdk.freeMeterIx({ notary: V.keys.notary.public_b58, tab: R.tab_b58 });
  assert.deepEqual([...fm.data], programIdl.instructions.find((x) => x.name === "free_meter").discriminator);
  assert.deepEqual(fm.keys.map((k) => k.isWritable), [false, false, true]);

  // a Tab account as the program writes it: two notaries hold reservations, two slots are free
  const meter = (o) => ({ ...sdk.borsh.zeroValue(sdk.APOSTILLE_IDL, { defined: { name: "Meter" } }), ...o });
  const tabData = sdk.borsh.encodeAccountPartial(sdk.APOSTILLE_IDL, "Tab", { deposit: 1_000_000n, settled: 200_000n, meters: [meter({ notary: 1, reserved: 300_000n, charged: 200_000n, paid: 4n }), meter({}), meter({ notary: 6, reserved: 50_000n, charged: 0n }), meter({})] });
  const rpc = async () => ({ context: { slot: 1 }, value: { data: [sdk.toBase64(tabData), "base64"], owner: sdk.PROGRAM_ID } });
  const t = await sdk.readTab(rpc, R.tab_b58);
  assert.deepEqual(sdk.tabReserves(t), {
    remaining: "800000", held: "150000", unreserved: "650000", free_slots: 2,
    meters: [
      { notary_index: 0, reserved: "300000", charged: "200000", unspent: "100000", paid_calls: "4", exempt_calls: "0" },
      { notary_index: 5, reserved: "50000", charged: "0", unspent: "50000", paid_calls: "0", exempt_calls: "0" },
    ],
  });
});
