#!/usr/bin/env node
// x402 `upto` on a real local validator (gateway ports, program quick build loaded), SPL Token for real:
//   a mint (6 decimals), the caller's token account funded, the receiver's token account, the gateway's settlement key as delegate;
//   then through the gateway (mock provider upstream, clock = this validator's real blockhashes):
//   1. no payment -> 402 challenge;  2. approval below the price -> refused, no call, no transfer;
//   3. approval for 5x the price -> sealed call (flag x402), then on chain: the approval lands and exactly the price moves to the
//      receiver, the rest of the approval stays delegated;  4. the same payment again -> refused (replay);
//   5. a source holding less than the price -> refused before the call;  6. a second payment -> second transfer.
// Usage: zsh test/chain/chain.sh start && node test/chain/x402.chain.mjs; zsh test/chain/chain.sh stop   (npm run test:chain does all)
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { mockUpstream } from '../lib/mocks.mjs';
import { startGateway, checkView } from '../lib/harness.mjs';
import { X402 } from '../../src/x402.mjs';
import { buildTx, decodeTx, TOKEN_PROGRAM } from '../../src/soltx.mjs';
import { rawPublicKey, sign, FLAG } from '../../src/receipt.mjs';
import { b58encode, b58decode } from '../../src/b58.mjs';

const RPC = process.env.APOSTILLE_CHAIN_RPC || 'http://127.0.0.1:42899';
const SYSTEM = '11111111111111111111111111111111';
const PRICE = 10_000n;
const key = () => { const k = crypto.generateKeyPairSync('ed25519').privateKey; return { pub: rawPublicKey(k), sign: m => sign(k, m) }; };
let id = 1;
async function rpc(method, params) {
  const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: id++, method, params }) });
  const j = await r.json();
  if (j.error) throw Error(`${method}: ${j.error.message}`);
  return j.result;
}
const blockhash = async () => (await rpc('getLatestBlockhash', [{ commitment: 'confirmed' }])).value.blockhash;
async function confirm(sig) {
  for (let i = 0; i < 120; i++) {
    const s = (await rpc('getSignatureStatuses', [[sig]])).value[0];
    if (s?.err) throw Error('tx failed ' + JSON.stringify(s.err));
    if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return sig;
    await new Promise(r => setTimeout(r, 250));
  }
  throw Error('confirm timeout');
}
async function send(ixs, signers) {
  const raw = buildTx({ ixs, signers, recentBlockhash: await blockhash() });
  return confirm(await rpc('sendTransaction', [raw.toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }]));
}
async function airdrop(pub, sol = 2) { await confirm(await rpc('requestAirdrop', [b58encode(pub), sol * 1e9, { commitment: 'confirmed' }])); }
const u64 = v => { const b = Buffer.alloc(8); b.writeBigUInt64LE(BigInt(v)); return b; };
const u32 = v => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
async function createAccount(payer, acct, space, owner) {
  const lamports = await rpc('getMinimumBalanceForRentExemption', [space]);
  return { programId: SYSTEM, data: Buffer.concat([u32(0), u64(lamports), u64(space), Buffer.from(owner)]), keys: [{ pubkey: payer.pub, isSigner: true, isWritable: true }, { pubkey: acct.pub, isSigner: true, isWritable: true }] };
}
const TOKEN = b58decode(TOKEN_PROGRAM);
async function newMint(payer, decimals) {
  const mint = key();
  await send([await createAccount(payer, mint, 82, TOKEN), { programId: TOKEN_PROGRAM, data: Buffer.concat([Buffer.from([20, decimals]), payer.pub, Buffer.from([0])]), keys: [{ pubkey: mint.pub, isSigner: false, isWritable: true }] }], [payer, mint]);
  return mint.pub;
}
async function newTokenAccount(payer, mint, owner) {
  const acct = key();
  await send([await createAccount(payer, acct, 165, TOKEN), { programId: TOKEN_PROGRAM, data: Buffer.concat([Buffer.from([18]), owner]), keys: [{ pubkey: acct.pub, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false }] }], [payer, acct]);
  return acct.pub;
}
async function mintTo(payer, mint, dest, amount) {
  await send([{ programId: TOKEN_PROGRAM, data: Buffer.concat([Buffer.from([7]), u64(amount)]), keys: [{ pubkey: mint, isSigner: false, isWritable: true }, { pubkey: dest, isSigner: false, isWritable: true }, { pubkey: payer.pub, isSigner: true, isWritable: false }] }], [payer]);
}
async function tokenAccount(addr) {
  const a = await rpc('getAccountInfo', [b58encode(addr), { encoding: 'base64', commitment: 'confirmed' }]);
  const d = Buffer.from(a.value.data[0], 'base64');
  return { amount: d.readBigUInt64LE(64), delegate: d.readUInt32LE(72) ? d.subarray(76, 108) : null, delegated: d.readBigUInt64LE(121) };
}
async function approveTx(owner, src, mint, delegate, amount) {
  const data = Buffer.alloc(10); data[0] = 13; data.writeBigUInt64LE(BigInt(amount), 1); data[9] = 6;
  return buildTx({ signers: [owner], recentBlockhash: await blockhash(), ixs: [{ programId: TOKEN_PROGRAM, data, keys: [
    { pubkey: src, isSigner: false, isWritable: true }, { pubkey: mint, isSigner: false, isWritable: false },
    { pubkey: delegate, isSigner: false, isWritable: false }, { pubkey: owner.pub, isSigner: true, isWritable: false }] }] });
}
const header = raw => Buffer.from(JSON.stringify({ x402Version: 1, scheme: 'upto', network: 'solana-localnet', payload: { transaction: Buffer.from(raw).toString('base64') } })).toString('base64');
const until = async (f, ms = 20_000) => { const t = Date.now(); for (;;) { const v = await f(); if (v) return v; if (Date.now() - t > ms) throw Error('timeout'); await new Promise(r => setTimeout(r, 200)); } };

