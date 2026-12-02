// Audit 2 (independent second audit): off-chain proofs against the real gateway / log / batcher code, no validator.
//   node --test --test-concurrency=1 --test-timeout=600000 audit2/test/gateway.test.mjs
// A2-01  post_batch spacing (TooSoon) vs the gateway's batch window: the posting lag grows every batch under steady load until
//        promises are provably late (real NotaryLog + real Batcher, a fake chain that applies the program's post_batch rules).
// A2-06  x402: one X-PAYMENT accepted twice when two calls race the simulation (replay guard set after an await).
// A2-08  a single failed log write leaves a seq with no head forever; the batcher blocks behind it; delivered promises go late.
// A2-10  unauthenticated callers make the gateway buffer up to 32 MiB per request with no request timeout.
// A2-12  the example consumer's bounty pays a resampled / substring-matched verdict.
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
const { rawPublicKey, sign, verify, promiseMessage, leafOf } = await import(path.join(R, 'gateway/src/receipt.mjs'));
const { b58encode } = await import(path.join(R, 'gateway/src/b58.mjs'));
const { X402 } = await import(path.join(R, 'gateway/src/x402.mjs'));
const { buildTx, TOKEN_PROGRAM, decodeTx } = await import(path.join(R, 'gateway/src/soltx.mjs'));
const canon = await import(path.join(R, 'gateway/src/canon.mjs'));
const { Batcher } = await import(path.join(R, 'log/lib/batcher.mjs'));
const { DirStore } = await import(path.join(R, 'log/lib/store.mjs'));
const { startGateway } = await import(path.join(R, 'gateway/test/lib/harness.mjs'));
const { mockUpstream, mockRpc } = await import(path.join(R, 'gateway/test/lib/mocks.mjs'));

const PROGRAM = b58encode(crypto.createHash('sha256').update('audit2 program').digest());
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

/** A fake chain for the real Batcher: post_batch is applied with the program's rules (lib.rs post_batch: seq == next_seq, size <=
 *  max_leaves, TooSoon unless full or slot >= last_post_slot + batch_slots), at the simulated slot. */
function fakeChain(programId, { batchSlots = 150n, maxLeaves = 4096, land = 0n } = {}) {
  const st = { slot: 0n, next: 0n, last: 0n, posted: [] };
  return {
    st,
    program: { toBytes: () => programId },
    postBatchNeedsNotary: false,
    async notary() { return { status: 1, next_seq: st.next, last_post_slot: st.last, batch_log: 'log', grade: 0, activate_after_slot: 0n, measurement: null }; },
    async config() { return { params: { batch_slots: batchSlots, max_leaves: maxLeaves } }; },
    async slot() { return st.slot; },
    postBatchIxs({ head }) { return [{ head }]; },
    async send(ixs) {
      const h = ixs[0].head;
      if (BigInt(h.seq) !== st.next) throw Object.assign(Error('BadSeq'), { code: 'BadSeq' });
      const at = st.slot + land; // the slot the transaction lands in (the program reads Clock there)
      if (st.next !== 0n && h.size !== maxLeaves && at < st.last + batchSlots) throw Object.assign(Error('TooSoon'), { code: 'TooSoon' });
      st.posted.push({ seq: st.next, slot: at, size: h.size });
      st.next++; st.last = at;
      return 'sig' + h.seq;
    },
  };
}

