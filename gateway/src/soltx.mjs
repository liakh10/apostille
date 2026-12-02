// Minimal Solana transaction codec for the x402 path: decode a (legacy or v0, no lookup tables) signed transaction, verify its
// signatures, and build + sign a legacy transaction. No dependencies, so it is part of the measured image.
import { b58encode, b58decode } from './b58.mjs';
import { verify, sign as edSign } from './receipt.mjs';

export const TOKEN_PROGRAM = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const COMPUTE_BUDGET_PROGRAM = 'ComputeBudget111111111111111111111111111111';

function readCU16(b, o) {
  let v = 0, s = 0, i = 0;
  for (;;) {
    if (o + i >= b.length) throw Error('tx: truncated length');
    const x = b[o + i];
    v |= (x & 0x7f) << s;
    i++;
    if (!(x & 0x80)) break;
    s += 7;
    if (i > 3) throw Error('tx: bad length');
  }
  return [v, i];
}
export function cu16(n) {
  const out = [];
  for (;;) { let x = n & 0x7f; n >>= 7; if (n) { out.push(x | 0x80); } else { out.push(x); break; } }
  return Buffer.from(out);
}

export function decodeTx(raw) {
  const b = Buffer.from(raw);
  let o = 0;
  const [nsig, l1] = readCU16(b, o); o += l1;
  if (nsig > 16) throw Error('tx: too many signatures');
  const sigs = [];
  for (let i = 0; i < nsig; i++) { if (o + 64 > b.length) throw Error('tx: truncated'); sigs.push(b.subarray(o, o + 64)); o += 64; }
  const message = b.subarray(o);
  let m = 0;
  let version = 'legacy';
  if (message[0] & 0x80) { version = message[0] & 0x7f; m = 1; if (version !== 0) throw Error('tx: unsupported version'); }
  const header = { numRequiredSignatures: message[m], numReadonlySigned: message[m + 1], numReadonlyUnsigned: message[m + 2] };
  m += 3;
  const [nkeys, l2] = readCU16(message, m); m += l2;
  const keys = [];
  for (let i = 0; i < nkeys; i++) { if (m + 32 > message.length) throw Error('tx: truncated keys'); keys.push(message.subarray(m, m + 32)); m += 32; }
  const recentBlockhash = message.subarray(m, m + 32); m += 32;
  const [nix, l3] = readCU16(message, m); m += l3;
  const instructions = [];
  for (let i = 0; i < nix; i++) {
    const programIndex = message[m++];
    const [na, la] = readCU16(message, m); m += la;
    const accounts = [...message.subarray(m, m + na)]; m += na;
    const [nd, ld] = readCU16(message, m); m += ld;
    const data = message.subarray(m, m + nd); m += nd;
    if (m > message.length) throw Error('tx: truncated instruction');
    instructions.push({ programIndex, accounts, data: Buffer.from(data) });
  }
  if (version === 0) {
    const [nl, ll] = readCU16(message, m); m += ll;
    if (nl !== 0) throw Error('tx: address lookup tables are not accepted');
  }
  if (m !== message.length) throw Error('tx: trailing bytes');
  if (header.numRequiredSignatures !== nsig) throw Error('tx: signature count mismatch');
  for (const ix of instructions) {
    if (ix.programIndex >= keys.length || ix.accounts.some(a => a >= keys.length)) throw Error('tx: index out of range');
  }
  const isSigner = i => i < header.numRequiredSignatures;
  const isWritable = i => (i < header.numRequiredSignatures ? i < header.numRequiredSignatures - header.numReadonlySigned : i < keys.length - header.numReadonlyUnsigned);
  return { sigs, message: Buffer.from(message), version, header, keys: keys.map(k => Buffer.from(k)), recentBlockhash: Buffer.from(recentBlockhash), instructions, isSigner, isWritable };
}

export function verifyTxSignatures(tx) {
  for (let i = 0; i < tx.header.numRequiredSignatures; i++) if (!verify(tx.keys[i], tx.message, tx.sigs[i])) return false;
  return true;
}

/**
 * Build and sign a legacy transaction. `ixs`: [{ programId: b58, keys: [{ pubkey: b58|Buffer, isSigner, isWritable }], data: Buffer }].
 * `signers`: [{ pub: Buffer, sign: msg => sig }], the first is the fee payer.
 */
export function buildTx({ ixs, signers, recentBlockhash }) {
  const metas = new Map();
  const add = (k, s, w) => {
    const key = typeof k === 'string' ? k : b58encode(k);
    const m = metas.get(key) || { s: false, w: false };
    m.s ||= s; m.w ||= w;
    metas.set(key, m);
  };
  const payer = b58encode(signers[0].pub);
  add(payer, true, true);
  for (const ix of ixs) { for (const k of ix.keys) add(k.pubkey, k.isSigner, k.isWritable); add(ix.programId, false, false); }
  const all = [...metas.entries()];
  const order = [
    ...all.filter(([k, m]) => m.s && m.w && k === payer), ...all.filter(([k, m]) => m.s && m.w && k !== payer), ...all.filter(([, m]) => m.s && !m.w),
    ...all.filter(([, m]) => !m.s && m.w), ...all.filter(([, m]) => !m.s && !m.w),
  ];
  const keys = order.map(([k]) => k);
  const idx = k => keys.indexOf(typeof k === 'string' ? k : b58encode(k));
  const nSig = order.filter(([, m]) => m.s).length;
  const header = Buffer.from([nSig, order.filter(([, m]) => m.s && !m.w).length, order.filter(([, m]) => !m.s && !m.w).length]);
  const parts = [header, cu16(keys.length), ...keys.map(k => b58decode(k)), Buffer.from(typeof recentBlockhash === 'string' ? b58decode(recentBlockhash) : recentBlockhash), cu16(ixs.length)];
  for (const ix of ixs) {
    const acc = ix.keys.map(k => idx(k.pubkey));
    parts.push(Buffer.from([idx(ix.programId)]), cu16(acc.length), Buffer.from(acc), cu16(ix.data.length), Buffer.from(ix.data));
  }
  const message = Buffer.concat(parts);
  const sigs = [];
  for (let i = 0; i < nSig; i++) {
    const s = signers.find(x => b58encode(x.pub) === keys[i]);
    if (!s) throw Error(`tx: missing signer ${keys[i]}`);
    sigs.push(s.sign(message));
  }
  return Buffer.concat([cu16(nSig), ...sigs, message]);
}

export const signerFromSeed = (seed, pub, privateKeyFromSeed) => {
  const k = privateKeyFromSeed(seed);
  return { pub: Buffer.from(pub), sign: m => edSign(k, m) };
};