const mintAuth = key(), caller = key(), poor = key(), settler = key(), receiver = key();
for (const k of [mintAuth, caller, poor, settler]) await airdrop(k.pub);
const mint = await newMint(mintAuth, 6);
const callerAcct = await newTokenAccount(mintAuth, mint, caller.pub);
const poorAcct = await newTokenAccount(mintAuth, mint, poor.pub);
const payToAccount = await newTokenAccount(mintAuth, mint, receiver.pub);
await mintTo(mintAuth, mint, callerAcct, 1_000_000n);
await mintTo(mintAuth, mint, poorAcct, 5_000n);
console.log('chain ready: mint', b58encode(mint));

const payments = new X402({ payTo: b58encode(receiver.pub), payToAccount: b58encode(payToAccount), mint: b58encode(mint), decimals: 6, price: PRICE, network: 'solana-localnet', rpc: RPC, settler, origin: 'http://127.0.0.1' });
const up = await mockUpstream();
const g = await startGateway({ upstreamUrl: up.url, rpcUrls: [RPC], open: false, payments });
const body = JSON.stringify({ model: 'claude-haiku-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'hi' }] });
const call = h => fetch(g.url + '/v1/messages', { method: 'POST', headers: { 'content-type': 'application/json', ...h }, body });
const results = [];
const ok = (name, cond) => { assert.ok(cond, name); results.push(name); console.log('ok  ' + name); };
try {
  let r = await call({});
  ok('no payment: 402 with an upto challenge', r.status === 402 && (await r.json()).accepts[0].scheme === 'upto');

  const seen0 = up.seen.length;
  r = await call({ 'x-payment': header(await approveTx(caller, callerAcct, mint, settler.pub, PRICE - 1n)) });
  ok('approval below the price: refused (x402_amount)', r.status === 402 && r.headers.get('apostille-error') === 'x402_amount');
  ok('  nothing went upstream, nothing moved', up.seen.length === seen0 && (await tokenAccount(callerAcct)).amount === 1_000_000n);

  const pay1 = header(await approveTx(caller, callerAcct, mint, settler.pub, 5n * PRICE));
  r = await call({ 'x-payment': pay1 });
  ok('approval for 5x the price: the call is answered (200)', r.status === 200);
  const rc = checkView(await (await fetch(g.url + '/r/' + r.headers.get('apostille-id'))).json());
  ok('  the receipt carries the x402 flag and no tab', (rc.flags & FLAG.x402) !== 0 && rc.tab.equals(Buffer.alloc(32)));
  const after1 = await until(async () => { const a = await tokenAccount(payToAccount); return a.amount === PRICE && a; });
  const c1 = await tokenAccount(callerAcct);
  ok('  settled on chain: exactly the price moved (upto, not the approved 50,000)', after1.amount === PRICE && c1.amount === 1_000_000n - PRICE);
  ok('  the rest of the approval stays delegated to the settlement key', c1.delegate?.equals(settler.pub) && c1.delegated === 4n * PRICE);

  r = await call({ 'x-payment': pay1 });
  ok('the same payment again: refused (x402_replay), no second transfer', r.headers.get('apostille-error') === 'x402_replay' && (await tokenAccount(payToAccount)).amount === PRICE);

  r = await call({ 'x-payment': header(await approveTx(poor, poorAcct, mint, settler.pub, 5n * PRICE)) });
  ok('a source holding less than the price: refused before the call (x402_funds)', r.headers.get('apostille-error') === 'x402_funds');

  r = await call({ 'x-payment': header(await approveTx(caller, callerAcct, mint, settler.pub, 2n * PRICE)) });
  ok('a second payment: answered', r.status === 200);
  await until(async () => (await tokenAccount(payToAccount)).amount === 2n * PRICE);
  ok('  second transfer on chain: receiver holds 2x the price', (await tokenAccount(callerAcct)).amount === 1_000_000n - 2n * PRICE);
  const sigs = await rpc('getSignaturesForAddress', [b58encode(payToAccount), { limit: 10, commitment: 'confirmed' }]);
  ok('  receiver account history: its creation and two transfers', sigs.length === 3);
  console.log(`x402 on chain: ${results.length} checks passed`);
} finally { await g.stop(); await up.close(); }