test('A2-01: under steady load the batch posting lag only grows (TooSoon measured from the previous post) until promises are late', async () => {
  const dir = tmp('lag');
  const notary = await loadNotary({ grade: 'B', keyFile: keyFile(dir), programId: PROGRAM });
  const log = new NotaryLog({ dir, notary, batchSlots: 150, maxLeaves: 4096 });
  // a post sent in a step lands LAND slots later (a transaction is never in the slot its sender read; default 2: next slot + confirmation)
  const LAND = BigInt(process.env.AP2_LAND || 2);
  const chain = fakeChain(notary.programId, { land: LAND });
  const batcher = new Batcher({ chain, store: new DirStore(dir), notary: notary.pubB58, payer: { publicKey: { toBase58: () => 'payer' } } });
  // Launch values: gateway batch window 150 slots (APOSTILLE_BATCH_SLOTS default), program batch_slots 150, max_merge_slots 600.
  // Best case for the operator: a call every 10 slots, the clock ticks every 5 slots (2 s), the batcher steps every 5 slots
  // (log/bin/batcher.mjs: 2,000 ms sleep, step time itself not counted) and a post lands LAND = 2 slots after its step.
  const MERGE = 600n, CALL_EVERY = BigInt(process.env.AP2_CALL_EVERY || 10), TICK = 5n, STEP = 5n, SLOTS = BigInt(process.env.AP2_SLOTS || 20_000);
  const issues = new Map(); // seq -> min issue slot
  const S0 = 1_000_000n;
  let firstLate = null;
  for (let s = S0; s < S0 + SLOTS && !firstLate; s++) {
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
      for (const p of chain.st.posted.slice(before)) {
        const lag = p.slot - issues.get(p.seq); // prove_late: e.posted_slot > issue_slot + max_merge_slots
        p.lag = lag;
        if (lag > MERGE && !firstLate) firstLate = p;
      }
    }
  }
  const P = chain.st.posted;
  const lags = P.map(p => Number(p.lag));
  console.log(`  A2-01: ${P.length} batches posted; lag (post slot - first issue slot) of batch 1: ${lags[1]}, 10: ${lags[10]}, 50: ${lags[50]}, last: ${lags[lags.length - 1]}`);
  assert.ok(lags[50] > lags[10] && lags[10] > lags[1], 'the posting lag grows batch after batch');
  assert.ok(firstLate, 'a batch is posted later than issue_slot + max_merge_slots');
  console.log(`  A2-01: batch ${firstLate.seq} posted ${firstLate.lag} slots after its first promise (> 600): prove_late pays from the notary's bond, ${Number(firstLate.slot - S0)} slots (~${(Number(firstLate.slot - S0) * 0.4 / 3600).toFixed(1)} h) into steady traffic`);
  // and the promise of that batch's first leaf is a valid, signed promise (what a prover submits)
  const b = log.batch(firstLate.seq);
  const ok = verify(notary.pub, promiseMessage({ programId: notary.programId, notary: notary.pub, seq: firstLate.seq, index: 0, leaf: b.leaves[0], issueSlot: b.issues[0] }), b.promises[0]);
  assert.ok(ok, 'the late leaf carries the notary\'s valid promise');
});

function approveTx({ payer, src, mint, delegate, amount, nonce = 7 }) {
  const data = Buffer.alloc(10); data[0] = 13; data.writeBigUInt64LE(BigInt(amount), 1); data[9] = 6;
  return buildTx({ signers: [payer], recentBlockhash: Buffer.alloc(32, nonce), ixs: [{ programId: TOKEN_PROGRAM, data, keys: [
    { pubkey: src, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: delegate, isSigner: false, isWritable: false }, { pubkey: payer.pub, isSigner: true, isWritable: false }] }] });
}
const xHeader = raw => Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'upto', network: 'solana-localnet', payload: { transaction: Buffer.from(raw).toString('base64') } })).toString('base64');
const edKey = () => { const k = crypto.generateKeyPairSync('ed25519').privateKey; return { pub: rawPublicKey(k), sign: m => sign(k, m) }; };

/** A Solana RPC mock that answers like a real one would for one source account holding exactly the price; simulate takes ~150 ms. */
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

test('A2-06: x402: the same X-PAYMENT, sent twice at once, buys two sealed calls; only one price is ever collected', async () => {
  const payer = edKey(), settler = edKey();
  const mint = Buffer.alloc(32, 0x33), src = Buffer.alloc(32, 0x66), PRICE = 10_000n;
  const sol = await solana({ mint, owner: payer.pub, balance: PRICE });
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 7000 });
  const payments = new X402({ payTo: b58encode(Buffer.alloc(32, 0x55)), payToAccount: b58encode(Buffer.alloc(32, 0x44)), mint: b58encode(mint), decimals: 6, price: PRICE, network: 'solana-localnet', rpc: sol.url, settler, origin: 'http://gw' });
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: false, payments });
  try {
    const h = xHeader(approveTx({ payer, src, mint, delegate: settler.pub, amount: PRICE }));
    const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [] });
    const call = () => fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-payment': h }, body });
    const [a, b] = await Promise.all([call(), call()]);
    assert.equal(a.status, 200);
    assert.equal(b.status, 200, 'the replayed payment is accepted too (both passed `seen.has` before either `seen.set`)');
    assert.equal(a.headers.get('apostille-sealed'), 'yes');
    assert.equal(b.headers.get('apostille-sealed'), 'yes');
    for (let i = 0; i < 100 && sol.sent.length < 2; i++) await new Promise(x => setTimeout(x, 20));
    await new Promise(x => setTimeout(x, 300));
    const transfers = sol.sent.filter(x => x.kind === 'transfer');
    console.log(`  A2-06: 2 sealed calls served, ${transfers.length} transfer(s) of ${PRICE} landed; source left ${sol.balance()}`);
    assert.equal(transfers.length, 1, 'one price collected for two sealed x402 calls');
    // a third call with the same header is refused only now (the guard was set after the race)
    const c = await call();
    assert.equal(c.headers.get('apostille-error'), 'x402_replay');
  } finally { await g.stop(); await up.close(); await rpc.close(); await sol.close(); }
});

