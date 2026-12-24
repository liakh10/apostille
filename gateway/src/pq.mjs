// The second, hash-based signature on every receipt: SLH-DSA-SHA2-128s (FIPS 205), stateless, over
//   "APOSTILLE-PQ-1" || promise message (CONTRACT §3)
// so it binds the same receipt, place, deployment and issue slot as the Ed25519 promise. The implementation is OpenSSL's (3.5 or
// newer): through node:crypto where this Node carries it, otherwise through the openssl binary. Nothing here implements SLH-DSA.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const PQ_ALG = 'SLH-DSA-SHA2-128s';
export const PQ_SIG_BYTES = 7856;
export const TAG_PQ = Buffer.from('APOSTILLE-PQ-1');
export const pqMessage = promiseMsg => Buffer.concat([TAG_PQ, promiseMsg]);
const SPKI = Buffer.from('3030300b0609608648016503040314032100', 'hex');
export const spkiOf = raw => Buffer.concat([SPKI, Buffer.from(raw)]);

const BIN = () => process.env.APOSTILLE_OPENSSL || 'openssl';
/** the openssl binary with bytes on file descriptors 3, 4...: a private key never touches the disk or the argument list */
function openssl(args, inputs = []) {
  return new Promise((resolve, reject) => {
    const p = spawn(BIN(), args, { stdio: ['ignore', 'pipe', 'pipe', ...inputs.map(() => 'pipe')] });
    const out = [], err = [];
    p.stdout.on('data', d => out.push(d)); p.stderr.on('data', d => err.push(d));
    p.on('error', reject);
    p.on('close', code => (code === 0 ? resolve(Buffer.concat(out)) : reject(Error(`openssl ${args[0]} failed: ${Buffer.concat(err).toString().split('\n')[0].slice(0, 160)}`))));
    inputs.forEach((b, i) => { p.stdio[3 + i].on('error', () => {}); p.stdio[3 + i].end(b); });
  });
}

/** 'node', 'openssl', or null when neither has SLH-DSA */
let found;
export async function pqBackend() {
  if (found !== undefined) return found;
  try { crypto.createPublicKey({ key: spkiOf(Buffer.alloc(32, 1)), format: 'der', type: 'spki' }); return (found = 'node'); } catch { /* this Node has no SLH-DSA */ }
  try { return (found = /SLH-DSA-SHA2-128s/i.test((await openssl(['list', '-signature-algorithms'])).toString()) ? 'openssl' : null); } catch { return (found = null); }
}
const none = () => Error(`no ${PQ_ALG} here: it needs a Node built on OpenSSL 3.5 or newer, or an openssl 3.5+ binary (APOSTILLE_OPENSSL)`);

/** A fresh private key as PKCS8 PEM (scripts/make-pq-key.mjs, tests). */
export async function pqGenerate() {
  const b = await pqBackend();
  if (!b) throw none();
  if (b === 'node') return crypto.generateKeyPairSync(PQ_ALG.toLowerCase()).privateKey.export({ type: 'pkcs8', format: 'pem' });
  return (await openssl(['genpkey', '-algorithm', PQ_ALG])).toString();
}

/** The signer of one gateway from a PKCS8 PEM: { alg, pub (32 raw bytes), sign(promiseMsg) }. The key stays in this closure. */
export async function pqSigner(pem) {
  const b = await pqBackend();
  if (!b) throw none();
  let spki, raw;
  if (b === 'node') {
    const key = crypto.createPrivateKey(pem);
    spki = crypto.createPublicKey(key).export({ format: 'der', type: 'spki' });
    raw = m => new Promise((res, rej) => crypto.sign(null, m, key, (e, s) => (e ? rej(e) : res(s))));
  } else {
    spki = await openssl(['pkey', '-in', '/dev/fd/3', '-pubout', '-outform', 'DER'], [Buffer.from(pem)]);
    raw = async m => {
      const f = path.join(os.tmpdir(), `ap-pq-${crypto.randomBytes(8).toString('hex')}`); // the message is public; the key goes by descriptor
      fs.writeFileSync(f, m, { mode: 0o600 });
      try { return await openssl(['pkeyutl', '-sign', '-rawin', '-inkey', '/dev/fd/3', '-in', f], [Buffer.from(pem)]); } finally { fs.rmSync(f, { force: true }); }
    };
  }
  if (spki.length !== 50 || !spki.subarray(0, 18).equals(SPKI)) throw Error(`the post-quantum key is not ${PQ_ALG}`);
  const sign = async promiseMsg => {
    const s = await raw(pqMessage(promiseMsg));
    if (s.length !== PQ_SIG_BYTES) throw Error(`${PQ_ALG}: a signature of ${s.length} bytes`);
    return s;
  };
  return Object.freeze({ alg: PQ_ALG, backend: b, pub: Buffer.from(spki.subarray(18)), sign });
}

/** APOSTILLE_PQ_KEY: the path of a PEM file (chmod 600), or the PEM itself (an enclave secret). */
export async function loadPq(v) {
  if (!v) throw Error('APOSTILLE_PQ_KEY is not set: every receipt carries a second, post-quantum signature (scripts/make-pq-key.mjs makes the key)');
  if (v.includes('-----BEGIN')) return pqSigner(v.replace(/\\n/g, '\n'));
  if ((fs.statSync(v).mode & 0o077) !== 0) throw Error('APOSTILLE_PQ_KEY: the key file must be chmod 600');
  return pqSigner(fs.readFileSync(v, 'utf8'));
}
