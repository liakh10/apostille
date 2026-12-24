/* CONTRACT §6 log store. One directory per (notary, seq); the gateway (the notary) writes it, nobody rewrites it:
     <notary_b58>/<seq>/leaves.bin     32·n   leaf hashes in index order
     <notary_b58>/<seq>/receipts.bin   (u16 len ‖ borsh Receipt)·n
     <notary_b58>/<seq>/promises.bin   64·n   promise signatures
     <notary_b58>/<seq>/pq/<i>.sig    7856  SLH-DSA-SHA2-128s signature of leaf i over the same promise
     <notary_b58>/<seq>/ids.bin        16·n   Apostille-Id handles
     <notary_b58>/<seq>/head.json      written last: the batch is closed and ready to post
     <notary_b58>/<seq>/published.jsonl  optional, opt-in plaintext
     <notary_b58>/attestation/{quote.bin, platform, collateral.json, event_log.json}
   Locally the root is `log/.data/`; in production the same paths under the bucket prefix `log/`. Readers: the local
   directory, or any HTTP mirror that serves these paths under a base URL (the witness reads a mirror). */
import fs from 'node:fs';
import path from 'node:path';

export const FILES = ['leaves.bin', 'receipts.bin', 'promises.bin', 'issue.bin', 'ids.bin', 'ids.jsonl', 'head.json', 'published.jsonl'];
export const ATTESTATION_FILES = ['quote.bin', 'platform', 'collateral.json', 'event_log.json'];
const SAFE = /^[1-9A-HJ-NP-Za-km-z]{32,44}\/((\d{1,20})\/(leaves\.bin|receipts\.bin|promises\.bin|issue\.bin|ids\.bin|ids\.jsonl|head\.json|published\.jsonl|pq\/\d{1,5}\.sig)|attestation\/(quote\.bin|platform|collateral\.json|event_log\.json))$/;
export const isStorePath = p => SAFE.test(p);
export const batchPath = (notary, seq, file) => `${notary}/${BigInt(seq).toString()}/${file}`;
export const attPath = (notary, file) => `${notary}/attestation/${file}`;

export class DirStore {
  constructor(root) { this.root = path.resolve(root); }
  file(p) { if (!isStorePath(p)) throw new Error(`not a store path: ${p}`); return path.join(this.root, p); }
  async get(p) { try { return new Uint8Array(await fs.promises.readFile(this.file(p))); } catch (e) { if (e.code === 'ENOENT') return null; throw e; } }
  async put(p, bytes) { const f = this.file(p); await fs.promises.mkdir(path.dirname(f), { recursive: true }); await fs.promises.writeFile(f, bytes); }
  async append(p, bytes) { const f = this.file(p); await fs.promises.mkdir(path.dirname(f), { recursive: true }); await fs.promises.appendFile(f, bytes); }
  /** notaries present (directory names that are base58 keys) */
  async notaries() {
    try { return (await fs.promises.readdir(this.root)).filter(n => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(n)).sort(); } catch { return []; }
  }
  /** seqs with a directory for this notary, ascending */
  async seqs(notary) {
    try { return (await fs.promises.readdir(path.join(this.root, notary))).filter(n => /^\d{1,20}$/.test(n)).map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)); } catch { return []; }
  }
}

/** read-only HTTP mirror: GET <base>/<path> */
export class HttpStore {
  constructor(base, { fetchImpl = fetch, timeoutMs = 15000 } = {}) { this.base = base.replace(/\/+$/, ''); this.fetch = fetchImpl; this.timeoutMs = timeoutMs; }
  async get(p) {
    if (!isStorePath(p)) throw new Error(`not a store path: ${p}`);
    const r = await this.fetch(`${this.base}/${p}`, { signal: AbortSignal.timeout(this.timeoutMs) });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`log store ${r.status} on ${p}`);
    return new Uint8Array(await r.arrayBuffer());
  }
}

export function storeFrom(spec) {
  return /^https?:\/\//.test(spec) ? new HttpStore(spec) : new DirStore(spec);
}
