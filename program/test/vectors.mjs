// Writes test/vectors.json: every byte layout of CONTRACT §0, §3 and the on-chain half of §8 from deterministic keys, so the gateway,
// SDK, verifier, witness, fuzz and site all check themselves against one file. `node test/vectors.mjs` (re)writes it;
// `node test/vectors.mjs --check` recomputes and fails on any difference (the suite runs that, and replays the receipts on chain).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import * as A from '../lib/bytes.mjs';
const require = createRequire(import.meta.url);
const { PublicKey } = require('@solana/web3.js');
const bs58 = (m => m.default || m)(require('bs58'));

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'vectors.json');
const idl = JSON.parse(fs.readFileSync(path.join(here, '..', 'idl', 'apostille.json'), 'utf8'));
const PROGRAM = new PublicKey(idl.address);
const hex = b => Buffer.from(b).toString('hex');
// A2-09: the vectors' cluster domain is mainnet-beta's genesis hash
const DOMAIN = Buffer.from(bs58.decode('5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'));
const seed = name => A.sha256(`apostille vectors: ${name}`);
const key = name => { const k = A.keyFromSeed(seed(name)); return { name, seed: hex(seed(name)), public_hex: hex(k.publicKey), public_b58: bs58.encode(k.publicKey), k }; };
const notary = key('notary'), w1 = key('witness 1'), w2 = key('witness 2'), session = key('tab session'), owner = key('tab owner');
const tabAddr = PublicKey.findProgramAddressSync([Buffer.from('tab'), owner.k.publicKey, Buffer.alloc(8)], PROGRAM)[0];
const pub = k => ({ name: k.name, seed: k.seed, public_hex: k.public_hex, public_b58: k.public_b58 });

const H = s => hex(A.sha256(s));
const base = {
  version: 1, notary: notary.public_hex, batch_seq: 7, leaf_index: 0, provider_id: 1, endpoint_id: 1,
  model_requested: 'claude-haiku-5-5', model_reported: 'claude-haiku-5-5-20261015',
  request_commit: H('salt-0|request-0'), response_commit: H('salt-0|response-0'), usage_in: 412, usage_out: 96,
  provider_request_id_hash: H('req_011CdemoRequestId'), tls_spki_hash: H('api.anthropic.com spki'),
  after_blockhash: hex(bs58.decode('4sGjMW1sUnHzSxGspuhpqLDx6wiyjNtZAMdL4VZHirAn')), after_slot: 401_234_567, t_start_ms: 1_764_662_400_000,
  t_end_ms: 1_764_662_401_250, tab: hex(tabAddr.toBuffer()), flags: A.FLAGS.salted | A.gradeBits(0),
};
const variants = [
  ['anthropic messages, grade B, tab, salted', {}],
  ['openai chat, streamed, published, grade A', { provider_id: 2, endpoint_id: 3, model_requested: 'gpt-6-mini', model_reported: 'gpt-6-mini-2026-09-30', flags: A.FLAGS.streamed | A.FLAGS.salted | A.FLAGS.published | A.gradeBits(1), usage_in: 1, usage_out: 4_000_000_000 }],
  ['upstream error, empty model_reported', { model_reported: '', usage_in: 0, usage_out: 0, flags: A.FLAGS.salted | A.FLAGS.upstream_error }],
  ['x402 (no tab), 64-byte model strings, grade A+', { tab: hex(Buffer.alloc(32)), model_requested: 'm'.repeat(64), model_reported: 'r'.repeat(64), flags: A.FLAGS.x402 | A.FLAGS.salted | A.gradeBits(2), provider_id: 5, endpoint_id: 9 }],
  ['holder-exempt call, unicode model string', { model_requested: 'grok-5-reasoning', model_reported: 'grok-5-réasoning-β', flags: A.FLAGS.salted | A.FLAGS.exempt, provider_id: 4, endpoint_id: 7 }],
];
const SIZE = 5;
const receipts = variants.map(([label, v], i) => {
  const r = { ...base, ...v, leaf_index: i };
  const bytes = A.encodeReceipt(r);
  if (JSON.stringify(A.decodeReceipt(bytes), (k, x) => typeof x === 'bigint' ? Number(x) : x) !== JSON.stringify(r)) throw Error('decode mismatch ' + label);
  return { label, fields: r, bytes: hex(bytes), length: bytes.length, leaf: hex(A.leafHash(bytes)) };
});
const leaves = receipts.map(r => Buffer.from(r.leaf, 'hex'));
const root = A.merkleRoot(leaves);
const ISSUE = 401_234_620;
const promises = receipts.map((r, i) => {
  const msg = A.promiseMsg(PROGRAM, DOMAIN, notary.k.publicKey, base.batch_seq, i, leaves[i], ISSUE + i);
  return { leaf_index: i, issue_slot: ISSUE + i, msg: hex(msg), length: msg.length, sig: hex(notary.k.sign(msg)) };
});
const proofs = leaves.map((l, i) => ({ leaf_index: i, proof: A.inclusionProof(i, leaves).map(hex) }));
for (const p of proofs) if (!A.rootFromProof(p.leaf_index, SIZE, leaves[p.leaf_index], p.proof.map(x => Buffer.from(x, 'hex'))).equals(root)) throw Error('proof');
const FIRST = base.after_slot, LAST = base.after_slot + 40;
const headMsg = A.headMsg(PROGRAM, DOMAIN, notary.k.publicKey, base.batch_seq, SIZE, root, FIRST, LAST);
const otherRoot = A.merkleRoot(leaves.slice(0, 4));
const head2 = A.headMsg(PROGRAM, DOMAIN, notary.k.publicKey, base.batch_seq, 4, otherRoot, FIRST, LAST);

