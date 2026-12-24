// The notary key. Grade B (phase 0, local, fallback): a server key from a file made by scripts/make-keys.mjs (Solana keypair JSON,
// chmod 600). Grade A: a fresh key generated in memory at every boot inside the CVM, bound to a TDX quote; it is never written,
// exported or logged. Either way the private key lives only in this closure; the rest of the gateway gets `sign`.
import fs from 'node:fs';
import crypto from 'node:crypto';
import { privateKeyFromSeed, rawPublicKey, sign as edSign, notaryReportData } from './receipt.mjs';
import { b58encode, b58decode } from './b58.mjs';
import { dstackQuote, bindQuote } from './attest.mjs';

export async function loadNotary({ grade = 'B', keyFile, programId, domain, dstackSocket, quoteSource, pq = null } = {}) {
  const program = typeof programId === 'string' ? b58decode(programId) : Buffer.from(programId || Buffer.alloc(32));
  if (program.length !== 32) throw Error('notary: program id must be 32 bytes');
  // audit A2-09: the cluster domain (Config.domain = genesis hash) goes into every signed message; one key never serves two clusters
  const dom = typeof domain === 'string' ? b58decode(domain) : domain ? Buffer.from(domain) : null;
  if (!dom || dom.length !== 32) throw Error('notary: the cluster domain (32-byte genesis hash, APOSTILLE_DOMAIN or from the RPC) is required');
  let priv, attestation = null;
  if (grade === 'B') {
    if (!keyFile) throw Error('notary: Grade B needs APOSTILLE_NOTARY_KEY (a keypair file from scripts/make-keys.mjs)');
    const st = fs.statSync(keyFile);
    if ((st.mode & 0o077) !== 0) throw Error('notary: key file must be chmod 600');
    const arr = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
    if (!Array.isArray(arr) || arr.length !== 64) throw Error('notary: key file must be a 64-byte Solana keypair array');
    const seed = Buffer.from(arr.slice(0, 32));
    priv = privateKeyFromSeed(seed);
    seed.fill(0);
    arr.fill(0);
  } else if (grade === 'A' || grade === 'A+') {
    priv = crypto.generateKeyPairSync('ed25519').privateKey;
    const pub = rawPublicKey(priv);
    const reportData = notaryReportData(program, pub);
    const q = quoteSource ? await quoteSource(reportData) : await dstackQuote(reportData, dstackSocket);
    attestation = bindQuote(q, reportData);
  } else throw Error(`notary: unknown grade ${grade}`);
  const pub = rawPublicKey(priv);
  return Object.freeze({
    grade,
    pub,
    pubB58: b58encode(pub),
    programId: program,
    domain: dom,
    attestation,
    reportData: notaryReportData(program, pub),
    sign: msg => edSign(priv, msg),
    pq, // the second, hash-based signer (pq.mjs); its key outlives a boot, so verifiers can pin it
  });
}