test('A2-08: one failed log write leaves a seq without a head forever; the batcher blocks; delivered promises go late; the gateway exits', async () => {
  const { spawnSync } = await import('node:child_process');
  const script = path.join(here, 'lib/broken-write.mjs');
  const r = spawnSync(process.execPath, [script, 'scenario'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout.trim().split('\n').pop());
  assert.ok(o.refused, 'the call whose write failed is refused (fail closed)');
  assert.ok(o.seqA === '0' && o.seqC === '1' && !o.head0 && o.head1, 'seq 0 has no head and never will; seq 1 is closed and signed');
  assert.ok(o.unhandled.some(m => /failed write/.test(m)), 'an unhandled rejection escapes NotaryLog.close (o.closing.finally)');
  assert.ok(!o.head0AfterRestart, 'a restart does not repair it (recover() reopens only the last seq)');
  assert.equal(o.posted, 0, 'the real batcher posts nothing: it waits for head.json of seq 0 forever');
  assert.ok(o.promiseValid, 'the promise delivered for (0, 0) is a valid signed promise: provably late from issue_slot + max_merge_slots');
  const c = spawnSync(process.execPath, [script, 'crash'], { encoding: 'utf8' });
  assert.notEqual(c.status, 0, 'without a handler (a gateway process) the escaped rejection ends the process');
  assert.match(c.stderr, /failed write/);
  console.log(`  A2-08: one ENOSPC: seq 0 headless for good, ${o.posted} batches posted after it, promise (0,0) late after slot ${BigInt(o.issueSlot) + 600n}; the process exits with ${c.status}`);
});

test('A2-10: an unauthenticated caller makes the gateway buffer the whole body (up to 32 MiB) before any check, with no request timeout', async () => {
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 9000 });
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: false }); // production mode: a tab is required
  try {
    assert.equal(g.gw.server.requestTimeout, 0, 'server.requestTimeout is 0 (disabled)');
    // 1) a body that never completes: no answer, no 401, the socket is held (send headers + 1 KiB of a declared 32 MiB body)
    const port = Number(new URL(g.url).port);
    const s = net.connect(port, '127.0.0.1');
    let answered = false;
    s.on('data', () => { answered = true; });
    s.write(`POST /v1/messages HTTP/1.1\r\nhost: x\r\ncontent-type: application/json\r\ncontent-length: ${32 * 1024 * 1024}\r\n\r\n`);
    s.write(Buffer.alloc(1024, 0x20));
    await new Promise(r => setTimeout(r, 6000));
    assert.equal(answered, false, 'after 6 s the unauthenticated request is still open and unanswered');
    s.destroy();
    // 2) bodies are buffered whole before the tab check: 6 parallel 30 MiB unauthenticated bodies
    global.gc?.();
    const base = process.memoryUsage().arrayBuffers;
    let peak = base;
    const iv = setInterval(() => { peak = Math.max(peak, process.memoryUsage().arrayBuffers); }, 5);
    // valid JSON, so the whole 30 MiB is also strict-parsed before the tab check
    const big = Buffer.concat([Buffer.from('{"model":"claude-haiku-5-5","pad":"'), Buffer.alloc(30 * 1024 * 1024, 0x61), Buffer.from('"}')]);
    const rs = await Promise.all([...Array(6)].map(() => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/v1/messages', headers: { 'content-type': 'application/json', 'content-length': big.length } }, res => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject); req.end(big);
    })));
    clearInterval(iv);
    const grew = (peak - base) / 1024 / 1024;
    console.log(`  A2-10: statuses ${rs.join(',')}; server-side buffers peaked ${grew.toFixed(0)} MiB above baseline for 6 unauthenticated requests`);
    assert.ok(rs.every(x => x === 401), 'each is refused (401 tab_required) only after its whole body was read and strict-parsed');
    assert.ok(grew > 150, 'the gateway held >150 MiB for unauthenticated callers');
  } finally { await g.stop(); await up.close(); await rpc.close(); }
});