/* trees of 1..9 leaves (leaf i = sha256(u64 i)): roots and every proof, the RFC 9162 corner cases */
const trees = [];
for (let n = 1; n <= 9; n++) {
  const ls = [...Array(n).keys()].map(i => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(i)); return A.sha256(b); });
  trees.push({ size: n, leaves: ls.map(hex), root: hex(A.merkleRoot(ls)), proofs: ls.map((_, i) => A.inclusionProof(i, ls).map(hex)) });
}

/* an epoch of 4 batches: batch leaves, root, proofs */
const signerSets = [[w1, w2], [], [w2], [w1, w2]];
const epochBatches = [0, 1, 2, 3].map(j => ({ seq: 8 + j, size: j + 1, root: hex(A.sha256(`batch ${8 + j}`)), posted_slot: 401_235_000 + 150 * j, cosigns: signerSets[j].length, signers: signerSets[j].map(w => w.public_hex), signers_hash: hex(A.signersHash(signerSets[j].map(w => w.k.publicKey))) }));
const eLeaves = epochBatches.map(b => A.batchLeaf(b.seq, b.size, Buffer.from(b.root, 'hex'), b.posted_slot, b.cosigns, Buffer.from(b.signers_hash, 'hex')));
const epoch = { n: 2, epoch_batches: 4, first_seq: 8, batches: epochBatches.map((b, j) => ({ ...b, batch_leaf: hex(eLeaves[j]), path: A.inclusionProof(j, eLeaves).map(hex) })), root: hex(A.merkleRoot(eLeaves)) };

const SEED = A.sha256('slot hash of posted_slot + cosign_delay');
const samples = [[w1, SIZE], [w2, SIZE], [w1, 1], [w2, 4096]].map(([w, size]) => ({ seed: hex(SEED), root: hex(root), witness: w.public_hex, size, index: A.sampleIndex(SEED, root, w.k.publicKey, size) }));
const splits = [0, 1, 9, 50_000, 99_999, 1_000_000_007, 18_000_000_000_000_000_000n].map(a => { const s = A.feeSplit(a); return { amount: String(a), ops: String(s.ops), witness: String(s.witness), fidelity: String(s.fidelity), treasury: String(s.treasury) }; });

