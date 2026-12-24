#!/usr/bin/env node
// Makes the notary's post-quantum key: node gateway/scripts/make-pq-key.mjs <new file>. Writes the private key there (chmod 600, never
// overwrites) and prints only the public key, which goes into config.js PQ_KEY and APOSTILLE_PQ_PUB of every verifier.
import fs from 'node:fs';
import { pqGenerate, pqSigner } from '../src/pq.mjs';
const f = process.argv[2];
if (!f) { console.error('usage: make-pq-key.mjs <new file>'); process.exit(2); }
const pem = await pqGenerate();
fs.writeFileSync(f, pem, { mode: 0o600, flag: 'wx' });
console.log((await pqSigner(pem)).pub.toString('hex'));
