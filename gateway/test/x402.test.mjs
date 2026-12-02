// x402 `upto` (CONTRACT §8 gateway half) against a mock Solana RPC: the 402 challenge, a payer-signed ApproveChecked transaction in
// X-PAYMENT, refusals (wrong delegate, short amount, extra instruction, bad signature, replay), and after the seal the approval plus a
// TransferChecked of the price submitted by the settlement key. A refused call moves nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import { mockUpstream, mockRpc } from './lib/mocks.mjs';
import { startGateway, checkView } from './lib/harness.mjs';
import { X402 } from '../src/x402.mjs';
import { buildTx, decodeTx, verifyTxSignatures, TOKEN_PROGRAM } from '../src/soltx.mjs';
import { rawPublicKey, sign, FLAG } from '../src/receipt.mjs';
import { b58encode } from '../src/b58.mjs';

let mintRef = Buffer.alloc(32), ownerRef = Buffer.alloc(32); const balanceRef = { v: 0n };
const key = () => { const k = crypto.generateKeyPairSync('ed25519').privateKey; return { pub: rawPublicKey(k), sign: m => sign(k, m) }; };

async function solanaMock() {
  const sent = [];
  const server = http.createServer((req, res) => {
    const c = [];
    req.on('data', x => c.push(x));
    req.on('end', () => {
      const j = JSON.parse(Buffer.concat(c));
      let result;
      if (j.method === 'simulateTransaction') result = { value: { err: null } };
      else if (j.method === 'sendTransaction') { const raw = Buffer.from(j.params[0], 'base64'); sent.push(decodeTx(raw)); result = b58encode(decodeTx(raw).sigs[0]); }
      else if (j.method === 'getSignatureStatuses') result = { value: [{ confirmationStatus: 'confirmed', err: null }] };
      else if (j.method === 'getAccountInfo') {
        const d = Buffer.alloc(165); mintRef.copy(d, 0); ownerRef.copy(d, 32); d.writeBigUInt64LE(balanceRef.v, 64);
        result = { value: { data: [d.toString('base64'), 'base64'], owner: TOKEN_PROGRAM, lamports: 1 } };
      } else if (j.method === 'getLatestBlockhash') result = { context: { slot: 1 }, value: { blockhash: b58encode(Buffer.alloc(32, 4)), lastValidBlockHeight: 9 } };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: j.id, result }));
    });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, sent, close: () => new Promise(r => { server.closeAllConnections(); server.close(r); }) };
}

function approveTx({ payer, src, mint, delegate, amount, decimals = 6, extra = [] }) {
  const data = Buffer.alloc(10); data[0] = 13; data.writeBigUInt64LE(BigInt(amount), 1); data[9] = decimals;
  return buildTx({ signers: [payer], recentBlockhash: Buffer.alloc(32, 7), ixs: [...extra, { programId: TOKEN_PROGRAM, data, keys: [
    { pubkey: src, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: delegate, isSigner: false, isWritable: false }, { pubkey: payer.pub, isSigner: true, isWritable: false }] }] });
}
const header = raw => Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'upto', network: 'solana-localnet', payload: { transaction: Buffer.from(raw).toString('base64') } })).toString('base64');

