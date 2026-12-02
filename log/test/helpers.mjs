import { generateKeyPairSync } from 'node:crypto';
import { signer, concat } from '../lib/bytes.mjs';
/** a fresh Ed25519 signer (seed ‖ public key, like a Solana keypair file) */
export function newKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(12);
  return signer(concat(seed, pub));
}
