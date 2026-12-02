// x402 `upto` on Solana (CONTRACT §8, gateway half): pay per call without a tab.
// Challenge: HTTP 402 with { x402Version: 1, accepts: [{ scheme: "upto", network, maxAmountRequired, asset (SPL mint), payTo,
//   extra: { delegate, decimals, payToAccount } ... }] }.
// Payment: header X-PAYMENT = base64(JSON { x402Version: 1, scheme: "upto", network, payload: { transaction: base64 } }) where the
//   transaction is signed by the payer (fee payer = the token owner) and holds, besides optional ComputeBudget instructions, exactly one
//   SPL Token ApproveChecked(source, mint, delegate = our settlement key, owner) for at least the price.
// The gateway checks it before the call (signature, shape, amount, mint, delegate, no replay; and a simulation when an RPC is set);
// after the leaf is sealed it submits the approval and a TransferChecked of the actual fee (upto: never more than approved) from the
// payer's account to payToAccount. A call that is refused or cannot be sealed moves no funds.
import fs from 'node:fs';
import { decodeTx, verifyTxSignatures, buildTx, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, COMPUTE_BUDGET_PROGRAM } from './soltx.mjs';
import { b58encode, b58decode } from './b58.mjs';
import { privateKeyFromSeed, sign as edSign } from './receipt.mjs';

export class X402Error extends Error { constructor(status, code, msg) { super(msg); this.status = status; this.code = code; } }

export function loadSettler(file) {
  const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(arr) || arr.length !== 64) throw Error('x402: settler key must be a 64-byte keypair array');
  const k = privateKeyFromSeed(Buffer.from(arr.slice(0, 32)));
  const pub = Buffer.from(arr.slice(32));
  arr.fill(0);
  return { pub, sign: m => edSign(k, m) };
}

export class X402 {
  constructor({ payTo, payToAccount, mint, decimals = 6, price, network, rpc, settler, origin, fetchImpl = globalThis.fetch, simulate = true }) {
    this.payTo = payTo; this.payToAccount = payToAccount; this.mint = mint; this.decimals = decimals; this.price = BigInt(price);
    this.network = network; this.rpc = rpc; this.settler = settler; this.origin = origin; this.fetch = fetchImpl; this.simulate = simulate;
    this.seen = new Map(); // payment signature -> slot (replay guard)
    this.inflight = new Map(); // source token account -> calls reserved and not yet transferred
  }

  challenge(resource) {
    return {
      x402Version: 1,
      error: 'payment required: open an Apostille tab (Apostille-Tab header) or pay this call with x402 upto',
      accepts: [{
        scheme: 'upto', network: this.network, maxAmountRequired: String(this.price), resource: (this.origin || '') + resource,
        description: 'One sealed model call: the response plus an Apostille receipt', mimeType: 'application/json', payTo: this.payTo,
        maxTimeoutSeconds: 120, asset: this.mint,
        extra: { delegate: this.settler ? b58encode(this.settler.pub) : null, decimals: this.decimals, payToAccount: this.payToAccount, settle: 'approve-then-transfer-actual' },
      }],
    };
  }

