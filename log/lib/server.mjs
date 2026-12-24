/* The log's HTTP surface (CONTRACT §6), read-only:
     GET /log/notaries                     notaries in the store, their latest closed head, on-chain next seq
     GET /log/head[?notary=]               the latest closed signed head per notary (or one)
     GET /log/batch/:notary/:seq           head, checks, on-chain landing and cosigners, leaf hashes
     GET /log/batch/:seq                   the same when the store holds one notary
     GET /log/proof/:id                    by Apostille-Id or leaf hex: receipt, promise, head, batch path, epoch path once folded
     GET /log/raw/<notary>/<seq>/<file>    the store bytes, for witness mirrors (same paths as the store)
   Every batch is checked once (the witness checks) before a proof from it is served; a batch that fails is served with its
   problems and no proof. */
import fs from 'node:fs';
import { readBatch, checkBatch, splitReceipts, headJson } from './batch.mjs';
import { decodeReceipt, receiptView, batchLeaf, promiseMsg, signersHash } from './receipt.mjs';
import { inclusionPath } from './merkle.mjs';
import { b58, fromB58, hex, fromHex } from './bytes.mjs';
import { isStorePath, batchPath } from './store.mjs';

export class LogService {
  constructor({ store, programId, domain = null, indexerFile = null, maxCache = 64 }) {
    Object.assign(this, { store, indexerFile, maxCache });
    this.domain = typeof domain === 'string' ? fromB58(domain, 32) : domain;
    this.programId = typeof programId === 'string' ? fromB58(programId, 32) : programId;
    this.checked = new Map(); // "notary/seq" -> check result (closed batches never change)
    this.ids = new Map();     // id or leaf hex -> {notary, seq, index}
    this.scanned = new Set(); // "notary/seq" indexed into ids
  }

  /** the domain: given, or the indexer state's (it records Config.domain) */
  domainNow() {
    if (this.domain) return this.domain;
    const d = this.indexer()?.domain;
    return d ? (/^[0-9a-f]{64}$/.test(d) ? fromHex(d, 32) : fromB58(d, 32)) : null;
  }

  indexer() {
    if (!this.indexerFile) return null;
    try { return JSON.parse(fs.readFileSync(this.indexerFile, 'utf8')); } catch { return null; }
  }

  async batch(notary, seq) {
    const k = `${notary}/${seq}`;
    if (this.checked.has(k)) return this.checked.get(k);
    const b = await readBatch(this.store, notary, BigInt(seq));
    if (!b) return null;
    const st = this.indexer();
    const grade = st?.notaries?.find(n => n.pubkey === notary)?.grade;
    const c = checkBatch({ programId: this.programId, domain: this.domainNow(), notary, seq: BigInt(seq), batch: b, notaryInfo: grade === null || grade === undefined ? null : { grade } });
    const v = { notary, seq: String(seq), head: headJson(b.head), ok: c.ok, problems: c.problems, leaves: c.leaves, receipts: b.receiptsRaw ? safeSplit(b.receiptsRaw) : [], promises: b.promisesRaw, issue: c.issue, ids: c.ids };
    this.checked.set(k, v);
    if (this.checked.size > this.maxCache) this.checked.delete(this.checked.keys().next().value);
    return v;
  }

  async indexIds() {
    for (const notary of await (this.store.notaries?.() ?? [])) {
      for (const seq of await this.store.seqs(notary)) {
        const k = `${notary}/${seq}`;
        if (this.scanned.has(k)) continue;
        const b = await this.batch(notary, seq);
        if (!b) continue; // open batch: the gateway answers for promised receipts
        b.leaves.forEach((l, i) => this.ids.set(hex(l), { notary, seq: String(seq), index: i }));
        (b.ids || []).forEach((id, i) => id && this.ids.set(id, { notary, seq: String(seq), index: i }));
        this.scanned.add(k);
      }
    }
  }

  onchain(notary, seq) {
    const st = this.indexer();
    const b = st?.batches?.[`${notary}/${seq}`] || null;
    return { state: st, batch: b };
  }

