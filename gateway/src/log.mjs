// The notary's side of the log (CONTRACT §3, §6). The gateway is the only holder of the notary key, so it assigns (seq, index) when a
// leaf is final, signs the promise (with the issue slot, audit AP-01/AP-02), appends the leaf to the open batch, and closes the batch
// (signed head) once `batchSlots` slots passed since its first issue slot, or at `maxLeaves`. The verifier's batcher posts closed
// batches (head.json present) on chain.
//
// Layout per batch: <dir>/<notary_b58>/<seq>/
//   leaves.bin    32 bytes per leaf, index order
//   receipts.bin  u16 length || borsh Receipt, per leaf
//   promises.bin  64-byte Ed25519 promise signature, per leaf
//   issue.bin     u64 issue_slot per leaf (signed inside the promise)
//   ids.bin       16-byte Apostille-Id handle per leaf (base58 of these bytes is the id)
//   published.jsonl  opt-in plaintext {"index","salt","request","response"} (the Register)
//   head.json     {v:1, notary, seq, size, root, first_after_slot, last_after_slot, head_sig}, written last, atomically: closed
// Per notary: <dir>/<notary_b58>/attestation/{platform, quote.bin, event_log.json} (CONTRACT §5).
//   pq/<index>.sig  the SLH-DSA-SHA2-128s signature over the same promise (pq.mjs), written after the leaf is durable and before the
//                   receipt is handed out; one missing after a crash is signed again on demand (the scheme is stateless)
// Every append is fsynced before the promise is returned to the caller.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PQ_ALG, PQ_SIG_BYTES } from './pq.mjs';
import { encodeReceipt, decodeReceipt, leafOf, promiseMessage, headMessage } from './receipt.mjs';
import { root as merkleRoot, proof as merkleProof } from './merkle.mjs';
import { b58encode, b58decode } from './b58.mjs';

export class NotaryLog {
  /**
   * @param onAlert  (event) => void: write failures, a batch closed short, a halted log (the operator must look)
   * @param writeRetries  attempts per group commit before the batch is closed short (audit A2-08)
   */
  constructor({ dir, notary, batchSlots = 150, maxLeaves = 4096, firstSeq = 0n, onClose, onAlert, writeRetries = 6, retryMs = 50 } = {}) {
    this.base = path.join(dir, notary.pubB58);
    this.notary = notary;
    this.batchSlots = BigInt(batchSlots);
    this.maxLeaves = maxLeaves;
    this.onClose = onClose;
    this.onAlert = onAlert || (e => process.stderr.write(JSON.stringify({ alert: 'apostille-log', ...e }) + '\n'));
    this.writeRetries = writeRetries;
    this.retryMs = retryMs;
    this.open = null;
    this.halted = null; // set when a batch cannot be given a head: no new leaf is sealed until an operator fixes the disk
    this.alerts = [];
    this.ids = new Map(); // id -> { seq, index }
    this.closing = new Set();
    this.closedCache = new Map(); // seq -> loaded batch (small LRU)
    this.issueCache = new Map(); // seq -> first issue slot
    fs.mkdirSync(this.base, { recursive: true, mode: 0o755 });
    this.nextSeq = BigInt(firstSeq);
    this.writeAttestation();
    this.recover();
  }

  batchDir(seq) { return path.join(this.base, String(seq)); }
  alert(e) { const a = { at: Date.now(), ...e }; this.alerts.push(a); if (this.alerts.length > 50) this.alerts.shift(); try { this.onAlert(a); } catch { /* never let an alert sink break sealing */ } }

