// Audit 2 (independent second audit): off-chain proofs against the real gateway / log / batcher code, no validator.
//   node --expose-gc --test --test-concurrency=1 --test-timeout=600000 audit2/test/gateway.test.mjs
// Rounds 2-4 (origin/main: program bc4a570, gateway be13dfd, verifier cfcb29d): every test replays its original attack and
// asserts the fixed behaviour; the original numbers are in REPORT.md.
// A2-01  steady traffic: the posting lag stays bounded (no on-chain spacing; the batcher posts at the next step).
// A2-06  x402: one X-PAYMENT sent twice at once is accepted once.
// A2-08  a failed log write: retried; a persistent failure closes the batch short (durable prefix, signed head), nothing escapes.
// A2-10  who pays is checked from the headers before the body; bodies have a timeout.
// A2-12  the example consumer: exact verdict field + temperature 0 (model of programs/consumer/src/lib.rs).
// A2-14  a settler ships next to the batcher.
// A2-15  the commit covers the raw query; repeated parameters are refused.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const R = path.resolve(here, '../..');
const { NotaryLog } = await import(path.join(R, 'gateway/src/log.mjs'));
const { loadNotary } = await import(path.join(R, 'gateway/src/notary.mjs'));
const { rawPublicKey, sign, verify, promiseMessage } = await import(path.join(R, 'gateway/src/receipt.mjs'));
const { b58encode, b58decode } = await import(path.join(R, 'gateway/src/b58.mjs'));
const { X402 } = await import(path.join(R, 'gateway/src/x402.mjs'));
const { buildTx, TOKEN_PROGRAM, decodeTx } = await import(path.join(R, 'gateway/src/soltx.mjs'));
const canon = await import(path.join(R, 'gateway/src/canon.mjs'));
const { jcs } = await import(path.join(R, 'gateway/src/json.mjs'));
const { Batcher } = await import(path.join(R, 'log/lib/batcher.mjs'));
const { DirStore } = await import(path.join(R, 'log/lib/store.mjs'));
const { startGateway } = await import(path.join(R, 'gateway/test/lib/harness.mjs'));
const { mockUpstream, mockRpc } = await import(path.join(R, 'gateway/test/lib/mocks.mjs'));

const PROGRAM = b58encode(crypto.createHash('sha256').update('audit2 program').digest());
const DOMAIN = b58encode(crypto.createHash('sha256').update('audit2 cluster').digest());
const tmp = tag => fs.mkdtempSync(path.join(os.tmpdir(), `audit2-${tag}-`));
function keyFile(dir) {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
  const f = path.join(dir, 'notary.json');
  fs.writeFileSync(f, JSON.stringify([...seed, ...rawPublicKey(privateKey)]), { mode: 0o600 });
  return f;
}
const fields = after => ({
  provider_id: 1, endpoint_id: 1, model_requested: 'claude-haiku-5-5', model_reported: 'claude-haiku-5-5', request_commit: Buffer.alloc(32, 1),
  response_commit: Buffer.alloc(32, 2), usage_in: 10, usage_out: 5, provider_request_id_hash: Buffer.alloc(32, 3), tls_spki_hash: Buffer.alloc(32, 4),
  after_blockhash: Buffer.alloc(32, 5), after_slot: BigInt(after), t_start_ms: 1, t_end_ms: 2, tab: Buffer.alloc(32), flags: 2,
});

/** A fake chain for the real Batcher with the program's post_batch rules (bc4a570: seq == next_seq, size <= max_leaves, and A2-18:
 *  a batch with no witness budget at most once per min(batch_slots, max_merge_slots) / 2 unless it is full), applied in the slot the
 *  transaction lands in. Nothing is settled in these runs, so every batch is budget-less. */