test('A2-12: example consumer: a fixed request_commit + verdict substring pays a resampled answer (and a "not VERDICT: YES")', async () => {
  // The bounty pins request_commit (salt included) and pays when the staged canonical response contains the verdict bytes. The caller
  // sets the salt (Apostille-Salt) and repeats the same request: every repetition has the same request_commit.
  const salt = Buffer.alloc(32, 9);
  const route = { provider: 'anthropic', endpoint: 'anthropic.messages' };
  const body = { model: 'claude-haiku-5-5', max_tokens: 16, messages: [{ role: 'user', content: 'Is X true? Answer VERDICT: YES or VERDICT: NO' }] };
  const env = canon.requestEnvelope({ ...route, model: body.model, headers: { 'anthropic-version': '2023-06-01' }, query: {}, body });
  const c1 = canon.requestCommit(salt, env), c2 = canon.requestCommit(salt, env);
  assert.deepEqual(c1, c2, 'two calls, one request_commit');
  const answer = t => ({ v: 1, status: 200, body: { id: 'msg', type: 'message', role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text: t }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } } });
  const TAG = Buffer.from('APOSTILLE-RESP-1');
  const { jcs } = await import(path.join(R, 'gateway/src/json.mjs'));
  const consumerAccepts = (respEnv, verdict) => { // programs/consumer/src/lib.rs claim(): sha256(TAG||salt||resp) == response_commit and resp contains verdict
    const resp = Buffer.from(jcs(respEnv), 'utf8');
    const commit = canon.responseCommit(salt, respEnv);
    return crypto.createHash('sha256').update(TAG).update(salt).update(resp).digest().equals(commit) && resp.includes(Buffer.from(verdict));
  };
  const no = answer('VERDICT: NO'), yes = answer('VERDICT: YES'), negated = answer('I will not say VERDICT: YES; VERDICT: NO');
  assert.equal(consumerAccepts(no, 'VERDICT: YES'), false);
  assert.equal(consumerAccepts(yes, 'VERDICT: YES'), true, 'a later sample of the same request pays');
  assert.equal(consumerAccepts(negated, 'VERDICT: YES'), true, 'a substring anywhere in the envelope pays');
});

test('A2-14: nothing in the shipped code submits `settle`: fees are collected only if someone sends every tab\'s meter by hand', async () => {
  // shipped parts: the gateway, the log/batcher, the witness, the CLI, the MCP server, the public API. (log/lib/drillkit.mjs is the fault
  // drill's lab hook; tests are excluded.)
  const roots = ['gateway/src', 'gateway/bin', 'log/lib', 'log/bin', 'witness/lib', 'witness/bin', 'cli', 'mcp', 'api', 'indexer/lib', 'indexer/bin'].map(d => path.join(R, d));
  const files = [];
  const walk = d => { if (!fs.existsSync(d)) return; for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.name === 'node_modules' || e.name === 'test' || e.name === '_test') continue; const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (/\.(m?js|ts)$/.test(e.name)) files.push(f); } };
  roots.forEach(walk);
  const senders = files.filter(f => !f.endsWith('drillkit.mjs')).filter(f => /ix\(\s*'settle'|\.settle\(|methods\.settle|"settle"\s*[,)]/.test(fs.readFileSync(f, 'utf8')));
  console.log(`  A2-14: ${files.length} shipped files scanned; settle senders: ${senders.length ? senders.map(f => path.relative(R, f)).join(', ') : 'none'}`);
  assert.equal(senders.length, 0, 'no shipped component builds a settle instruction');
  assert.ok(/ix\(\s*'settle'/.test(fs.readFileSync(path.join(R, 'log/lib/drillkit.mjs'), 'utf8')), 'positive control: the pattern finds the drill\'s settle');
  // the gateway only exposes the signed meter (GET /meter/:tab); the tab's owner may request_close and close_tab close_delay later
  const meter = fs.readFileSync(path.join(R, 'gateway/src/meter.mjs'), 'utf8');
  assert.match(meter, /any payer submits it/);
});

test('A2-15: the request commit collapses repeated query parameters and drops `beta`, while the upstream gets the raw query', async () => {
  // server.mjs: commit query = Object.fromEntries(url.searchParams) (last value wins, QUERY_DROP removes key/alt/$alt/beta); upstream path
  // = route.upstreamPath + url.search (verbatim).
  const salt = Buffer.alloc(32, 1);
  const body = { model: 'gemini-x', contents: [] };
  const commitOf = q => {
    const url = new URL('http://gw/google/v1beta/models/gemini-x:generateContent' + q);
    const env = canon.requestEnvelope({ provider: 'google', endpoint: 'google.generateContent', model: 'gemini-x', headers: {}, query: Object.fromEntries(url.searchParams), body });
    return { commit: canon.requestCommit(salt, env).toString('hex'), upstream: url.search };
  };
  const a = commitOf('?mode=fast&mode=slow'), b = commitOf('?mode=slow'), c = commitOf('?beta=true'), d = commitOf('');
  assert.equal(a.commit, b.commit, 'two different upstream queries, one request_commit');
  assert.notEqual(a.upstream, b.upstream);
  assert.equal(c.commit, d.commit, '`beta=true` (Anthropic beta surface) never enters the commit but is forwarded');
});