  recover() {
    const seqs = fs.readdirSync(this.base).filter(n => /^\d+$/.test(n)).map(BigInt).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const seq of seqs) {
      const ids = readFile(path.join(this.batchDir(seq), 'ids.bin'));
      for (let i = 0; i + 16 <= ids.length; i += 16) {
        const idb = ids.subarray(i, i + 16);
        if (idb.some(x => x)) this.ids.set(b58encode(idb), { seq, index: i / 16 });
      }
      if (seq >= this.nextSeq) this.nextSeq = seq + 1n;
    }
    // Every headless seq, not only the last (audit A2-08): cut torn tails to the complete prefix and sign its head. Grade B keeps its
    // key, so promises stay valid; Grade A cannot (the key died with the boot): those promises are provable faults by design (SPEC §4).
    for (const seq of seqs) {
      const d = this.batchDir(seq);
      if (fs.existsSync(path.join(d, 'head.json'))) continue;
      const b = loadBatch(d);
      truncateBatch(d, b);
      if (!b.leaves.length) {
        if (seq === seqs[seqs.length - 1]) { fs.rmSync(d, { recursive: true, force: true }); this.nextSeq = seq; continue; }
        this.halt(`seq ${seq} is empty and headless between sealed batches`);
        continue;
      }
      if (this.notary.grade !== 'B') { this.alert({ event: 'headless_after_reboot', seq: String(seq), leaves: b.leaves.length }); continue; }
      const o = { seq, ...b, fds: openFds(d), durableCount: b.leaves.length, sizes: sizesOf(b) };
      this.closeBatch(o);
    }
  }

  halt(why) {
    if (!this.halted) { this.halted = why; this.alert({ event: 'halted', why }); }
  }

  startBatch(issueSlot) {
    if (this.halted) throw Error('log halted: ' + this.halted);
    const seq = this.nextSeq++;
    const d = this.batchDir(seq);
    fs.mkdirSync(d, { recursive: true });
    this.open = {
      seq, leaves: [], receipts: [], promises: [], issues: [], ids: [], firstIssueSlot: issueSlot, firstAfterSlot: null, lastAfterSlot: null,
      fds: openFds(d), durableCount: 0, sizes: { leaves: 0, receipts: 0, promises: 0, issue: 0, ids: 0, published: 0 },
    };
  }

  /**
   * Assign (seq, index) and append. `fields` is a Receipt without notary/batch_seq/leaf_index; `issueSlot` is the clock's slot now
   * (never below after_slot). Returns the sealed leaf with its promise and `durable` (resolves once on disk; only then is the promise
   * handed to anyone).
   */
  append(fields, { id, published, issueSlot } = {}) {
    if (this.halted) throw Error('log halted: ' + this.halted);
    const after = BigInt(fields.after_slot);
    let issue = BigInt(issueSlot ?? after);
    if (issue < after) issue = after;
    if (this.open && (this.open.broken || this.open.leaves.length >= this.maxLeaves || issue >= this.open.firstIssueSlot + this.batchSlots)) this.close();
    if (!this.open) this.startBatch(issue);
    const o = this.open;
    const index = o.leaves.length;
    const receipt = { ...fields, version: 1, notary: this.notary.pub, batch_seq: o.seq, leaf_index: index };
    const bytes = encodeReceipt(receipt);
    const leaf = leafOf(bytes);
    const promise = this.notary.sign(promiseMessage({ programId: this.notary.programId, domain: this.notary.domain, notary: this.notary.pub, seq: o.seq, index, leaf, issueSlot: issue }));
    const idBytes = id ? b58decode(id) : Buffer.alloc(16);
    if (idBytes.length !== 16) throw Error('log: id must be 16 bytes');
    const len = Buffer.alloc(2); len.writeUInt16LE(bytes.length);
    const ib = Buffer.alloc(8); ib.writeBigUInt64LE(issue);
    // group commit: appends of one event-loop turn are written and fdatasynced together
    const q = o.pending ??= { leaves: [], receipts: [], promises: [], issue: [], ids: [], published: [], waiters: [] };
    q.leaves.push(leaf); q.receipts.push(len, bytes); q.promises.push(promise); q.issue.push(ib); q.ids.push(idBytes);
    if (published) q.published.push(JSON.stringify({ index, ...published }) + '\n');
    const durable = new Promise((resolve, reject) => q.waiters.push({ resolve, reject }));
    durable.catch(() => {}); // the caller awaits it; an unobserved rejection must not end the process
    if (!this.flushScheduled) { this.flushScheduled = true; setImmediate(() => { this.flushScheduled = false; this.flush(); }); }
    o.leaves.push(leaf); o.receipts.push(bytes); o.promises.push(promise); o.issues.push(issue); o.ids.push(idBytes);
    if (o.firstAfterSlot === null || after < o.firstAfterSlot) o.firstAfterSlot = after;
    if (o.lastAfterSlot === null || after > o.lastAfterSlot) o.lastAfterSlot = after;
    if (id) this.ids.set(id, { seq: o.seq, index });
    return { seq: o.seq, index, leaf, promise, issueSlot: issue, receiptBytes: bytes, durable };
  }

  /**
   * Write and fdatasync what is queued for a batch (one write and one sync per file, on libuv's pool), then release the waiters.
   * Flushes of a batch run in order. A failed attempt rolls the files back to the last durable sizes and retries with backoff; when
   * the retries run out, the batch is broken: the failed leaves were never handed out, and the batch closes with its durable prefix.
   */
  flush(o = this.open) {
    if (!o) return Promise.resolve();
    const q = o.pending;
    if (q) {
      o.pending = null;
      o.chain = (o.chain || Promise.resolve()).then(async () => {
        if (o.broken) throw o.broken;
        const parts = {
          leaves: Buffer.concat(q.leaves), receipts: Buffer.concat(q.receipts), promises: Buffer.concat(q.promises), issue: Buffer.concat(q.issue),
          ids: Buffer.concat(q.ids), published: Buffer.from(q.published.join('')),
        };
        for (let attempt = 0; ; attempt++) {
          try {
            await this.rollback(o);
            for (const k of ['leaves', 'receipts', 'promises', 'issue', 'ids']) await writeAll(o.fds[k], parts[k]);
            if (parts.published.length) await fs.promises.appendFile(path.join(this.batchDir(o.seq), 'published.jsonl'), parts.published);
            await Promise.all(Object.values(o.fds).map(fd => new Promise((res, rej) => fs.fdatasync(fd, e => (e ? rej(e) : res())))));
            break;
          } catch (e) {
            this.alert({ event: 'write_failed', seq: String(o.seq), attempt: attempt + 1, code: e.code || String(e.message).slice(0, 80) });
            if (attempt + 1 >= this.writeRetries) throw e;
            await new Promise(r => setTimeout(r, this.retryMs * 2 ** attempt));
          }
        }
        for (const k of Object.keys(parts)) o.sizes[k] += parts[k].length;
        o.durableCount += q.leaves.length;
      }).then(() => { for (const w of q.waiters) w.resolve(); }, e => {
        if (!o.broken) {
          o.broken = e;
          this.alert({ event: 'batch_broken', seq: String(o.seq), durable: o.durableCount, lost: o.leaves.length - o.durableCount });
          if (this.open === o) this.close(); // close short now: no later leaf joins a broken batch
        }
        for (const w of q.waiters) w.reject(e);
      });
    }
    return o.chain || Promise.resolve();
  }

  /** Cut every file back to its last durable size (a no-op unless an attempt failed half way). */
  async rollback(o) {
    const d = this.batchDir(o.seq);
    const names = { leaves: 'leaves.bin', receipts: 'receipts.bin', promises: 'promises.bin', issue: 'issue.bin', ids: 'ids.bin' };
    for (const [k, f] of Object.entries(names)) {
      const st = await fs.promises.stat(path.join(d, f));
      if (st.size !== o.sizes[k]) await new Promise((res, rej) => fs.ftruncate(o.fds[k], o.sizes[k], e => (e ? rej(e) : res())));
    }
    const pub = path.join(d, 'published.jsonl');
    if (fs.existsSync(pub) && (await fs.promises.stat(pub)).size !== o.sizes.published) await fs.promises.truncate(pub, o.sizes.published);
  }

  /** Close the batch when its slot window has passed (called by the clock). */
  tick(currentSlot) {
    if (this.open && this.open.leaves.length && BigInt(currentSlot) >= this.open.firstIssueSlot + this.batchSlots) this.close();
  }

  /** Grade A: the quote and event log go next to the batches for witnesses (CONTRACT §5); Grade B writes platform "none". */
  writeAttestation() {
    const d = path.join(this.base, 'attestation');
    fs.mkdirSync(d, { recursive: true });
    const a = this.notary.attestation;
    fs.writeFileSync(path.join(d, 'platform'), a ? a.platform.toLowerCase() : 'none');
    if (a) {
      fs.writeFileSync(path.join(d, 'quote.bin'), a.quote);
      if (a.events) fs.writeFileSync(path.join(d, 'event_log.json'), JSON.stringify(a.events));
    }
  }

  /** Close the open batch: after its last flush, sign the head over its durable leaves and write head.json. Returns a promise. */
  close() {
    const o = this.open;
    if (!o) return Promise.resolve(null);
    this.open = null;
    this.flush(o);
    return this.closeBatch(o);
  }

  closeBatch(o) {
    const cleanup = () => this.closing.delete(o);
    o.closing = (o.chain || Promise.resolve()).catch(() => {}).then(async () => {
      for (const fd of Object.values(o.fds)) { try { fs.closeSync(fd); } catch { /* closed */ } }
      if (o.broken) {
        // keep exactly the durable prefix (the only leaves whose promises left the gateway)
        for (const k of ['leaves', 'receipts', 'promises', 'issues', 'ids']) o[k].length = o.durableCount;
        const d = this.batchDir(o.seq);
        const b = loadBatch(d);
        truncateBatch(d, { ...b, leaves: b.leaves.slice(0, o.durableCount), receipts: b.receipts.slice(0, o.durableCount) });
        if (!o.durableCount) {
          if (this.nextSeq === o.seq + 1n && !this.open) { fs.rmSync(d, { recursive: true, force: true }); this.nextSeq = o.seq; return null; }
          this.halt(`seq ${o.seq} lost every leaf and a later seq exists`);
          return null;
        }
        const after = o.receipts.map(r => BigInt(decodeReceipt(r).after_slot));
        o.firstAfterSlot = after.reduce((a, b) => (b < a ? b : a));
        o.lastAfterSlot = after.reduce((a, b) => (b > a ? b : a));
      }
      const root = merkleRoot(o.leaves);
      const sig = this.notary.sign(headMessage({ programId: this.notary.programId, domain: this.notary.domain, notary: this.notary.pub, seq: o.seq, size: o.leaves.length, root, firstAfterSlot: o.firstAfterSlot, lastAfterSlot: o.lastAfterSlot }));
      const json = {
        v: 1, notary: this.notary.pubB58, seq: String(o.seq), size: o.leaves.length, root: root.toString('hex'),
        first_after_slot: String(o.firstAfterSlot), last_after_slot: String(o.lastAfterSlot), head_sig: sig.toString('hex'),
      };
      const d = this.batchDir(o.seq);
      const tmp = path.join(d, 'head.json.tmp');
      for (let attempt = 0; ; attempt++) {
        try {
          fs.writeFileSync(tmp, JSON.stringify(json, null, 1) + '\n');
          const fd = fs.openSync(tmp, 'r'); fs.fsyncSync(fd); fs.closeSync(fd);
          fs.renameSync(tmp, path.join(d, 'head.json'));
          break;
        } catch (e) {
          this.alert({ event: 'head_write_failed', seq: String(o.seq), attempt: attempt + 1, code: e.code || String(e.message).slice(0, 80) });
          if (attempt + 1 >= this.writeRetries) { this.halt(`head of seq ${o.seq} cannot be written`); throw e; }
          await new Promise(r => setTimeout(r, this.retryMs * 2 ** attempt));
        }
      }
      if (o.broken) this.alert({ event: 'batch_closed_short', seq: String(o.seq), size: o.leaves.length });
      this.closedCache.set(o.seq, { leaves: o.leaves, receipts: o.receipts, promises: o.promises, issues: o.issues, head: json });
      if (this.closedCache.size > 8) this.closedCache.delete(this.closedCache.keys().next().value);
      this.onClose?.(json);
      return json;
    });
    this.closing.add(o);
    o.closing.then(cleanup, cleanup); // audit A2-08: observed on both paths, never an unhandled rejection
    return o.closing.catch(e => { this.alert({ event: 'close_failed', seq: String(o.seq), message: String(e.message).slice(0, 120) }); return null; });
  }

  /** The first issue slot of batch `seq` (leaves are appended in issue order), or null when this log holds no such batch. */
  firstIssueSlotOf(seq) {
    seq = BigInt(seq);
    if (this.open && this.open.seq === seq) return this.open.leaves.length ? this.open.firstIssueSlot : null;
    for (const o of this.closing) if (o.seq === seq) return o.firstIssueSlot ?? null;
    if (this.issueCache.has(seq)) return this.issueCache.get(seq);
    let v = null;
    try {
      const fd = fs.openSync(path.join(this.batchDir(seq), 'issue.bin'), 'r');
      const b = Buffer.alloc(8);
      if (fs.readSync(fd, b, 0, 8, 0) === 8) v = b.readBigUInt64LE(0);
      fs.closeSync(fd);
    } catch { v = null; }
    if (v !== null) { this.issueCache.set(seq, v); if (this.issueCache.size > 64) this.issueCache.delete(this.issueCache.keys().next().value); }
    return v;
  }
  /**
   * Posting lag (audit A2-23 / fuzz FZ-18): how many slots ago the oldest leaf not yet on chain was issued, given the chain's
   * `nextSeq` (Notary.next_seq: every seq below it is posted). 0 when nothing waits. Batches post in order, so every later leaf
   * waits behind this one; at max_merge_slots its promise is provably late.
   */
  postingLag(chainNextSeq, currentSlot) {
    let seq = BigInt(chainNextSeq);
    const end = this.nextSeq; // seqs below this exist locally (or were dropped empty)
    for (let n = 0; seq < end && n < 4096; seq++, n++) {
      const first = this.firstIssueSlotOf(seq);
      if (first === null) continue;
      const lag = BigInt(currentSlot) - first;
      return { slots: lag > 0n ? lag : 0n, oldestSeq: seq, waiting: end - seq };
    }
    return { slots: 0n, oldestSeq: null, waiting: 0n };
  }

  /** Wait for every batch being closed (shutdown, tests). */
  async settled() { if (this.open) await this.flush(this.open).catch(() => {}); await Promise.allSettled([...this.closing].map(o => o.closing)); }

  batch(seq) {
    seq = BigInt(seq);
    if (this.open && this.open.seq === seq) return { ...this.open, head: null };
    if (this.closedCache.has(seq)) return this.closedCache.get(seq);
    for (const o of this.closing) if (o.seq === seq) return { ...o, head: null };
    const d = this.batchDir(seq);
    if (!fs.existsSync(d)) return null;
    const b = loadBatch(d);
    if (b.head) { this.closedCache.set(seq, b); if (this.closedCache.size > 8) this.closedCache.delete(this.closedCache.keys().next().value); }
    return b;
  }

  /** The post-quantum signature of one leaf: read from the store, or signed now and stored. */
  async pqSig(seq, index) {
    const pq = this.notary.pq;
    if (!pq) throw Error('log: the notary has no post-quantum key');
    const f = path.join(this.batchDir(BigInt(seq)), 'pq', `${index}.sig`);
    const have = readFile(f);
    if (have && have.length === PQ_SIG_BYTES) return have;
    const b = this.batch(seq);
    if (!b || !b.leaves[index]) throw Error('log: unknown leaf');
    const sig = await pq.sign(promiseMessage({ programId: this.notary.programId, domain: this.notary.domain, notary: this.notary.pub, seq: BigInt(seq), index, leaf: b.leaves[index], issueSlot: b.issues[index] }));
    await fs.promises.mkdir(path.dirname(f), { recursive: true });
    const tmp = `${f}.${crypto.randomBytes(4).toString('hex')}`;
    const h = await fs.promises.open(tmp, 'w');
    try { await h.writeFile(sig); await h.sync(); } finally { await h.close(); }
    await fs.promises.rename(tmp, f);
    return sig;
  }

  /** The receipt view for GET /r/:id, with both signatures. */
  async view(id) {
    const v = this.lookup(id);
    if (!v) return null;
    return { ...v, pq_alg: PQ_ALG, pq_sig: (await this.pqSig(v.seq, v.index)).toString('base64') };
  }

  /** The receipt view without the post-quantum signature. */
  lookup(id) {
    const loc = this.ids.get(id);
    if (!loc) return null;
    const b = this.batch(loc.seq);
    if (!b) return null;
    const bytes = b.receipts[loc.index];
    const view = {
      id, notary: this.notary.pubB58, grade: this.notary.grade, seq: String(loc.seq), index: loc.index,
      leaf: b.leaves[loc.index].toString('hex'), promise_sig: b.promises[loc.index].toString('hex'), issue_slot: String(b.issues[loc.index]),
      program_id: b58encode(this.notary.programId), domain: b58encode(this.notary.domain), receipt_hex: bytes.toString('hex'),
      receipt: jsonReceipt(decodeReceipt(bytes)), status: b.head ? 'closed' : 'promised', head: b.head || null, proof: null,
      // audit AP-10: say what the response commit covers
      response_commit_covers: (decodeReceipt(bytes).flags & 1)
        ? 'the stream assembled into the provider\'s non-streaming shape (CONTRACT §4), not the raw stream bytes'
        : 'the answer body as received (strict JSON parsed, RFC 8785; non-JSON as base64), CONTRACT §4',
    };
    if (b.head) view.proof = { index: loc.index, size: b.leaves.length, path: merkleProof(b.leaves, loc.index).map(x => x.toString('hex')) };
    return view;
  }
}