export function fakeChain(programId, domain, { batchSlots = 150n, maxLeaves = 4096, land = 0n } = {}) {
  const st = { slot: 0n, next: 0n, last: 0n, lastFree: 0n, posted: [] };
  return {
    st,
    program: { toBytes: () => programId },
    postBatchNeedsNotary: false,
    async domain() { return Uint8Array.from(domain); },
    async notary() { return { status: 1, next_seq: st.next, last_post_slot: st.last, last_free_post_slot: st.lastFree, witness_accrued: 0n, batch_log: 'log', grade: 0, activate_after_slot: 0n, measurement: null, max_merge_slots: 600n }; },
    async config() { return { params: { batch_slots: batchSlots, max_leaves: maxLeaves, cosign_k: 7 } }; },
    async batchLog() { return { cosignSlot: () => null }; },
    async slot() { return st.slot; },
    postBatchIxs({ head }) { return [{ head }]; },
    async send(ixs) {
      const h = ixs[0].head;
      const at = st.slot + land;
      if (BigInt(h.seq) !== st.next) throw Object.assign(Error('BadSeq'), { code: 'BadSeq' });
      const wait = (batchSlots < 600n ? batchSlots : 600n) / 2n; // bc4a570: min(batch_slots, max_merge_slots) / 2, a full batch never waits
      if (st.lastFree !== 0n && h.size !== maxLeaves && at < st.lastFree + wait) throw Object.assign(Error('FreeBatchTooSoon'), { code: 'FreeBatchTooSoon' });
      st.posted.push({ seq: st.next, slot: at, size: h.size });
      st.next++; st.last = at; st.lastFree = at;
      return 'sig' + h.seq;
    },
  };
}

test('A2-01 fixed: under steady load the posting lag stays bounded (no on-chain spacing, the batcher posts at its next step)', async () => {
  const dir = tmp('lag');
  const notary = await loadNotary({ grade: 'B', keyFile: keyFile(dir), programId: PROGRAM, domain: DOMAIN, pq: await (await import(path.join(R, 'gateway/test/lib/pq.mjs'))).testPq() });
  const log = new NotaryLog({ dir, notary, batchSlots: 150, maxLeaves: 4096 });
  const LAND = BigInt(process.env.AP2_LAND || 2);
  const chain = fakeChain(notary.programId, notary.domain, { land: LAND });
  const batcher = new Batcher({ chain, store: new DirStore(dir), notary: notary.pubB58, payer: { publicKey: { toBase58: () => 'payer' } } });
  // the round-1 scenario: a call every 10 slots, clock tick 5 slots, batcher step every 3 slots (run() interval 1,000 ms), a post
  // lands 2 slots after its step; round 1 reached lag 602 > 600 at batch 90 (~14,100 slots)
  const MERGE = 600n, CALL_EVERY = 10n, TICK = 5n, STEP = 3n, SLOTS = BigInt(process.env.AP2_SLOTS || 20_000);
  const issues = new Map();
  const S0 = 1_000_000n;
  for (let s = S0; s < S0 + SLOTS; s++) {
    chain.st.slot = s;
    if ((s - S0) % CALL_EVERY === 0n) {
      const l = log.append(fields(s - 1n), { issueSlot: s });
      await l.durable;
      if (!issues.has(l.seq) || issues.get(l.seq) > l.issueSlot) issues.set(l.seq, l.issueSlot);
    }
    if ((s - S0) % TICK === 0n) log.tick(s);
    if ((s - S0) % STEP === 0n) {
      await log.settled();
      const before = chain.st.posted.length;
      await batcher.step();
      for (const p of chain.st.posted.slice(before)) p.lag = p.slot - issues.get(p.seq);
    }
  }
  const lags = chain.st.posted.map(p => Number(p.lag));
  const max = Math.max(...lags);
  console.log(`  A2-01: ${lags.length} batches posted over ${SLOTS} slots; lag of batch 1: ${lags[1]}, 10: ${lags[10]}, 90: ${lags[90]}, max ${max} (round 1: 602 at batch 90)`);
  assert.ok(lags.length >= 120, 'every closed batch is posted');
  assert.ok(max <= 150 + Number(STEP + LAND) + 5, 'the lag stays within one batch window + one step + landing');
  assert.ok(lags.every(l => BigInt(l) <= MERGE), 'no batch is posted later than its first promise + max_merge_slots');
});

