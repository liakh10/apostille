// Start a full gateway on an ephemeral port against the mocks, with a throwaway Grade B key in a temp dir.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadNotary } from '../../src/notary.mjs';
import { NotaryLog } from '../../src/log.mjs';
import { Clock } from '../../src/clock.mjs';
import { Meter, FileTabSource } from '../../src/meter.mjs';
import { createGateway } from '../../src/server.mjs';
import { rawPublicKey, leafOf, promiseMessage, verify, headMessage, decodeReceipt } from '../../src/receipt.mjs';
import { b58decode, b58encode } from '../../src/b58.mjs';
import { verifyProof } from '../../src/merkle.mjs';
import { TEST_GENESIS } from './mocks.mjs';
import { testPq } from './pq.mjs';
import * as sdkPq from '../../../sdk/dist/pq.js';
export const DOMAIN = TEST_GENESIS;

export const PROGRAM_ID = b58encode(crypto.createHash('sha256').update('apostille test program').digest());

export function tempDir(tag = 'gw') {
  const base = process.env.APOSTILLE_TEST_TMP || path.join(os.tmpdir(), 'apostille-gateway-tests');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, tag + '-'));
}

export function writeKey(dir, name = 'notary.json') {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
  const pub = rawPublicKey(privateKey);
  const f = path.join(dir, name);
  fs.writeFileSync(f, JSON.stringify([...seed, ...pub]), { mode: 0o600 });
  return { file: f, pub, seed };
}

export async function startGateway({ upstreamUrl, rpcUrls, open = true, batchSlots = 150, maxLeaves = 4096, tabs, payments, budget, lab = true, accessLog, minAgree = 1, maxAgeMs = 20_000, keyFile, dir, gwOpts = {} } = {}) {
  dir ||= tempDir();
  const key = keyFile ? { file: keyFile } : writeKey(dir);
  const notary = await loadNotary({ grade: 'B', keyFile: key.file, programId: PROGRAM_ID, domain: DOMAIN, pq: await testPq() });
  const log = new NotaryLog({ dir: path.join(dir, 'log'), notary, batchSlots, maxLeaves });
  const clock = new Clock({ rpcs: rpcUrls, minAgree, maxAgeMs, intervalMs: 50, onTick: t => log.tick(t.slot) });
  await clock.start();
  const tabsFile = path.join(dir, 'tabs.json');
  const meter = new Meter({ dir: path.join(dir, 'meter'), notary, tabs: tabs || new FileTabSource(tabsFile) });
  const lines = [];
  const all = ['anthropic', 'openai', 'google', 'xai', 'openrouter'];
  const overrides = upstreamUrl ? Object.fromEntries(all.map(p => [p, upstreamUrl])) : undefined;
  const gw = createGateway({ notary, log, clock, meter, payments, budget, lab, open, overrides, accessLog: accessLog || (l => lines.push(l)), ...gwOpts });
  const addr = await gw.listen(0, '127.0.0.1');
  const url = `http://127.0.0.1:${addr.port}`;
  return { gw, url, dir, tabsFile, lines, notary, log, clock, meter, keyFile: key.file, stop: async () => { clock.stop(); await gw.close(); await log.settled(); } };
}

/** Check a GET /r/:id view the way any third party can: leaf from bytes, promise signature, and (when closed) head + proof. */
export function checkView(v, programId = PROGRAM_ID) {
  const bytes = Buffer.from(v.receipt_hex, 'hex');
  const leaf = leafOf(bytes);
  if (leaf.toString('hex') !== v.leaf) throw Error('leaf mismatch');
  const r = decodeReceipt(bytes);
  const notary = b58decode(v.notary);
  if (!Buffer.from(r.notary).equals(notary)) throw Error('notary mismatch');
  if (BigInt(v.issue_slot) < BigInt(r.after_slot)) throw Error('issue slot before after slot');
  if (!verify(notary, promiseMessage({ programId: b58decode(programId), domain: b58decode(v.domain), notary, seq: BigInt(r.batch_seq), index: r.leaf_index, leaf, issueSlot: BigInt(v.issue_slot) }), Buffer.from(v.promise_sig, 'hex'))) throw Error('promise signature invalid');
  const at = { programId, domain: v.domain, notary: v.notary, batchSeq: r.batch_seq, leafIndex: r.leaf_index, leaf: new Uint8Array(leaf), issueSlot: v.issue_slot };
  if (!sdkPq.nodePqVerify(sdkPq.pqKeyBytes(process.env.APOSTILLE_PQ_PUB), sdkPq.pqMessage(at), sdkPq.pqSigBytes(v.pq_sig))) throw Error('post-quantum signature invalid');
  if (v.head) {
    const h = v.head;
    const msg = headMessage({ programId: b58decode(programId), domain: b58decode(v.domain), notary, seq: BigInt(h.seq), size: h.size, root: Buffer.from(h.root, 'hex'), firstAfterSlot: BigInt(h.first_after_slot), lastAfterSlot: BigInt(h.last_after_slot) });
    if (!verify(notary, msg, Buffer.from(h.head_sig, 'hex'))) throw Error('head signature invalid');
    if (!verifyProof(leaf, v.proof.index, v.proof.size, v.proof.path.map(x => Buffer.from(x, 'hex')), Buffer.from(h.root, 'hex'))) throw Error('inclusion proof invalid');
  }
  return r;
}

export async function waitFor(fn, ms = 5000) {
  const t = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t > ms) throw Error('waitFor: timeout');
    await new Promise(r => setTimeout(r, 25));
  }
}
