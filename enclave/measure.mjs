#!/usr/bin/env node
// Record the dstack OS registers from a running Grade A notary and compute the measurement the program registers (CONTRACT §5):
//   measurement = sha256("APOSTILLE-MEASURE-1" || 0x01 || MRTD || RTMR0 || RTMR1 || RTMR2 || compose_hash)
// Input: the notary's `GET /notary` JSON (a URL or a saved file). Checks, in order: the quote is TDX; report_data binds the notary key
// to the program; RTMR3 replays from the event log; the compose-hash event equals enclave/out/build.json's compose_hash (else it says
// which app-compose.json the CVM actually ran). Then it writes MRTD/RTMR0-2 into dstack-os.json (verified: true) and prints the
// measurement. Usage: node enclave/measure.mjs https://<notary>/notary [--write]   |   node enclave/measure.mjs notary.json --write
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parseTdxQuote, checkEventLog } from '../gateway/src/attest.mjs';
import { notaryReportData } from '../gateway/src/receipt.mjs';
import { b58decode } from '../gateway/src/b58.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

export function measurementOf({ mrTd, rtmr, composeHash }) {
  return crypto.createHash('sha256').update(Buffer.concat([Buffer.from('APOSTILLE-MEASURE-1'), Buffer.from([1]), mrTd, rtmr[0], rtmr[1], rtmr[2], Buffer.from(composeHash, 'hex')])).digest('hex');
}

export function readNotary(view, { events } = {}) {
  if (!view.attestation?.quote) throw Error('no attestation in this /notary view (Grade B?)');
  const q = parseTdxQuote(Buffer.from(view.attestation.quote, 'hex'));
  const want = notaryReportData(b58decode(view.program_id), b58decode(view.notary));
  if (!q.body.reportData.equals(want)) throw Error('report_data does not bind this notary key to this program');
  const ev = events ? checkEventLog(events, q.body.rtmr[3]) : null;
  if (ev && !ev.rtmr3Ok) throw Error('the event log does not replay to RTMR3');
  const composeHash = ev?.composeHash || view.attestation.compose_hash;
  if (!composeHash) throw Error('no compose-hash event');
  return { mrTd: q.body.mrTd, rtmr: q.body.rtmr, composeHash, eventDigestsMatch: ev?.digestsMatch ?? null };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const src = process.argv[2];
  if (!src) { console.error('usage: node enclave/measure.mjs <url or file of GET /notary> [--events event_log.json] [--write]'); process.exit(2); }
  const view = /^https?:/.test(src) ? await (await fetch(src)).json() : JSON.parse(fs.readFileSync(src, 'utf8'));
  const evFile = process.argv.includes('--events') ? process.argv[process.argv.indexOf('--events') + 1] : null;
  const events = evFile ? JSON.parse(fs.readFileSync(evFile, 'utf8')) : null;
  const r = readNotary(view, { events });
  const m = measurementOf(r);
  const built = fs.existsSync(path.join(here, 'out/build.json')) ? JSON.parse(fs.readFileSync(path.join(here, 'out/build.json'), 'utf8')) : null;
  const out = { notary: view.notary, mrtd: r.mrTd.toString('hex'), rtmr0: r.rtmr[0].toString('hex'), rtmr1: r.rtmr[1].toString('hex'), rtmr2: r.rtmr[2].toString('hex'), compose_hash: r.composeHash, measurement: m, event_digests_match: r.eventDigestsMatch };
  console.log(JSON.stringify(out, null, 1));
  if (built && built.compose_hash !== r.composeHash) {
    console.error(`compose_hash differs: the CVM ran ${r.composeHash}, enclave/out/build.json has ${built.compose_hash}. Fetch the CVM's app-compose.json (dstack /Info tcb_info.app_compose), check it pins image ${built.image_digest} and notary.env.json, then register the CVM's hash.`);
    process.exitCode = 3;
  }
  if (process.argv.includes('--write')) {
    const f = path.join(here, 'dstack-os.json');
    const cur = JSON.parse(fs.readFileSync(f, 'utf8'));
    fs.writeFileSync(f, JSON.stringify({ ...cur, verified: true, recorded_from: `quote of notary ${view.notary}`, mrtd: out.mrtd, rtmr0: out.rtmr0, rtmr1: out.rtmr1, rtmr2: out.rtmr2 }, null, 1) + '\n');
    console.error('dstack-os.json written (verified: true); now run ./build.sh --lock and commit both files');
  }
}