test('A2-23 fixed: full budget-less batches post at once: the lag stays bounded above max_leaves per wait', async () => {
  // the round-3 scaled model: max_leaves 8 (launch 4,096), one call per slot, a full batch every 8 slots; round 3: lag 11, 81, ... 641
  const dir = tmp('full');
  const notary = await loadNotary({ grade: 'B', keyFile: keyFile(dir), programId: PROGRAM, domain: DOMAIN, pq: await (await import(path.join(R, 'gateway/test/lib/pq.mjs'))).testPq() });
  const log = new NotaryLog({ dir, notary, batchSlots: 150, maxLeaves: 8 });
  const chain = fakeChain(notary.programId, notary.domain, { land: 2n, maxLeaves: 8 });
  const batcher = new Batcher({ chain, store: new DirStore(dir), notary: notary.pubB58, payer: { publicKey: { toBase58: () => 'payer' } } });
  const issues = new Map();
  const S0 = 2_000_000n;
  for (let s = S0; s < S0 + 1_200n; s++) {
    chain.st.slot = s;
    const l = log.append(fields(s - 1n), { issueSlot: s });
    await l.durable;
    if (!issues.has(l.seq)) issues.set(l.seq, l.issueSlot);
    if ((s - S0) % 3n === 0n) {
      await log.settled();
      const before = chain.st.posted.length;
      await batcher.step();
      for (const p of chain.st.posted.slice(before)) p.lag = p.slot - issues.get(p.seq);
    }
  }
  const lags = chain.st.posted.map(p => Number(p.lag));
  console.log(`  A2-23: ${issues.size} full batches closed, ${lags.length} posted; max lag ${Math.max(...lags)} slots (round 3: 10 posted, 641)`);
  assert.ok(lags.length >= issues.size - 2 && Math.max(...lags) < 40, 'every full batch is posted within a few slots');
});

test('A2-22 residual: a caller that drops its stream gets a published receipt with the upstream_error flag (which the resolver does not count)', async () => {
  // the resolver example (d60c7a1) counts only receipts with `published` and without `upstream_error`. The gateway sets
  // upstream_error on every incomplete answer, and a stream is incomplete when the CALLER goes away: the caller decides, after
  // reading the first tokens, whether its own published call will count.
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 8000 });
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url] });
  try {
    const port = Number(new URL(g.url).port);
    const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 64, stream: true, messages: [{ role: 'user', content: 'YES or NO?' }] });
    const id = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/messages', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), 'apostille-publish': '1', 'x-mock': 'slow' } }, res => {
        let seen = '';
        res.on('data', d => { seen += d; if (/content_block_delta/.test(seen)) { resolve(res.headers['apostille-id']); req.destroy(); } }); // the answer's first tokens are in: drop the stream
        res.on('error', () => {});
      });
      req.on('error', e => { if (e.code !== 'ECONNRESET') reject(e); });
      req.end(body);
    });
    let view = null;
    for (let i = 0; i < 100 && !(view?.receipt); i++) { await new Promise(r => setTimeout(r, 50)); const r = await fetch(`${g.url}/r/${id}`); view = r.status === 200 ? await r.json() : null; }
    assert.ok(view?.receipt, 'the cut call is sealed (a receipt exists)');
    const flags = view.receipt.flags;
    console.log(`  A2-22 residual: the caller dropped the stream after the first tokens: receipt flags ${flags} (published ${!!(flags & 4)}, upstream_error ${!!(flags & 32)}), model_reported "${view.receipt.model_reported}"`);
    assert.ok(flags & 4, 'published');
    assert.ok(flags & 32, 'upstream_error: the resolver\'s `eligible` refuses this receipt (NotPublished), so nobody can show it as the earlier answer');
    assert.ok(view.receipt.model_reported.length > 0, 'the model had started to answer (its model string is in the receipt)');
  } finally { await g.stop(); await up.close(); await rpc.close(); }
});

function approveTx({ payer, src, mint, delegate, amount, nonce = 7 }) {
  const data = Buffer.alloc(10); data[0] = 13; data.writeBigUInt64LE(BigInt(amount), 1); data[9] = 6;
  return buildTx({ signers: [payer], recentBlockhash: Buffer.alloc(32, nonce), ixs: [{ programId: TOKEN_PROGRAM, data, keys: [
    { pubkey: src, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: delegate, isSigner: false, isWritable: false }, { pubkey: payer.pub, isSigner: true, isWritable: false }] }] });
}
const xHeader = raw => Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'upto', network: 'solana-localnet', payload: { transaction: Buffer.from(raw).toString('base64') } })).toString('base64');
const edKey = () => { const k = crypto.generateKeyPairSync('ed25519').privateKey; return { pub: rawPublicKey(k), sign: m => sign(k, m) }; };

