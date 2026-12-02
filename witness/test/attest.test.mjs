import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fromB58, fromHex, sha256 } from '../../log/lib/bytes.mjs';
import { verifyAttestation } from '../lib/attest/index.mjs';
import { verifyTdx, replayRtmr3, INTEL_ROOT_CA_DER } from '../lib/attest/tdx.mjs';
import { verifySnp } from '../lib/attest/snp.mjs';

const F = new URL('./fixtures/', import.meta.url);
const rd = p => new Uint8Array(fs.readFileSync(new URL(p, F)));
const js = p => JSON.parse(fs.readFileSync(new URL(p, F), 'utf8'));
const T = js('tdx/meta.json'), S = js('snp/meta.json');
const tdxBase = () => ({ platform: 'tdx', quote: rd('tdx/quote.bin'), collateral: js('tdx/collateral.json'), eventLog: js('tdx/event_log.json'),
  programId: fromB58(T.program_id), notary: fromB58(T.notary), expectedMeasurement: fromHex(T.measurement), nowSecs: T.now_secs, intelRoot: rd('tdx/root.der') });
const snpBase = () => ({ platform: 'snp', quote: rd('snp/report.bin'), collateral: { vcek_der_hex: Buffer.from(rd('snp/vcek.der')).toString('hex'), ask_der_hex: Buffer.from(rd('snp/ask.der')).toString('hex'), ark_der_hex: Buffer.from(rd('snp/ark.der')).toString('hex') },
  arkPins: [S.ark_sha256], minTcb: { Milan: { bootloader: 4, tee: 0, snp: 22, microcode: 213 } }, programId: fromB58(S.program_id), notary: fromB58(S.notary), expectedMeasurement: fromHex(S.measurement) });
const codes = r => r.problems.map(p => p.code);

test('TDX: the recorded quote passes full DCAP verification and every Apostille binding', () => {
  const r = verifyAttestation({ ...tdxBase(), quoteHash: sha256(rd('tdx/quote.bin')) });
  assert.deepEqual(r.problems, []);
  assert.equal(r.status, 'UpToDate');
  assert.equal(Buffer.from(r.measurement).toString('hex'), T.measurement);
  assert.equal(r.composeHash, T.compose_hash);
});

test('TDX: each defect is caught', () => {
  const b = tdxBase();
  assert.ok(codes(verifyAttestation({ ...b, intelRoot: INTEL_ROOT_CA_DER })).includes('DCAP'), 'the test PKI is not Intel');
  assert.ok(codes(verifyAttestation({ ...b, programId: sha256('other') })).includes('REPORT_DATA'));
  assert.ok(codes(verifyAttestation({ ...b, notary: sha256('other') })).includes('REPORT_DATA'));
  assert.ok(codes(verifyAttestation({ ...b, expectedMeasurement: sha256('other') })).includes('MEASUREMENT'));
  assert.ok(codes(verifyAttestation({ ...b, quoteHash: sha256('other') })).includes('QUOTE_HASH'));
  assert.ok(codes(verifyAttestation({ ...b, nowSecs: Date.parse('2028-01-01') / 1000 })).includes('DCAP'), 'stale collateral');
  for (const off of [10, 48 + 200, 48 + 520, 700, 1000]) {
    const q = rd('tdx/quote.bin'); q[off] ^= 1;
    assert.ok(codes(verifyAttestation({ ...b, quote: q })).length > 0, `byte ${off}`);
  }
  const c = js('tdx/collateral.json'); c.tcb_info = c.tcb_info.replace('UpToDate', 'UpToDatX');
  assert.ok(codes(verifyAttestation({ ...b, collateral: c })).includes('DCAP'));
  const log = js('tdx/event_log.json'); log[3].event_payload = Buffer.from(sha256('another compose')).toString('hex');
  assert.ok(codes(verifyAttestation({ ...b, eventLog: log })).includes('EVENT_LOG'));
  const log2 = js('tdx/event_log.json'); log2.splice(4, 1);
  assert.ok(codes(verifyAttestation({ ...b, eventLog: log2 })).includes('RTMR3_REPLAY'));
  assert.ok(codes(verifyAttestation({ ...b, eventLog: null })).includes('NO_EVENT_LOG'));
  assert.ok(codes(verifyTdx({ ...b, rootCaDer: b.intelRoot, tcbOk: ['SWHardeningNeeded'] })).includes('TCB_STATUS'));
  assert.ok(codes(verifyAttestation({ ...b, platform: 'none' })).includes('PLATFORM'));
  assert.ok(codes(verifyAttestation({ ...b, collateral: null })).includes('NO_COLLATERAL'));
});

