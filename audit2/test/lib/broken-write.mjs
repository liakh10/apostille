// A2-08 scenario, run in a child process (node:test treats an unhandled rejection as a test failure, and the point is that one escapes).
//   node broken-write.mjs scenario   handles the escaped rejection and prints the scenario's facts as JSON
//   node broken-write.mjs crash      no handler: Node's default (--unhandled-rejections=throw) ends the process, as in a gateway
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const R = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const { NotaryLog } = await import(path.join(R, 'gateway/src/log.mjs'));
const { loadNotary } = await import(path.join(R, 'gateway/src/notary.mjs'));
const { rawPublicKey, verify, promiseMessage } = await import(path.join(R, 'gateway/src/receipt.mjs'));
const { b58encode } = await import(path.join(R, 'gateway/src/b58.mjs'));
const { Batcher } = await import(path.join(R, 'log/lib/batcher.mjs'));
const { DirStore } = await import(path.join(R, 'log/lib/store.mjs'));

const mode = process.argv[2] || 'scenario';
const unhandled = [];
if (mode === 'scenario') process.on('unhandledRejection', e => unhandled.push(String(e?.message || e)));
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit2-broken-'));
const { privateKey } = crypto.generateKeyPairSync('ed25519');
const kf = path.join(dir, 'notary.json');
fs.writeFileSync(kf, JSON.stringify([...privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16), ...rawPublicKey(privateKey)]), { mode: 0o600 });
const notary = await loadNotary({ grade: 'B', keyFile: kf, programId: b58encode(crypto.createHash('sha256').update('audit2 program').digest()) });
const fields = after => ({
  provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: Buffer.alloc(32, 1), response_commit: Buffer.alloc(32, 2),
  usage_in: 1, usage_out: 1, provider_request_id_hash: Buffer.alloc(32, 3), tls_spki_hash: Buffer.alloc(32, 4), after_blockhash: Buffer.alloc(32, 5),
  after_slot: BigInt(after), t_start_ms: 1, t_end_ms: 2, tab: Buffer.alloc(32), flags: 2,
});
const log = new NotaryLog({ dir, notary, batchSlots: 150 });
const S = 5_000n;
const a = log.append(fields(S - 1n), { issueSlot: S });
await a.durable; // this promise is handed to the caller
// one transient write error (ENOSPC) on the next group commit
const orig = fs.write;
let failed = 0;
fs.write = function (...args) { if (!failed) { failed++; const cb = args[args.length - 1]; return process.nextTick(cb, Object.assign(Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })); } return orig.apply(this, args); };
const b = log.append(fields(S), { issueSlot: S + 1n });
const refused = await b.durable.then(() => false, () => true);
fs.write = orig;
// traffic continues: the next call after the window closes seq 0 (no head) and opens seq 1
const c = log.append(fields(S + 160n), { issueSlot: S + 161n });
await c.durable;
log.tick(S + 400n);
await log.settled();
await new Promise(r => setTimeout(r, 100));
const has = seq => fs.existsSync(path.join(dir, notary.pubB58, String(seq), 'head.json'));
const out = { refused, seqA: String(a.seq), seqC: String(c.seq), head0: has(0), head1: has(1), unhandled };
// a restart: recover() reopens only the last seq (closed already)
const log2 = new NotaryLog({ dir, notary, batchSlots: 150 });
await log2.settled();
out.head0AfterRestart = has(0);
// the real batcher, against a chain at next_seq 0: it waits for head.json of seq 0 and posts nothing, ever
const st = { next: 0n, posted: 0 };
const chain = {
  program: { toBytes: () => notary.programId }, postBatchNeedsNotary: false,
  async notary() { return { status: 1, next_seq: st.next, last_post_slot: 0n, batch_log: 'l', grade: 0 }; },
  async config() { return { params: { batch_slots: 150n, max_leaves: 4096 } }; },
  async slot() { return S + 700n; }, postBatchIxs: () => [{}], async send() { st.posted++; st.next++; return 's'; },
};
const batcher = new Batcher({ chain, store: new DirStore(dir), notary: notary.pubB58, payer: { publicKey: { toBase58: () => 'p' } } });
for (let i = 0; i < 3; i++) await batcher.step();
out.posted = st.posted;
out.promiseValid = verify(notary.pub, promiseMessage({ programId: notary.programId, notary: notary.pub, seq: 0n, index: 0, leaf: a.leaf, issueSlot: a.issueSlot }), a.promise);
out.issueSlot = String(a.issueSlot);
console.log(JSON.stringify(out));
