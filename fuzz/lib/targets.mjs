// The other implementations the suites differential-test against the model, loaded if present (each part keeps moving: a missing or
// renamed export disables that target with a note in the report instead of failing the run).
//   gateway  apostille/gateway/src/{receipt,merkle,json,canon,sse}.mjs
//   sdk      apostille/sdk/dist/index.js (build with `npm run build` in sdk/)
//   prog     apostille/program/lib/bytes.mjs (the program's JS twin that writes vectors.json)
//   log      apostille/log/lib/{receipt,merkle}.mjs (the verifier's batcher, witness and fault prover)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const FUZZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const ROOT = path.resolve(FUZZ, '..');

export async function loadTargets(want = (process.env.TARGETS || 'prog,gateway,sdk,log').split(',')) {
  const T = { notes: [] };
  const imp = p => import(pathToFileURL(path.join(ROOT, p)).href);
  if (want.includes('gateway')) {
    try {
      const [receipt, merkle, json, canon, sse] = await Promise.all(['receipt', 'merkle', 'json', 'canon', 'sse'].map(m => imp(`gateway/src/${m}.mjs`)));
      for (const [mod, names] of [[receipt, ['encodeReceipt', 'decodeReceipt', 'leafOf', 'promiseMessage', 'headMessage', 'tabMessage', 'notaryReportData']],
        [merkle, ['root', 'proof', 'verifyProof']], [json, ['parseStrict', 'jcs']], [canon, ['requestEnvelope', 'assembler', 'responseEnvelopeBuffered']], [sse, ['SseParser']]])
        for (const n of names) if (typeof mod[n] !== 'function') throw Error(`gateway export ${n} missing`);
      T.gateway = { receipt, merkle, json, canon, sse };
    } catch (e) { T.notes.push(`gateway target off: ${e.message}`); }
  }
  if (want.includes('sdk')) {
    try {
      if (!fs.existsSync(path.join(ROOT, 'sdk/dist/index.js'))) throw Error('sdk/dist not built');
      const sdk = await imp('sdk/dist/index.js');
      for (const n of ['encodeReceipt', 'decodeReceipt', 'leafOf', 'promiseMessage', 'merkleRoot', 'inclusionPath', 'verifyInclusion', 'verifyConsistency', 'consistencyProof', 'jcs'])
        if (typeof sdk[n] !== 'function') throw Error(`sdk export ${n} missing`);
      T.sdk = sdk;
    } catch (e) { T.notes.push(`sdk target off: ${e.message}`); }
  }
  if (want.includes('prog')) {
    try {
      const P = await imp('program/lib/bytes.mjs');
      for (const n of ['encodeReceipt', 'decodeReceipt', 'leafHash', 'promiseMsg', 'headMsg', 'settleMsg', 'batchLeaf', 'signersHash', 'sampleIndex', 'notaryReportData', 'merkleRoot', 'inclusionProof', 'rootFromProof'])
        if (typeof P[n] !== 'function') throw Error(`program-js export ${n} missing`);
      T.prog = P;
    } catch (e) { T.notes.push(`program-js target off: ${e.message}`); }
  }
  if (want.includes('log')) {
    try {
      const [receipt, merkle] = await Promise.all(['receipt', 'merkle'].map(m => imp(`log/lib/${m}.mjs`)));
      for (const [mod, names] of [[receipt, ['encodeReceipt', 'decodeReceipt', 'leafOf', 'promiseMsg', 'headMsg', 'sampleIndex', 'batchLeaf', 'reportData']],
        [merkle, ['root', 'inclusionPath', 'verifyInclusion', 'consistencyProof', 'verifyConsistency']]])
        for (const n of names) if (typeof mod[n] !== 'function') throw Error(`log export ${n} missing`);
      T.log = { receipt, merkle };
    } catch (e) { T.notes.push(`log target off: ${e.message}`); }
  }
  return T;
}