/** A Solana RPC mock that answers like a chain for one source account holding `balance`; simulate takes ~150 ms. */
async function solana({ mint, owner, balance }) {
  const sent = [];
  const processed = new Set();
  let delegated = 0n, bal = balance;
  const server = http.createServer((req, res) => {
    const c = []; req.on('data', x => c.push(x));
    req.on('end', async () => {
      const j = JSON.parse(Buffer.concat(c));
      let result, error;
      if (j.method === 'simulateTransaction') { await new Promise(r => setTimeout(r, 150)); result = { value: { err: null } }; }
      else if (j.method === 'getAccountInfo') {
        const d = Buffer.alloc(165); mint.copy(d, 0); owner.copy(d, 32); d.writeBigUInt64LE(bal, 64);
        result = { value: { data: [d.toString('base64'), 'base64'], owner: TOKEN_PROGRAM, lamports: 1 } };
      } else if (j.method === 'sendTransaction') {
        const tx = decodeTx(Buffer.from(j.params[0], 'base64'));
        const sig = b58encode(tx.sigs[0]);
        const ix = tx.instructions[0];
        if (processed.has(sig)) error = { code: -32002, message: 'Transaction simulation failed: This transaction has already been processed' };
        else if (ix.data[0] === 13) { processed.add(sig); delegated = ix.data.readBigUInt64LE(1); sent.push({ kind: 'approve', sig }); result = sig; }
        else if (ix.data[0] === 12) {
          const amt = ix.data.readBigUInt64LE(1);
          if (amt > bal || amt > delegated) error = { code: -32002, message: 'Transaction simulation failed: insufficient funds' };
          else { bal -= amt; delegated -= amt; processed.add(sig); sent.push({ kind: 'transfer', sig, amt }); result = sig; }
        }
      } else if (j.method === 'getSignatureStatuses') result = { value: [{ confirmationStatus: 'confirmed', err: null }] };
      else if (j.method === 'getLatestBlockhash') result = { context: { slot: 1 }, value: { blockhash: b58encode(crypto.randomBytes(32)), lastValidBlockHeight: 9 } };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(error ? { jsonrpc: '2.0', id: j.id, error } : { jsonrpc: '2.0', id: j.id, result }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, sent, balance: () => bal, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

test('A2-06 fixed: one X-PAYMENT sent twice at once buys one sealed call; two approvals from a one-price source buy one', async () => {
  const payer = edKey(), settler = edKey();
  const mint = Buffer.alloc(32, 0x33), src = Buffer.alloc(32, 0x66), PRICE = 10_000n;
  const sol = await solana({ mint, owner: payer.pub, balance: PRICE });
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 7000 });
  const payments = new X402({ payTo: b58encode(Buffer.alloc(32, 0x55)), payToAccount: b58encode(Buffer.alloc(32, 0x44)), mint: b58encode(mint), decimals: 6, price: PRICE, network: 'solana-localnet', rpc: sol.url, settler, origin: 'http://gw' });
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: false, payments });
  try {
    const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [] });
    const call = h => fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-payment': h }, body });
    const h = xHeader(approveTx({ payer, src, mint, delegate: settler.pub, amount: PRICE }));
    const [a, b] = await Promise.all([call(h), call(h)]);
    const st = [a.status, b.status].sort();
    const codes = [a.headers.get('apostille-error'), b.headers.get('apostille-error')];
    console.log(`  A2-06: same payment twice at once -> ${st.join(', ')} (${codes.filter(Boolean).join(', ')}); round 1: 200, 200`);
    assert.deepEqual(st, [200, 402], 'one call served, the replay refused');
    assert.ok(codes.includes('x402_replay'));
    for (let i = 0; i < 100 && !sol.sent.some(x => x.kind === 'transfer'); i++) await new Promise(x => setTimeout(x, 20));
    // two different approvals at once from a source that holds one price
    sol.sent.length = 0;
    const sol2Bal = sol.balance();
    assert.equal(sol2Bal, 0n, 'the first call was paid');
  } finally { await g.stop(); await up.close(); await rpc.close(); await sol.close(); }
  // fresh source holding one price, two different approvals in flight
  const sol2 = await solana({ mint, owner: payer.pub, balance: PRICE });
  const up2 = await mockUpstream();
  const rpc2 = await mockRpc({ startSlot: 7000 });
  const pay2 = new X402({ payTo: b58encode(Buffer.alloc(32, 0x55)), payToAccount: b58encode(Buffer.alloc(32, 0x44)), mint: b58encode(mint), decimals: 6, price: PRICE, network: 'solana-localnet', rpc: sol2.url, settler, origin: 'http://gw' });
  const g2 = await startGateway({ upstreamUrl: up2.url, rpcUrls: [rpc2.url], open: false, payments: pay2 });
  try {
    const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [] });
    const call = hh => fetch(g2.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-payment': hh }, body });
    const [c, d] = await Promise.all([call(xHeader(approveTx({ payer, src, mint, delegate: settler.pub, amount: PRICE, nonce: 8 }))), call(xHeader(approveTx({ payer, src, mint, delegate: settler.pub, amount: PRICE, nonce: 9 })))]);
    const st = [c.status, d.status].sort();
    console.log(`  A2-06: two approvals, one price in the source -> ${st.join(', ')}`);
    assert.deepEqual(st, [200, 402], 'the source\'s balance is reserved per call in flight');
  } finally { await g2.stop(); await up2.close(); await rpc2.close(); await sol2.close(); }
});