const SIZES = { u8: 1, bool: 1, u16: 2, u32: 4, u64: 8, '[u8;32]': 32, pubkey: 32, '[u32;16]': 64 };
const table = fields => { let at = 0; const rows = fields.map(([name, type, note]) => { const row = { name, type, offset: at, size: SIZES[type], ...(note ? { note } : {}) }; at += SIZES[type]; return row; }); return { length: at, fields: rows }; };
const verifyResult = table([
  ['version', 'u8', '= 2'], ['leaf', '[u8;32]'], ['grade', 'u8', "the notary's registered grade: 0 B, 1 A, 2 A+"], ['notary', 'pubkey'], ['notary_index', 'u16'],
  ['notary_status', 'u8', '1 active, 2 retired, 3 faulted'], ['notary_faulted', 'bool'], ['notary_fault_seq', 'u64', 'u64::MAX when not faulted'],
  ['batch_seq', 'u64'], ['leaf_index', 'u32'], ['batch_size', 'u32'], ['after_slot', 'u64'], ['before_slot', 'u64', 'the slot the batch was posted in'], ['via_epoch', 'bool'],
  ['witnesses', 'u8'], ['witnessed', 'bool'], ['witness_budget', 'u64'], ['signers_hash', '[u8;32]'], ['signers_bond', 'u64'], ['signers_known', 'bool'], ['signers_n', 'u8'],
  ['signers', '[u32;16]', 'witness indexes, signers[..signers_n], rest zero'], ['provider_id', 'u16'], ['endpoint_id', 'u16'], ['model_requested_hash', '[u8;32]'],
  ['model_reported_hash', '[u8;32]'], ['request_commit', '[u8;32]'], ['response_commit', '[u8;32]'], ['usage_in', 'u32'], ['usage_out', 'u32'], ['tab', 'pubkey'], ['flags', 'u16'],
]);
const notaryStatus = table([
  ['version', 'u8', '= 1'], ['notary', 'pubkey'], ['index', 'u16'], ['grade', 'u8'], ['status', 'u8', '0 proposed, 1 active, 2 retired, 3 faulted'], ['faulted', 'bool'],
  ['fault_seq', 'u64', 'u64::MAX when not faulted'], ['fault_slot', 'u64'], ['fault_kind', 'u8', '0 none, 1 omission, 2 late, 3 equivocation'], ['next_seq', 'u64'],
  ['activated_slot', 'u64'], ['retired_slot', 'u64'],
]);
const v = {
  about: 'Apostille byte vectors (CONTRACT §0, §3, §8 on-chain). Hex unless named _b58. Written by program/test/vectors.mjs from program/lib/bytes.mjs; checked on chain by program/test/test.mjs.',
  contract_version: 'APOSTILLE-1',
  program_id: PROGRAM.toBase58(),
  program_id_hex: hex(PROGRAM.toBuffer()),
  domain: { about: 'Config.domain = the cluster genesis hash; these vectors use mainnet-beta', genesis_b58: '5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d', hex: hex(DOMAIN) },
  interface: {
    about: 'THE STABLE EXTERNAL INTERFACE (CONTRACT §3): the return data of `verify` and `notary_status`, read with get_return_data after checking its program id. Fixed offsets, little-endian. Any change bumps `version`; new fields only at the end. Never read the offsets of Apostille accounts from another program.',
    verify_result: { version: 2, ...verifyResult },
    notary_status: { version: 1, ...notaryStatus },
  },
  tags: Object.fromEntries(Object.entries(A.TAGS).map(([k, t]) => [k, { ascii: t, hex: hex(Buffer.from(t)), length: t.length }])),
  keys: { notary: pub(notary), witness_1: pub(w1), witness_2: pub(w2), tab_session: pub(session), tab_owner: pub(owner) },
  receipt_layout: [
    ['version', 'u8', 1], ['notary', 'pubkey', 32], ['batch_seq', 'u64', 8], ['leaf_index', 'u32', 4], ['provider_id', 'u16', 2], ['endpoint_id', 'u16', 2],
    ['model_requested', 'u8 len + utf8 <= 64', '1+n'], ['model_reported', 'u8 len + utf8 <= 64', '1+n'], ['request_commit', '[32]', 32], ['response_commit', '[32]', 32],
    ['usage_in', 'u32', 4], ['usage_out', 'u32', 4], ['provider_request_id_hash', '[32]', 32], ['tls_spki_hash', '[32]', 32], ['after_blockhash', '[32]', 32],
    ['after_slot', 'u64', 8], ['t_start_ms', 'u64', 8], ['t_end_ms', 'u64', 8], ['tab', 'pubkey (zero = none)', 32], ['flags', 'u16', 2],
  ],
  receipt_fixed_length: A.RECEIPT_FIXED,
  flags: { streamed: 1, salted: 2, published: 4, grade_shift: 3, grade_mask: 3, upstream_error: 32, exempt: 64, x402: 128, reserved_mask: 0xff00 },
  batch: {
    notary: notary.public_hex, seq: base.batch_seq, size: SIZE, root: hex(root), receipts, proofs, promises,
    head: { msg: hex(headMsg), length: headMsg.length, sig: hex(notary.k.sign(headMsg)), size: SIZE, root: hex(root), first_after_slot: FIRST, last_after_slot: LAST },
    conflicting_head: { msg: hex(head2), sig: hex(notary.k.sign(head2)), size: 4, root: hex(otherRoot), first_after_slot: FIRST, last_after_slot: LAST },
  },
  trees,
  epoch,
  cosign_samples: samples,
  fee_split_bps: { ops: 5500, witness: 1500, fidelity: 2000, treasury: 1000 },
  fee_splits: splits,
  notary_report_data: { program_id: PROGRAM.toBase58(), notary: notary.public_hex, report_data: hex(A.notaryReportData(PROGRAM, notary.k.publicKey)) },
  tab: { address_b58: tabAddr.toBase58(), seeds: '"tab" || owner || id u64 LE (id 0 here)', session_key_hash: hex(A.sha256(session.k.publicKey)) },
  reserve: (() => { const m = A.reserveMsg(PROGRAM, DOMAIN, tabAddr, 401_000_000, 6_000_000); return { tab_b58: tabAddr.toBase58(), generation: 401_000_000, reserved: 6_000_000, msg: hex(m), length: m.length, sig: hex(notary.k.sign(m)) }; })(),
  reserve_rule: {
    about: 'reserve(reserved) with add = reserved - Meter.reserved is accepted when: add <= deposit - settled - unspent of every notary; this notary unspent + add <= 500 x min(tab fee, config fee); reserved_today + add <= daily_cap (A2-04, A2-19, FZ-17). result null = accepted, else the error.',
    max_calls: 500,
    cases: [
      { deposit: 1_000_000, settled: 0, others: 400_000, mine: 0, add: 600_000, fee: 50_000, reservedToday: 400_000, dailyCap: 1_000_000 },
      { deposit: 1_000_000, settled: 0, others: 400_000, mine: 0, add: 600_001, fee: 50_000, reservedToday: 400_000, dailyCap: 2_000_000 },
      { deposit: 100_000_000, settled: 0, others: 0, mine: 0, add: 25_000_000, fee: 50_000, reservedToday: 0, dailyCap: 100_000_000 },
      { deposit: 100_000_000, settled: 0, others: 0, mine: 0, add: 25_000_001, fee: 50_000, reservedToday: 0, dailyCap: 100_000_000 },
      { deposit: 100_000_000, settled: 20_000_000, others: 0, mine: 5_000_000, add: 20_000_000, fee: 50_000, reservedToday: 25_000_000, dailyCap: 100_000_000 },
      { deposit: 100_000_000, settled: 0, others: 0, mine: 0, add: 10_000_000, fee: 50_000, reservedToday: 0, dailyCap: 9_999_999 },
      { deposit: 100_000_000, settled: 0, others: 0, mine: 0, add: 10_000_000, fee: 50_000, reservedToday: 5_000_000, dailyCap: 15_000_000 },
      { deposit: 100_000_000, settled: 0, others: 0, mine: 10_000_000, add: 0, fee: 50_000, reservedToday: 0, dailyCap: 100_000_000 },
    ].map(c => ({ ...c, result: A.reserveCheck(c) })),
  },
  settle: (() => { const mr = A.sha256('meter leaves'); const m = A.settleMsg(PROGRAM, DOMAIN, tabAddr, 401_000_000, 120, 7, 51_000, 9_300, mr); return { tab_b58: tabAddr.toBase58(), generation: 401_000_000, paid_calls: 120, exempt_calls: 7, tokens_in: 51_000, tokens_out: 9_300, meter_root: hex(mr), msg: hex(m), length: m.length, sig: hex(notary.k.sign(m)) }; })(),
  model_hash: { model: 'claude-haiku-5-5-20261015', sha256: hex(A.sha256(Buffer.from('claude-haiku-5-5-20261015'))) },
};
const text = JSON.stringify(v, null, 1) + '\n';
if (process.argv.includes('--check')) {
  const was = fs.readFileSync(out, 'utf8');
  if (was !== text) { console.log('vectors.json differs from what lib/bytes.mjs computes now'); process.exit(1); }
  console.log('vectors.json: identical');
} else { fs.writeFileSync(out, text); console.log(`wrote ${out} (${receipts.length} receipts, ${trees.length} trees, epoch of ${epochBatches.length})`); }