test('TDX: RTMR3 replay alone', () => {
  const r = replayRtmr3(js('tdx/event_log.json'));
  assert.equal(Buffer.from(r.composeHash).toString('hex'), T.compose_hash);
  assert.deepEqual(r.events, ['system-preparing', 'app-id', 'compose-hash', 'instance-id', 'boot-mr-done', 'key-provider']);
});

test('SNP: the recorded report passes the chain, the TCB binding and every Apostille binding', () => {
  const r = verifyAttestation(snpBase());
  assert.deepEqual(r.problems, []);
  assert.equal(Buffer.from(r.measurement).toString('hex'), S.measurement);
  assert.deepEqual(r.reportedTcb, S.reported_tcb);
});

test('SNP: each defect is caught', () => {
  const b = snpBase();
  assert.ok(codes(verifyAttestation({ ...b, arkPins: [] })).includes('ARK_PIN'));
  assert.deepEqual(codes(verifyAttestation({ ...b, minTcb: {} })), ['NO_TCB_POLICY']);
  assert.deepEqual(codes(verifyAttestation({ ...b, minTcb: { 'Milan-B0': { snp: 23 } } })), ['TCB_LOW']);
  assert.deepEqual(codes(verifyAttestation({ ...b, minTcb: { Milan: { microcode: 213, snp: 22 } } })), []);
  assert.ok(codes(verifyAttestation({ ...b, programId: sha256('x') })).includes('REPORT_DATA'));
  assert.ok(codes(verifyAttestation({ ...b, expectedMeasurement: sha256('x') })).includes('MEASUREMENT'));
  const dbg = rd('snp/report.bin'); dbg[10] |= 0x08; // policy bit 19
  assert.deepEqual(codes(verifyAttestation({ ...b, quote: dbg })).sort(), ['DEBUG', 'REPORT_SIG']);
  const tcb = rd('snp/report.bin'); tcb[0x180 + 7] ^= 1; // reported microcode SPL
  assert.deepEqual(codes(verifyAttestation({ ...b, quote: tcb })).sort(), ['REPORT_SIG', 'TCB_LOW', 'VCEK_TCB']);
  const chip = rd('snp/report.bin'); chip[0x1a0] ^= 1;
  assert.deepEqual(codes(verifyAttestation({ ...b, quote: chip })).sort(), ['REPORT_SIG', 'VCEK_HWID']);
  const vm = rd('snp/report.bin'); vm[0x30] = 1;
  assert.ok(codes(verifyAttestation({ ...b, quote: vm })).includes('VMPL'));
  const sig = rd('snp/report.bin'); sig[0x2a0 + 3] ^= 1;
  assert.deepEqual(codes(verifyAttestation({ ...b, quote: sig })), ['REPORT_SIG']);
  // ASK and VCEK swapped roles: the chain breaks
  const swapped = { ...b.collateral, ask_der_hex: b.collateral.ark_der_hex };
  assert.ok(codes(verifyAttestation({ ...b, collateral: swapped })).includes('VCEK_SIG'));
  assert.ok(codes(verifySnp({ ...b, report: rd('snp/report.bin').slice(0, 1000), certs: {} })).includes('REPORT_FORMAT'));
});