export function jsonReceipt(r) {
  const o = {};
  for (const [k, v] of Object.entries(r)) o[k] = Buffer.isBuffer(v) ? v.toString('hex') : v;
  return o;
}

function openFds(d) {
  return {
    leaves: fs.openSync(path.join(d, 'leaves.bin'), 'a'),
    receipts: fs.openSync(path.join(d, 'receipts.bin'), 'a'),
    promises: fs.openSync(path.join(d, 'promises.bin'), 'a'),
    issue: fs.openSync(path.join(d, 'issue.bin'), 'a'),
    ids: fs.openSync(path.join(d, 'ids.bin'), 'a'),
  };
}

async function writeAll(fd, buf) {
  let o = 0;
  while (o < buf.length) o += await new Promise((res, rej) => fs.write(fd, buf, o, buf.length - o, null, (e, n) => (e ? rej(e) : res(n))));
}

function sizesOf(b) {
  return { leaves: 32 * b.leaves.length, receipts: b.receipts.reduce((s, r) => s + 2 + r.length, 0), promises: 64 * b.leaves.length, issue: 8 * b.leaves.length, ids: 16 * b.leaves.length, published: 0 };
}
/** Cut a batch directory's files to the complete prefix `b` describes (torn tails from a crash or a failed write). */
function truncateBatch(d, b) {
  const s = sizesOf(b);
  for (const [k, f] of [['leaves', 'leaves.bin'], ['receipts', 'receipts.bin'], ['promises', 'promises.bin'], ['issue', 'issue.bin'], ['ids', 'ids.bin']]) {
    const p = path.join(d, f);
    if (fs.existsSync(p) && fs.statSync(p).size !== s[k]) fs.truncateSync(p, s[k]);
  }
  const pub = path.join(d, 'published.jsonl');
  if (fs.existsSync(pub)) {
    const keep = fs.readFileSync(pub, 'utf8').split('\n').filter(Boolean).filter(l => { try { return JSON.parse(l).index < b.leaves.length; } catch { return false; } });
    fs.writeFileSync(pub, keep.map(l => l + '\n').join(''));
  }
}

