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
  assert.deepEqual(v.chain, { notary_status: "active", registered_grade: "A", batch_on_chain: true, root_matches: true, posted_slot: "1200", cosigns: 3, witnessed: true, signers_bond: "300000000", faulted_for_this_batch: false });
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

test("decodeVerifyResult reads verify's return data", () => {
  const v = sdk.borsh.zeroValue(sdk.APOSTILLE_IDL, { defined: { name: "VerifyResult" } });
  const bytes = sdk.borsh.encode(sdk.APOSTILLE_IDL, { defined: { name: "VerifyResult" } }, { ...v, version: 1, grade: 1, batch_seq: 9n, signers: [3, 7], signers_bond: 5n, witnesses: 2 });
  const d = sdk.decodeVerifyResult(bytes);
  assert.equal(d.grade, 1);
  assert.equal(d.batch_seq, 9n);
  assert.deepEqual(d.signers, [3, 7]);
  assert.equal(d.signers_bond, 5n);
});