  async proof(id) {
    if (!this.ids.has(id) && !this.ids.has(String(id).toLowerCase())) await this.indexIds();
    const loc = this.ids.get(id) || this.ids.get(String(id).toLowerCase());
    if (!loc) return null;
    const b = await this.batch(loc.notary, loc.seq);
    const i = loc.index;
    const receipt = b.receipts[i];
    const pq = await this.store.get(batchPath(loc.notary, loc.seq, `pq/${i}.sig`)).catch(() => null);
    const out = {
      pq_alg: 'SLH-DSA-SHA2-128s', pq_sig: pq ? Buffer.from(pq).toString('base64') : null,
      id, notary: loc.notary, seq: loc.seq, index: i, leaf: hex(b.leaves[i]), receipt_hex: hex(receipt), receipt: receiptView(decodeReceipt(receipt)),
      promise_sig: b.promises ? hex(b.promises.slice(64 * i, 64 * i + 64)) : null, issue_slot: b.issue?.[i]?.toString() ?? null,
      promise_msg: b.issue?.[i] !== undefined && this.domainNow() ? hex(promiseMsg(this.programId, this.domainNow(), fromB58(loc.notary, 32), BigInt(loc.seq), i, b.leaves[i], b.issue[i])) : null,
      head: b.head, checks: { ok: b.ok, problems: b.problems }, proof: null, batch: null, epoch: null,
    };
    if (b.ok) out.proof = { index: i, size: b.leaves.length, path: inclusionPath(b.leaves, i).map(hex) };
    const { state, batch } = this.onchain(loc.notary, loc.seq);
    if (batch) {
      out.batch = { slot: batch.slot, tx: batch.tx, root: batch.root, size: batch.size, cosigns: batch.cosigns, quorum: state?.config?.witness_quorum ?? null, root_matches: batch.root === b.head.root };
      const nv = state.notaries?.find(n => n.pubkey === loc.notary);
      const E = BigInt(nv?.epoch_batches ?? state.params?.epoch_batches ?? 576);
      const n = BigInt(loc.seq) / E;
      const ep = state.epochs?.[`${loc.notary}/${n}`];
      if (ep && out.proof) {
        const leaves = [];
        for (let s = BigInt(ep.first_seq); s <= BigInt(ep.last_seq); s++) {
          const x = state.batches[`${loc.notary}/${s}`];
          if (!x) { leaves.length = 0; break; }
          leaves.push(batchLeaf(s, x.size, fromHex(x.root, 32), BigInt(x.slot), x.cosigns.length, fromHex(x.signers_hash ?? hex(signersHash(x.cosigns.map(c => fromB58(c.witness, 32)))), 32)));
        }
        if (leaves.length === ep.count) {
          const at = Number(BigInt(loc.seq) - BigInt(ep.first_seq));
          out.epoch = { n: ep.n, root: ep.root, index: at, size: ep.count, batch_size: batch.size, posted_slot: batch.slot, cosigns: batch.cosigns.length,
            signers_hash: batch.signers_hash ?? hex(signersHash(batch.cosigns.map(c => fromB58(c.witness, 32)))), path: inclusionPath(leaves, at).map(hex) };
        }
      }
    }
    return out;
  }

  async notaries() {
    const st = this.indexer();
    const out = [];
    for (const notary of await (this.store.notaries?.() ?? [])) {
      const seqs = await this.store.seqs(notary);
      let head = null;
      for (let k = seqs.length - 1; k >= 0 && !head; k--) { const b = await this.batch(notary, seqs[k]); if (b) head = b.head; }
      const nv = st?.notaries?.find(n => n.pubkey === notary) || null;
      out.push({ notary, latest_head: head, batches_in_store: seqs.length, chain: nv ? { status: nv.status, grade: nv.grade, next_seq: nv.next_seq } : null });
    }
    return out;
  }

  /** (req, res) handler for /log/*; returns false when the path is not ours */
  async handle(req, res) {
    const u = new URL(req.url, 'http://x');
    if (!u.pathname.startsWith('/log/')) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: { code: 'METHOD', message: 'read only' } });
    try {
      const p = u.pathname.slice(5).split('/').filter(Boolean).map(decodeURIComponent);
      if (p[0] === 'raw') {
        const sp = p.slice(1).join('/');
        if (!isStorePath(sp)) return send(res, 400, { error: { code: 'BAD_PATH', message: 'not a store path' } });
        const b = await this.store.get(sp);
        if (!b) return send(res, 404, { error: { code: 'NOT_FOUND', message: sp } });
        res.writeHead(200, { 'content-type': sp.endsWith('.json') ? 'application/json' : 'application/octet-stream', 'cache-control': sp.endsWith('head.json') || sp.includes('/attestation/') ? 'public, max-age=60' : 'no-cache' });
        return res.end(Buffer.from(b));
      }
      if (p[0] === 'notaries') return send(res, 200, { notaries: await this.notaries() });
      if (p[0] === 'head') {
        const all = await this.notaries();
        const want = u.searchParams.get('notary');
        const heads = all.filter(n => !want || n.notary === want).map(n => ({ notary: n.notary, head: n.latest_head, chain: n.chain }));
        return send(res, 200, want ? heads[0] ?? null : { heads });
      }
      if (p[0] === 'batch') {
        let notary, seq;
        if (p.length === 3) [, notary, seq] = p;
        else if (p.length === 2) { const ns = await (this.store.notaries?.() ?? []); if (ns.length !== 1) return send(res, 400, { error: { code: 'NOTARY_NEEDED', message: 'more than one notary: use /log/batch/:notary/:seq' } }); notary = ns[0]; seq = p[1]; }
        if (!/^\d{1,20}$/.test(seq ?? '')) return send(res, 400, { error: { code: 'BAD_SEQ', message: 'seq is a decimal integer' } });
        const b = await this.batch(notary, seq);
        if (!b) return send(res, 404, { error: { code: 'NOT_FOUND', message: `batch ${seq} of ${notary} is not closed` } });
        const { batch } = this.onchain(notary, seq);
        return send(res, 200, { notary, seq: b.seq, head: b.head, checks: { ok: b.ok, problems: b.problems }, chain: batch, leaves: b.leaves.map(hex), ids: b.ids });
      }
      if (p[0] === 'proof' && p[1]) {
        const r = await this.proof(p[1]);
        return r ? send(res, 200, r) : send(res, 404, { error: { code: 'NOT_FOUND', message: 'no closed batch holds this id' } });
      }
      return send(res, 404, { error: { code: 'NOT_FOUND', message: 'unknown log route' } });
    } catch (e) {
      return send(res, 500, { error: { code: 'INTERNAL', message: e.message } });
    }
  }
}

function safeSplit(b) { try { return splitReceipts(b); } catch { return []; } }
function send(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
  res.end(JSON.stringify(body, (k, v) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? hex(v) : v)));
  return true;
}
export { b58 };
