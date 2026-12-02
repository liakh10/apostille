/* One entry for the witness: read a notary's published attestation from the log store (CONTRACT §6 layout), check it is
   the quote the program recorded (Notary.quote_hash), and run the platform's verifier (CONTRACT §5). */
import fs from 'node:fs';
import { sha256, equal, hex, b58 } from '../../../log/lib/bytes.mjs';
import { attPath } from '../../../log/lib/store.mjs';
import { verifyTdx, INTEL_ROOT_CA_DER } from './tdx.mjs';
import { verifySnp } from './snp.mjs';

const here = new URL('../../roots/', import.meta.url);
/** AMD ARK pins (SHA-256 of the DER); filled from AMD KDS by the launch step, see roots/README.md */
const amd = () => { try { return JSON.parse(fs.readFileSync(new URL('amd.json', here), 'utf8')); } catch { return {}; } };
export const amdPins = () => amd().ark_sha256 || [];
/** AP-27: minimum reported TCB per product (Milan, Genoa, …) */
export const amdMinTcb = () => amd().min_tcb || {};

export async function readAttestation(store, notary) {
  const nb = typeof notary === 'string' ? notary : b58(notary);
  const [platform, quote, collateral, eventLog] = await Promise.all(['platform', 'quote.bin', 'collateral.json', 'event_log.json'].map(f => store.get(attPath(nb, f))));
  const txt = b => (b ? Buffer.from(b).toString('utf8') : null);
  return { platform: txt(platform)?.trim() || null, quote, collateral: collateral ? JSON.parse(txt(collateral)) : null, eventLog: eventLog ? JSON.parse(txt(eventLog)) : null };
}

/**
 * @param o {platform, quote, collateral, eventLog, programId, notary, quoteHash?, expectedMeasurement?, nowSecs, intelRoot?, arkPins?, tcbOk?}
 */
export function verifyAttestation(o) {
  const problems = [];
  if (!o.platform || !['tdx', 'snp'].includes(o.platform)) return { ok: false, platform: o.platform, problems: [{ code: 'PLATFORM', detail: `platform ${o.platform ?? 'missing'}: only tdx and snp are Grade A` }] };
  if (!o.quote) return { ok: false, platform: o.platform, problems: [{ code: 'NO_QUOTE', detail: 'quote.bin is not published' }] };
  if (o.quoteHash && !equal(sha256(o.quote), o.quoteHash)) problems.push({ code: 'QUOTE_HASH', detail: 'the published quote is not the one recorded on chain' });
  let r;
  if (o.platform === 'tdx') {
    if (!o.collateral) return { ok: false, platform: 'tdx', problems: [...problems, { code: 'NO_COLLATERAL', detail: 'collateral.json is not published' }] };
    r = verifyTdx({ quote: o.quote, collateral: o.collateral, eventLog: o.eventLog, programId: o.programId, notary: o.notary, expectedMeasurement: o.expectedMeasurement, nowSecs: o.nowSecs ?? Date.now() / 1000, rootCaDer: o.intelRoot ?? INTEL_ROOT_CA_DER, tcbOk: o.tcbOk });
  } else {
    const c = o.collateral || {};
    const certs = { vcek: c.vcek_der_hex && Buffer.from(c.vcek_der_hex, 'hex'), ask: c.ask_der_hex && Buffer.from(c.ask_der_hex, 'hex'), ark: c.ark_der_hex && Buffer.from(c.ark_der_hex, 'hex') };
    if (!certs.vcek || !certs.ask || !certs.ark) return { ok: false, platform: 'snp', problems: [...problems, { code: 'NO_COLLATERAL', detail: 'collateral.json needs vcek_der_hex, ask_der_hex, ark_der_hex' }] };
    r = verifySnp({ report: o.quote, certs, arkPins: o.arkPins ?? amdPins(), minTcb: o.minTcb ?? amdMinTcb(), programId: o.programId, notary: o.notary, expectedMeasurement: o.expectedMeasurement });
  }
  r.problems.unshift(...problems);
  r.ok = r.problems.length === 0;
  r.quoteHash = hex(sha256(o.quote));
  return r;
}