  /** Parse and check the X-PAYMENT header. Returns a ticket. */
  async authorize(header, { slot, dryRun = false } = {}) {
    let p;
    try { p = JSON.parse(Buffer.from(String(header), 'base64').toString('utf8')); } catch { throw new X402Error(402, 'x402_payload', 'X-PAYMENT is not base64 JSON'); }
    if (p?.x402Version !== 1 || p.scheme !== 'upto' || p.network !== this.network) throw new X402Error(402, 'x402_scheme', 'x402: want version 1, scheme upto, network ' + this.network);
    let raw, tx;
    try { raw = Buffer.from(String(p.payload?.transaction || ''), 'base64'); tx = decodeTx(raw); } catch (e) { throw new X402Error(402, 'x402_tx', 'x402: ' + e.message); }
    if (!verifyTxSignatures(tx)) throw new X402Error(402, 'x402_sig', 'x402: transaction signature invalid');
    let approve = null;
    for (const ix of tx.instructions) {
      const prog = b58encode(tx.keys[ix.programIndex]);
      if (prog === COMPUTE_BUDGET_PROGRAM) continue;
      if ((prog === TOKEN_PROGRAM || prog === TOKEN_2022_PROGRAM) && ix.data[0] === 13 && ix.data.length === 10 && ix.accounts.length === 4 && !approve) { approve = { ix, prog }; continue; }
      throw new X402Error(402, 'x402_shape', 'x402: only ComputeBudget and one SPL ApproveChecked are accepted');
    }
    if (!approve) throw new X402Error(402, 'x402_shape', 'x402: no ApproveChecked instruction');
    const [src, mint, delegate, owner] = approve.ix.accounts.map(i => tx.keys[i]);
    const amount = approve.ix.data.readBigUInt64LE(1);
    const decimals = approve.ix.data[9];
    if (b58encode(mint) !== this.mint || decimals !== this.decimals) throw new X402Error(402, 'x402_asset', 'x402: wrong mint or decimals');
    if (!this.settler || !delegate.equals(this.settler.pub)) throw new X402Error(402, 'x402_delegate', 'x402: delegate is not the settlement key');
    if (amount < this.price) throw new X402Error(402, 'x402_amount', `x402: approval ${amount} below price ${this.price}`);
    const ownerIdx = approve.ix.accounts[3];
    if (!tx.isSigner(ownerIdx) || ownerIdx !== 0) throw new X402Error(402, 'x402_owner', 'x402: the token owner must sign and pay the fee');
    const key = b58encode(tx.sigs[0]);
    if (this.seen.has(key)) throw new X402Error(402, 'x402_replay', 'x402: payment already used');
    const srcB58 = b58encode(src);
    // audit A2-06: reserve the payment and the source's balance before the first await, so two concurrent sends of one payment (or
    // many approvals from one source) cannot all pass the checks below
    if (!dryRun) {
      this.seen.set(key, slot ?? 0n);
      if (this.seen.size > 100_000) this.seen.delete(this.seen.keys().next().value);
    }
    const reserved = (this.inflight.get(srcB58) || 0) + (dryRun ? 0 : 1);
    if (!dryRun) this.inflight.set(srcB58, reserved);
    const undo = () => { if (!dryRun) { this.seen.delete(key); this.unreserve(srcB58); } };
    try {
      if (this.simulate && this.rpc) {
        const sim = await this.call('simulateTransaction', [raw.toString('base64'), { encoding: 'base64', sigVerify: true, commitment: 'confirmed' }]);
        if (sim?.value?.err) throw new X402Error(402, 'x402_sim', 'x402: payment simulation failed');
        // the approval alone moves nothing, so check the source can pay now: an SPL token account (165 B base layout) of this mint,
        // owned by the signer, holding the price for every call it has in flight here
        const acc = await this.call('getAccountInfo', [srcB58, { encoding: 'base64', commitment: 'confirmed' }]);
        const d = acc?.value ? Buffer.from(acc.value.data[0], 'base64') : null;
        if (!d || d.length < 165 || acc.value.owner !== approve.prog || !d.subarray(0, 32).equals(mint) || !d.subarray(32, 64).equals(owner))
          throw new X402Error(402, 'x402_source', 'x402: the source is not the payer\'s token account of this mint');
        if (d.readBigUInt64LE(64) < this.price * BigInt(Math.max(reserved, 1))) throw new X402Error(402, 'x402_funds', 'x402: the source holds less than the price of its calls in flight');
      }
    } catch (e) { undo(); throw e; }
    if (dryRun) return { raw, sig: key, settled: true }; // checked only (unsealed passthrough): nothing reserved, nothing settled
    return { raw, src: Buffer.from(src), srcB58, owner: Buffer.from(owner), tokenProgram: approve.prog, amount, sig: key, settled: false };
  }

  unreserve(srcB58) { const n = (this.inflight.get(srcB58) || 1) - 1; if (n > 0) this.inflight.set(srcB58, n); else this.inflight.delete(srcB58); }
  /** The call was refused or could not be sealed: nothing was submitted, no funds move; the payment stays spent (no replay). */
  release(ticket) { if (ticket && !ticket.settled) { ticket.settled = true; if (ticket.srcB58) this.unreserve(ticket.srcB58); } }

  /** After the seal: submit the approval, then transfer the actual fee (<= approved). Returns the transfer signature. */
  async charge(ticket) {
    if (!ticket || ticket.settled) return null;
    ticket.settled = true;
    try { return await this.settle(ticket); } finally { this.unreserve(ticket.srcB58); }
  }
  async settle(ticket) {
    await this.send(ticket.raw);
    const bh = await this.call('getLatestBlockhash', [{ commitment: 'confirmed' }]);
    const data = Buffer.alloc(10); data[0] = 12; data.writeBigUInt64LE(this.price, 1); data[9] = this.decimals;
    const tx = buildTx({
      signers: [this.settler], recentBlockhash: bh.value.blockhash,
      ixs: [{ programId: ticket.tokenProgram, data, keys: [
        { pubkey: ticket.src, isSigner: false, isWritable: true }, { pubkey: this.mint, isSigner: false, isWritable: false },
        { pubkey: this.payToAccount, isSigner: false, isWritable: true }, { pubkey: this.settler.pub, isSigner: true, isWritable: false },
      ] }],
    });
    return this.send(tx);
  }

  async send(raw) {
    const sig = await this.call('sendTransaction', [Buffer.from(raw).toString('base64'), { encoding: 'base64', preflightCommitment: 'confirmed' }]);
    for (let i = 0; i < 60; i++) {
      const st = await this.call('getSignatureStatuses', [[sig]]);
      const s = st?.value?.[0];
      if (s?.err) throw Error('x402: transaction failed');
      if (s && (s.confirmationStatus === 'confirmed' || s.confirmationStatus === 'finalized')) return sig;
      await new Promise(r => setTimeout(r, 250));
    }
    throw Error('x402: confirmation timeout');
  }

  async call(method, params) {
    const r = await this.fetch(this.rpc, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15_000) });
    const j = await r.json();
    if (j.error) throw Error(`rpc ${method}: ${j.error.message}`);
    return j.result;
  }
}

export { b58decode };
