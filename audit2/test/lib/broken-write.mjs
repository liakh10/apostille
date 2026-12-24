// A2-08 scenario in a child process (round 1 showed an unhandled rejection that ended the process; node:test would hide that).
//   node broken-write.mjs transient    one ENOSPC on a group commit (the log retries)
//   node broken-write.mjs persistent   every write of that group commit fails until the retries run out
// No unhandledRejection handler is installed: if one escapes, the process exits non-zero, as a gateway would.
// Prints the scenario's facts as JSON.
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
const { root: merkleRoot } = await import(path.join(R, 'gateway/src/merkle.mjs'));
const { Batcher } = await import(path.join(R, 'log/lib/batcher.mjs'));
const { DirStore } = await import(path.join(R, 'log/lib/store.mjs'));

const mode = process.argv[2] || 'persistent';
const unhandled = [];
process.on('unhandledRejection', e => { unhandled.push(String(e?.message || e)); process.exitCode = 3; });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'audit2-broken-'));
const { privateKey } = crypto.generateKeyPairSync('ed25519');
const kf = path.join(dir, 'notary.json');
fs.writeFileSync(kf, JSON.stringify([...privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16), ...rawPublicKey(privateKey)]), { mode: 0o600 });
const domain = crypto.createHash('sha256').update('audit2 cluster').digest();
const notary = await loadNotary({ grade: 'B', keyFile: kf, programId: b58encode(crypto.createHash('sha256').update('audit2 program').digest()), domain, pq: await (await import(path.join(R, 'gateway/test/lib/pq.mjs'))).testPq() });
const fields = after => ({
  provider_id: 1, endpoint_id: 1, model_requested: 'm', model_reported: 'm', request_commit: Buffer.alloc(32, 1), response_commit: Buffer.alloc(32, 2),
  usage_in: 1, usage_out: 1, provider_request_id_hash: Buffer.alloc(32, 3), tls_spki_hash: Buffer.alloc(32, 4), after_blockhash: Buffer.alloc(32, 5),
  after_slot: BigInt(after), t_start_ms: 1, t_end_ms: 2, tab: Buffer.alloc(32), flags: 2,
});
const alerts = [];
const log = new NotaryLog({ dir, notary, batchSlots: 150, retryMs: 5, onAlert: a => alerts.push(a.event) });
const S = 5_000n;
const a = log.append(fields(S - 1n), { issueSlot: S });
await a.durable; // handed to the caller
const orig = fs.write;
let failures = mode === 'transient' ? 1 : 1_000;
fs.write = function (...args) { if (failures > 0) { failures--; const cb = args[args.length - 1]; return process.nextTick(cb, Object.assign(Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })); } return orig.apply(this, args); };
const b = log.append(fields(S), { issueSlot: S + 1n });
const refused = await b.durable.then(() => false, () => true);
fs.write = orig;
const c = log.append(fields(S + 160n), { issueSlot: S + 161n });
await c.durable;
log.tick(S + 400n);
await log.settled();
await new Promise(r => setTimeout(r, 100));
const head = seq => { try { return JSON.parse(fs.readFileSync(path.join(dir, notary.pubB58, String(seq), 'head.json'), 'utf8')); } catch { return null; } };
const h0 = head(0);
const st = { next: 0n, posted: 0 };
const chain = {
  program: { toBytes: () => notary.programId }, postBatchNeedsNotary: false, async domain() { return Uint8Array.from(domain); },
  async notary() { return { status: 1, next_seq: st.next, last_post_slot: 0n, batch_log: 'l', grade: 0, max_merge_slots: 600n }; },
  async config() { return { params: { batch_slots: 150n, max_leaves: 4096 } }; },
  async slot() { return S + 700n; }, postBatchIxs: () => [{}], async send() { st.posted++; st.next++; return 's'; },
};
const batcher = new Batcher({ chain, store: new DirStore(dir), notary: notary.pubB58, payer: { publicKey: { toBase58: () => 'p' } } });
for (let i = 0; i < 3; i++) await batcher.step();
const lb = h0 ? fs.readFileSync(path.join(dir, notary.pubB58, '0', 'leaves.bin')) : Buffer.alloc(0);
const leaves = []; for (let o = 0; o + 32 <= lb.length; o += 32) leaves.push(lb.subarray(o, o + 32));
console.log(JSON.stringify({
  mode, refused, head0: !!h0, size0: h0?.size ?? 0, head1: !!head(1), posted: st.posted, unhandled, alerts: [...new Set(alerts)],
  leaf00InHead: !!h0 && leaves[0]?.equals(a.leaf) && merkleRoot(leaves).toString('hex') === h0.root,
  promiseValid: verify(notary.pub, promiseMessage({ programId: notary.programId, domain: notary.domain, notary: notary.pub, seq: 0n, index: 0, leaf: a.leaf, issueSlot: a.issueSlot }), a.promise),
}));
