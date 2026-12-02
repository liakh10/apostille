#!/usr/bin/env node
// Make the lab notary key once, straight into ~/.config/apostille/notary-lab.json (dir 700, file 600). Prints the public key only.
// Grade A never uses a file: its key is born inside the CVM at every boot.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { rawPublicKey } from '../src/receipt.mjs';
import { b58encode } from '../src/b58.mjs';

const name = process.argv[2] || 'notary-lab';
if (!/^[a-z0-9-]+$/.test(name)) throw Error('key name: lowercase letters, digits, dashes');
const dir = path.join(os.homedir(), '.config/apostille');
fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
fs.chmodSync(dir, 0o700);
const file = path.join(dir, `${name}.json`);
if (fs.existsSync(file)) {
  const arr = JSON.parse(fs.readFileSync(file, 'utf8'));
  console.log(`${name}: exists, public key ${b58encode(Buffer.from(arr.slice(32)))}`);
} else {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(16);
  const pub = rawPublicKey(privateKey);
  fs.writeFileSync(file, JSON.stringify([...seed, ...pub]), { mode: 0o600 });
  console.log(`${name}: made ${file}, public key ${b58encode(pub)}`);
}