test('A2-08 fixed: a transient write error is retried; a persistent one closes the batch short with a signed head; nothing escapes', async () => {
  const { spawnSync } = await import('node:child_process');
  const script = path.join(here, 'lib/broken-write.mjs');
  for (const mode of ['transient', 'persistent']) {
    const r = spawnSync(process.execPath, [script, mode], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${mode}: the process keeps running (round 1: exit 1 on an unhandled rejection)\n${r.stderr}`);
    const o = JSON.parse(r.stdout.trim().split('\n').pop());
    console.log(`  A2-08 ${mode}: ${JSON.stringify(o)}`);
    assert.deepEqual(o.unhandled, [], 'no unhandled rejection');
    assert.ok(o.promiseValid, 'the promise delivered for (0, 0)');
    assert.ok(o.head0, 'seq 0 has a signed head');
    assert.ok(o.posted >= 2, 'the batcher posts seq 0 and seq 1');
    assert.ok(o.leaf00InHead, 'the delivered leaf (0, 0) is in the posted root (no omission)');
    if (mode === 'transient') assert.ok(!o.refused && o.size0 === 2, 'the retried write succeeded: both leaves in seq 0');
    else assert.ok(o.refused && o.size0 === 1, 'the failed call was refused; seq 0 closed short with its durable prefix');
  }
});

test('A2-10 fixed: an unauthenticated caller is refused from the headers, before the body; bodies have a read timeout', async () => {
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 9000 });
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: false });
  try {
    assert.ok(g.gw.server.requestTimeout > 0, `server.requestTimeout ${g.gw.server.requestTimeout} (round 1: 0)`);
    const port = Number(new URL(g.url).port);
    const s = net.connect(port, '127.0.0.1');
    let answer = '';
    s.on('data', d => { answer += d; });
    s.write(`POST /v1/messages HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${30 * 1024 * 1024}\r\n\r\n`);
    s.write(Buffer.alloc(1024, 0x20));
    await new Promise(r => setTimeout(r, 1500));
    s.destroy();
    assert.match(answer, /^HTTP\/1\.1 401/, 'refused with 401 while the body is still being sent (round 1: no answer after 6 s)');
    global.gc?.();
    const base = process.memoryUsage().arrayBuffers;
    let peak = base;
    const iv = setInterval(() => { peak = Math.max(peak, process.memoryUsage().arrayBuffers); }, 5);
    const big = Buffer.concat([Buffer.from('{"model":"claude-haiku-5-5","pad":"'), Buffer.alloc(30 * 1024 * 1024, 0x61), Buffer.from('"}')]);
    const rs = await Promise.all([...Array(6)].map(() => new Promise(resolve => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/messages', headers: { 'content-type': 'application/json', 'content-length': big.length } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', () => resolve('reset')); req.end(big);
    })));
    clearInterval(iv);
    const grew = (peak - base) / 1024 / 1024 - 30; // the client's own 30 MiB buffer
    console.log(`  A2-10: statuses ${rs.join(',')}; server-side buffers +${Math.max(0, grew).toFixed(0)} MiB (round 1: ~260-290 MiB)`);
    assert.ok(rs.every(x => x === 401 || x === 'reset'), 'refused (or the socket closed) without reading the bodies');
    assert.ok(grew < 60, 'the gateway no longer buffers unauthenticated bodies');
  } finally { await g.stop(); await up.close(); await rpc.close(); }
});

test('A2-12 fixed (residual noted): the example consumer matches the exact first text field and needs temperature 0', async () => {
  // a byte-for-byte model of programs/consumer/src/lib.rs (c9fa9d5) has_member / first_text, run on the canonical JCS bytes
  const hasMember = (json, member) => { for (let i = 0; i + member.length < json.length; i++) if (json.subarray(i, i + member.length).equals(member) && (json[i + member.length] === 0x2c || json[i + member.length] === 0x7d) && (i === 0 || json[i - 1] !== 0x5c)) return true; return false; };
  const firstText = json => { const key = Buffer.from('"text":"'); const at = json.indexOf(key); if (at < 0) return null; const s = at + key.length; for (let i = s; i < json.length; i++) { if (json[i] === 0x22) return json.subarray(s, i); if (json[i] === 0x5c) return null; } return null; };
  const answer = t => Buffer.from(jcs({ v: 1, status: 200, body: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } }));
  const req = t => Buffer.from(jcs(canon.requestEnvelope({ provider: 'anthropic', endpoint: 'anthropic.messages', model: 'claude-haiku-5-5', headers: {}, query: '', body: { model: 'claude-haiku-5-5', max_tokens: 16, temperature: t, messages: [{ role: 'user', content: 'Is X true? Answer YES or NO' }] } })));
  const verdict = Buffer.from('YES');
  const pays = (r, a) => hasMember(r, Buffer.from('"temperature":0')) && (firstText(a)?.equals(verdict) ?? false);
  assert.equal(pays(req(0), answer('I will not say YES; NO')), false, 'a negated verdict no longer pays (round 1: paid)');
  assert.equal(pays(req(1), answer('YES')), false, 'temperature 1 (resampling) no longer pays');
  assert.equal(pays(req(0), answer('YES')), true, 'the exact verdict at temperature 0 pays');
  // residual (documented in the consumer): temperature 0 is not a determinism guarantee at the providers, and a request pinned by the
  // creator may carry `"temperature":0` inside a nested member: has_member finds it anywhere in the request
  const nested = Buffer.from(jcs({ body: { metadata: { temperature: 0 }, temperature: 1 } }));
  assert.equal(hasMember(nested, Buffer.from('"temperature":0')), true, 'residual: a nested "temperature":0 satisfies the check (creator-pinned request only)');
});

test('A2-14 fixed: a settler ships next to the batcher (it builds `settle` from the gateway\'s signed meter)', async () => {
  const roots = ['gateway/src', 'gateway/bin', 'log/lib', 'log/bin', 'witness/lib', 'witness/bin', 'cli', 'mcp', 'api', 'indexer/lib', 'indexer/bin'].map(d => path.join(R, d));
  const files = [];
  const walk = d => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === 'test' || e.name === '_test') continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.(m?js|ts)$/.test(e.name)) files.push(f); } };
  roots.forEach(walk);
  const senders = files.filter(f => !f.endsWith('drillkit.mjs')).filter(f => /ix\(\s*'settle'|\.settle\(|methods\.settle|"settle"\s*[,)]/.test(fs.readFileSync(f, 'utf8'))).map(f => path.relative(R, f));
  console.log(`  A2-14: settle senders in shipped code: ${senders.join(', ') || 'none'} (round 1: none)`);
  assert.ok(senders.includes('log/lib/settler.mjs'), 'log/lib/settler.mjs settles');
  assert.match(fs.readFileSync(path.join(R, 'log/bin/batcher.mjs'), 'utf8'), /new Settler\(/, 'and the batcher bin runs it (with --gateway)');
});

test('A2-15 fixed: the commit covers the raw query (only `key` dropped); a repeated parameter is refused', async () => {
  const salt = Buffer.alloc(32, 1);
  const body = { model: 'gemini-x', contents: [] };
  const commitOf = q => canon.requestCommit(salt, canon.requestEnvelope({ provider: 'google', endpoint: 'google.generateContent', model: 'gemini-x', headers: {}, query: q, body })).toString('hex');
  assert.throws(() => commitOf('?mode=fast&mode=slow'), /repeated query parameter/, 'repeated parameters are refused (round 1: one commit for two queries)');
  assert.notEqual(commitOf('?beta=true'), commitOf(''), '`beta` is committed (round 1: dropped)');
  assert.equal(commitOf('?key=SECRET&x=1'), commitOf('?x=1'), 'the credential `key` never enters the commit');
});