function readFile(f) { try { return fs.readFileSync(f); } catch { return Buffer.alloc(0); } }

/** Load a batch directory; a torn tail (crash mid-append) is cut to the last complete leaf present in all three files. */
export function loadBatch(d) {
  const rd = f => { try { return fs.readFileSync(path.join(d, f)); } catch { return Buffer.alloc(0); } };
  const lb = rd('leaves.bin'), rb = rd('receipts.bin'), pb = rd('promises.bin'), ib = rd('issue.bin'), idb = rd('ids.bin');
  const receipts = [];
  for (let o = 0; o + 2 <= rb.length;) {
    const n = rb.readUInt16LE(o);
    if (o + 2 + n > rb.length) break;
    receipts.push(Buffer.from(rb.subarray(o + 2, o + 2 + n)));
    o += 2 + n;
  }
  const count = Math.min(Math.floor(lb.length / 32), receipts.length, Math.floor(pb.length / 64), Math.floor(ib.length / 8), Math.floor(idb.length / 16));
  const leaves = [], promises = [], issues = [], ids = [];
  let first = null, last = null;
  for (let i = 0; i < count; i++) {
    leaves.push(Buffer.from(lb.subarray(i * 32, i * 32 + 32)));
    promises.push(Buffer.from(pb.subarray(i * 64, i * 64 + 64)));
    issues.push(ib.readBigUInt64LE(i * 8));
    ids.push(Buffer.from(idb.subarray(i * 16, i * 16 + 16)));
    const after = BigInt(decodeReceipt(receipts[i]).after_slot);
    if (first === null || after < first) first = after;
    if (last === null || after > last) last = after;
  }
  receipts.length = count;
  let head = null;
  try { head = JSON.parse(fs.readFileSync(path.join(d, 'head.json'), 'utf8')); } catch { head = null; }
  return { leaves, receipts, promises, issues, ids, head, firstAfterSlot: first, lastAfterSlot: last, firstIssueSlot: issues.length ? issues.reduce((a, b) => (b < a ? b : a)) : 0n };
}
