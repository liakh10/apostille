/* CONTRACT §5, TDX: a DCAP quote v4/v5 checked with @phala/dcap-qvl (pure JS port of Intel's QVL logic: PCK chain to
   the pinned Intel SGX Root CA, both CRLs, TCB Info and QE Identity signatures, QE report signature and its binding to
   the attestation key, the quote signature, TCB level matching, TD attributes: no DEBUG, SEPT_VE_DISABLE set). Then the
   Apostille checks: report_data binds this notary key to this program, the dstack RTMR3 event log replays to RTMR3, and
   the measurement digest equals the registered one. */
import dcap from '@phala/dcap-qvl';
import { createHash } from 'node:crypto';
import { reportData, measurementDigest } from '../../../log/lib/receipt.mjs';
import { equal, hex, concat, enc, u32le } from '../../../log/lib/bytes.mjs';

const { QuoteVerifier, Quote } = dcap;
export const INTEL_ROOT_CA_DER = dcap.constants.TRUSTED_ROOT_CA_DER;
const sha384 = (...p) => new Uint8Array(p.reduce((h, x) => h.update(x), createHash('sha384')).digest());

/** default acceptable TCB statuses; anything else needs the witness operator to widen the policy on purpose */
export const DEFAULT_TCB_OK = ['UpToDate', 'SWHardeningNeeded'];

/** dstack runtime event digest: sha384(u32_le event_type ‖ ":" ‖ event ‖ ":" ‖ payload) */
export const dstackDigest = (eventType, event, payload) => sha384(u32le(eventType), enc.encode(':'), enc.encode(event), enc.encode(':'), payload);

/** replays the RTMR3 entries of a dstack event log; returns {rtmr3, composeHash, events} */
export function replayRtmr3(eventLog) {
  let r = new Uint8Array(48);
  let composeHash = null;
  const events = [];
  for (const e of eventLog || []) {
    if (Number(e.imr) !== 3) continue;
    const payload = Uint8Array.from(Buffer.from(e.event_payload || '', 'hex'));
    const digest = Uint8Array.from(Buffer.from(e.digest || '', 'hex'));
    if (digest.length !== 48) throw new Error(`RTMR3 event ${e.event} has a ${digest.length}-byte digest`);
    if (e.event && !equal(dstackDigest(Number(e.event_type), e.event, payload), digest)) throw new Error(`RTMR3 event ${e.event}: digest does not match its payload`);
    r = sha384(r, digest);
    if (e.event === 'compose-hash') {
      if (composeHash) throw new Error('two compose-hash events');
      if (payload.length !== 32) throw new Error('compose-hash payload is not 32 bytes');
      composeHash = payload;
    }
    events.push(e.event);
  }
  return { rtmr3: r, composeHash, events };
}

/**
 * @returns {{ok, problems[], status, advisories[], measurement, body, mrtd, rtmr[], reportData, composeHash}}
 */
export function verifyTdx({ quote, collateral, eventLog = null, programId, notary, expectedMeasurement = null, nowSecs, rootCaDer = INTEL_ROOT_CA_DER, tcbOk = DEFAULT_TCB_OK }) {
  const problems = [];
  const out = { ok: false, platform: 'tdx', problems, status: null, advisories: [], measurement: null };
  let report;
  try {
    const v = QuoteVerifier.newWithRootCa(Buffer.from(rootCaDer)).verify(Buffer.from(quote), collateral, nowSecs);
    out.status = v.status; out.advisories = v.advisory_ids || v.advisoryIds || [];
    report = v.report?.data?.base || v.report?.data || null;
  } catch (e) {
    problems.push({ code: 'DCAP', detail: e.message });
    try { const q = Quote.parse(Buffer.from(quote)); report = q.report.data.base || q.report.data; } catch { return out; }
  }
  if (!report || !report.mrTd) { problems.push({ code: 'NOT_TDX', detail: 'the quote has no TD report' }); return out; }
  if (out.status && !tcbOk.includes(out.status)) problems.push({ code: 'TCB_STATUS', detail: `TCB status ${out.status} is outside the policy (${tcbOk.join(', ')})` });
  const rd = Uint8Array.from(report.reportData);
  out.reportData = hex(rd);
  if (!equal(rd, reportData(programId, notary))) problems.push({ code: 'REPORT_DATA', detail: 'report_data does not bind this notary key to this program' });
  const rt = [report.rtMr0, report.rtMr1, report.rtMr2, report.rtMr3].map(x => Uint8Array.from(x));
  out.mrtd = hex(report.mrTd); out.rtmr = rt.map(hex);
  let composeHash = new Uint8Array(32);
  if (eventLog) {
    try {
      const r = replayRtmr3(eventLog);
      if (!equal(r.rtmr3, rt[3])) problems.push({ code: 'RTMR3_REPLAY', detail: 'the event log does not replay to RTMR3' });
      if (!r.composeHash) problems.push({ code: 'NO_COMPOSE_HASH', detail: 'the event log has no compose-hash event' });
      else composeHash = r.composeHash;
    } catch (e) { problems.push({ code: 'EVENT_LOG', detail: e.message }); }
  } else if (!rt[3].every(x => x === 0)) problems.push({ code: 'NO_EVENT_LOG', detail: 'RTMR3 is extended but no event log was published' });
  out.composeHash = hex(composeHash);
  out.body = concat(Uint8Array.from(report.mrTd), rt[0], rt[1], rt[2], composeHash);
  out.measurement = measurementDigest('tdx', out.body);
  if (expectedMeasurement && !equal(out.measurement, expectedMeasurement)) problems.push({ code: 'MEASUREMENT', detail: 'the measured build is not the registered one' });
  out.ok = problems.length === 0;
  return out;
}