test('x402 upto: challenge, checks, seal, then approve + transfer of the price', async () => {
  const sol = await solanaMock();
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 6000 });
  const settler = key();
  const mint = Buffer.alloc(32, 0x33), payToAccount = Buffer.alloc(32, 0x44);
  const payments = new X402({ payTo: b58encode(Buffer.alloc(32, 0x55)), payToAccount: b58encode(payToAccount), mint: b58encode(mint), decimals: 6, price: 10_000n, network: 'solana-localnet', rpc: sol.url, settler, origin: 'http://gw' });
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: false, payments });
  const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [] });
  const call = h => fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body });
  try {
    let r = await call({});
    assert.equal(r.status, 402);
    const ch = await r.json();
    assert.equal(ch.x402Version, 1);
    assert.equal(ch.accepts[0].scheme, 'upto');
    assert.equal(ch.accepts[0].extra.delegate, b58encode(settler.pub));
    const payer = key();
    const src = Buffer.alloc(32, 0x66);
    mintRef = mint; ownerRef = payer.pub; balanceRef.v = 1_000_000n;
    const seenBefore = up.seen.length;
    for (const [why, raw] of [
      ['wrong delegate', approveTx({ payer, src, mint, delegate: Buffer.alloc(32, 1), amount: 10_000 })],
      ['short amount', approveTx({ payer, src, mint, delegate: settler.pub, amount: 9_999 })],
      ['wrong mint', approveTx({ payer, src, mint: Buffer.alloc(32, 2), delegate: settler.pub, amount: 10_000 })],
      ['extra instruction', approveTx({ payer, src, mint, delegate: settler.pub, amount: 10_000, extra: [{ programId: '11111111111111111111111111111111', data: Buffer.alloc(12), keys: [{ pubkey: payer.pub, isSigner: true, isWritable: true }] }] })],
    ]) {
      r = await call({ 'x-payment': header(raw) });
      assert.equal(r.status, 402, why);
      assert.match(r.headers.get('apostille-error'), /^x402_/, why);
    }
    const bad = approveTx({ payer, src, mint, delegate: settler.pub, amount: 10_000 }); bad[5] ^= 1;
    r = await call({ 'x-payment': header(bad) });
    assert.equal(r.headers.get('apostille-error'), 'x402_sig');
    assert.equal(up.seen.length, seenBefore, 'refused payments call nothing upstream');
    assert.equal(sol.sent.length, 0, 'and move nothing');
    balanceRef.v = 9_999n;
    r = await call({ 'x-payment': header(approveTx({ payer, src, mint, delegate: settler.pub, amount: 50_000 })) });
    assert.equal(r.headers.get('apostille-error'), 'x402_funds', 'a source below the price is refused before the call');
    balanceRef.v = 1_000_000n;
    const good = approveTx({ payer, src, mint, delegate: settler.pub, amount: 50_000 });
    r = await call({ 'x-payment': header(good) });
    assert.equal(r.status, 200);
    const rc = checkView(await (await fetch(g.url + '/r/' + r.headers.get('apostille-id'))).json());
    assert.ok(rc.flags & FLAG.x402);
    assert.deepEqual(rc.tab, Buffer.alloc(32));
    for (let i = 0; i < 50 && sol.sent.length < 2; i++) await new Promise(x => setTimeout(x, 20));
    assert.equal(sol.sent.length, 2, 'approval then transfer');
    const t = sol.sent[1];
    assert.ok(verifyTxSignatures(t));
    const ix = t.instructions[0];
    assert.equal(ix.data[0], 12, 'TransferChecked');
    assert.equal(ix.data.readBigUInt64LE(1), 10_000n, 'the actual price, not the approved 50,000');
    assert.deepEqual(t.keys[ix.accounts[2]], payToAccount);
    assert.deepEqual(t.keys[ix.accounts[3]], settler.pub);
    r = await call({ 'x-payment': header(good) });
    assert.equal(r.headers.get('apostille-error'), 'x402_replay');
  } finally { await g.stop(); await up.close(); await rpc.close(); await sol.close(); }
});

test('A2-06: one payment sent twice at once buys one call; a source with one price cannot fund two calls in flight', async () => {
  const sol = await solanaMock();
  const up = await mockUpstream();
  const rpc = await mockRpc({ startSlot: 6100 });
  const settler = key();
  const mint = Buffer.alloc(32, 0x33);
  const payments = new X402({ payTo: b58encode(Buffer.alloc(32, 0x55)), payToAccount: b58encode(Buffer.alloc(32, 0x44)), mint: b58encode(mint), decimals: 6, price: 10_000n, network: 'solana-localnet', rpc: sol.url, settler, origin: 'http://gw' });
  const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [rpc.url], open: false, payments });
  const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [] });
  const call = h => fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', 'x-payment': h }, body });
  try {
    const payer = key();
    mintRef = mint; ownerRef = payer.pub; balanceRef.v = 10_000n;
    const src = Buffer.alloc(32, 0x67);
    const h = header(approveTx({ payer, src, mint, delegate: settler.pub, amount: 10_000 }));
    const [a, b] = await Promise.all([call(h), call(h)]);
    const errs = [a, b].map(r => r.headers.get('apostille-error')).sort();
    assert.deepEqual([a.status, b.status].sort(), [200, 402]);
    assert.deepEqual(errs, [null, 'x402_replay'].sort());
    for (let i = 0; i < 50 && sol.sent.length < 2; i++) await new Promise(x => setTimeout(x, 20));
    // two different approvals from a source holding one price, at once: one is refused for funds
    const h1 = header(approveTx({ payer, src, mint, delegate: settler.pub, amount: 10_001 }));
    const h2 = header(approveTx({ payer, src, mint, delegate: settler.pub, amount: 10_002 }));
    const [c, d] = await Promise.all([call(h1), call(h2)]);
    assert.deepEqual([c.status, d.status].sort(), [200, 402]);
    assert.ok([c, d].some(r => r.headers.get('apostille-error') === 'x402_funds'));
  } finally { await g.stop(); await up.close(); await rpc.close(); await sol.close(); }
});
