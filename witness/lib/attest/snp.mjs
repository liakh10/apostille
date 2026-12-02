/* CONTRACT §5, SEV-SNP: an attestation report (version ≥ 2, 1184 bytes) signed by the chip's VCEK (ECDSA P-384), the
   VCEK chained VCEK ← ASK ← ARK with RSASSA-PSS SHA-384, the ARK pinned by its SHA-256 (roots/amd.json). The VCEK's
   TCB extensions must equal the report's REPORTED_TCB and its hwID the CHIP_ID; the guest policy must forbid debug;
   VMPL 0; report_data binds the notary; MEASUREMENT ‖ HOST_DATA give the measurement digest. */
import { X509Certificate, verify as cverify, createHash } from 'node:crypto';
import { certExtensions, readTlv, intValue } from '../der.mjs';
import { reportData, measurementDigest } from '../../../log/lib/receipt.mjs';
import { equal, hex, concat } from '../../../log/lib/bytes.mjs';

export const REPORT_LEN = 0x4a0;
const SIGNED_LEN = 0x2a0;
const OID = { bl: '1.3.6.1.4.1.3704.1.3.1', tee: '1.3.6.1.4.1.3704.1.3.2', snp: '1.3.6.1.4.1.3704.1.3.3', ucode: '1.3.6.1.4.1.3704.1.3.8', hwid: '1.3.6.1.4.1.3704.1.4', product: '1.3.6.1.4.1.3704.1.2' };
const POLICY_DEBUG = 1n << 19n;

export function parseReport(b) {
  if (b.length !== REPORT_LEN) throw new Error(`an SNP report is ${REPORT_LEN} bytes, got ${b.length}`);
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const tcb = o => { const v = b.subarray(o, o + 8); return { bootloader: v[0], tee: v[1], snp: v[6], microcode: v[7], raw: dv.getBigUint64(o, true) }; };
  return {
    version: dv.getUint32(0, true), guestSvn: dv.getUint32(4, true), policy: dv.getBigUint64(8, true), vmpl: dv.getUint32(0x30, true),
    signatureAlgo: dv.getUint32(0x34, true), currentTcb: tcb(0x38), platformInfo: dv.getBigUint64(0x40, true), flags: dv.getUint32(0x48, true),
    reportData: b.slice(0x50, 0x90), measurement: b.slice(0x90, 0xc0), hostData: b.slice(0xc0, 0xe0), idKeyDigest: b.slice(0xe0, 0x110),
    reportedTcb: tcb(0x180), chipId: b.slice(0x1a0, 0x1e0), signedBytes: b.subarray(0, SIGNED_LEN),
    sigR: b.slice(0x2a0, 0x2a0 + 72), sigS: b.slice(0x2a0 + 72, 0x2a0 + 144),
  };
}

/** the 72-byte little-endian r, s → a 96-byte big-endian P-384 signature (IEEE P1363) */
export function p1363(sigR, sigS) {
  const be = x => Uint8Array.from(x.slice(0, 48)).reverse();
  if (sigR.slice(48).some(v => v) || sigS.slice(48).some(v => v)) throw new Error('signature components exceed 48 bytes');
  return concat(be(sigR), be(sigS));
}

const sha256hex = d => createHash('sha256').update(d).digest('hex');
const spl = (ext, oid) => { const e = ext.get(oid); if (!e) throw new Error(`VCEK lacks ${oid}`); const t = readTlv(e.value, 0); if (t.tag !== 0x02) throw new Error(`VCEK ${oid} is not an INTEGER`); return Number(intValue(t.value)); };

/**
 * @param certs {vcek, ask, ark} DER bytes; arkPins: hex SHA-256 of trusted ARK DERs
 */
/**
 * minTcb: {<product name>: {bootloader, tee, snp, microcode}} (AP-27): the reported TCB must be at least this, per component;
 * a product without an entry fails closed (NO_TCB_POLICY).
 */
export function verifySnp({ report, certs, arkPins, minTcb = {}, programId, notary, expectedMeasurement = null, allowDebug = false }) {
  const problems = [];
  const out = { ok: false, platform: 'snp', problems, measurement: null };
  let r;
  try { r = parseReport(Uint8Array.from(report)); } catch (e) { problems.push({ code: 'REPORT_FORMAT', detail: e.message }); return out; }
  if (r.version < 2) problems.push({ code: 'REPORT_VERSION', detail: `report version ${r.version}` });
  if (r.signatureAlgo !== 1) problems.push({ code: 'SIG_ALGO', detail: `signature algorithm ${r.signatureAlgo}, want 1 (ECDSA P-384 SHA-384)` });
  if (r.vmpl !== 0) problems.push({ code: 'VMPL', detail: `report from VMPL ${r.vmpl}` });
  if ((r.policy & POLICY_DEBUG) && !allowDebug) problems.push({ code: 'DEBUG', detail: 'the guest policy allows debugging' });
  // the chain
  try {
    const ark = new X509Certificate(Buffer.from(certs.ark)), ask = new X509Certificate(Buffer.from(certs.ask)), vcek = new X509Certificate(Buffer.from(certs.vcek));
    if (!arkPins.includes(sha256hex(ark.raw))) problems.push({ code: 'ARK_PIN', detail: 'the ARK is not a pinned AMD root' });
    if (!ark.verify(ark.publicKey)) problems.push({ code: 'ARK_SIG', detail: 'the ARK is not self-signed' });
    if (!ask.checkIssued(ark) || !ask.verify(ark.publicKey)) problems.push({ code: 'ASK_SIG', detail: 'the ASK is not signed by the ARK' });
    if (!vcek.checkIssued(ask) || !vcek.verify(ask.publicKey)) problems.push({ code: 'VCEK_SIG', detail: 'the VCEK is not signed by the ASK' });
    if (!ark.ca || !ask.ca) problems.push({ code: 'CA_FLAGS', detail: 'ARK and ASK must be CA certificates' });
    const ext = certExtensions(vcek.raw);
    const want = { bl: r.reportedTcb.bootloader, tee: r.reportedTcb.tee, snp: r.reportedTcb.snp, ucode: r.reportedTcb.microcode };
    for (const k of Object.keys(want)) if (spl(ext, OID[k]) !== want[k]) problems.push({ code: 'VCEK_TCB', detail: `VCEK ${k} SPL ${spl(ext, OID[k])} differs from the report's reported TCB ${want[k]}` });
    const prodTlv = ext.get(OID.product)?.value;
    const product = prodTlv ? Buffer.from(readTlv(prodTlv, 0).value).toString('latin1') : null;
    out.product = product;
    const family = product?.split('-')[0];
    const min = minTcb[product] || minTcb[family];
    if (!min) problems.push({ code: 'NO_TCB_POLICY', detail: `no minimum TCB pinned for ${product ?? 'an unnamed product'}` });
    else for (const k of ['bootloader', 'tee', 'snp', 'microcode']) if (r.reportedTcb[k] < (min[k] ?? 0)) problems.push({ code: 'TCB_LOW', detail: `${k} SPL ${r.reportedTcb[k]} below the pinned minimum ${min[k]}` });
    const hw = ext.get(OID.hwid)?.value;
    const hwid = hw && hw.length === 66 && hw[0] === 0x04 ? hw.subarray(2) : hw;
    if (!hwid || !equal(Uint8Array.from(hwid), r.chipId)) problems.push({ code: 'VCEK_HWID', detail: 'the VCEK is for another chip' });
    if (vcek.publicKey.asymmetricKeyDetails?.namedCurve !== 'secp384r1') problems.push({ code: 'VCEK_KEY', detail: 'the VCEK key is not P-384' });
    if (!cverify('sha384', r.signedBytes, { key: vcek.publicKey, dsaEncoding: 'ieee-p1363' }, p1363(r.sigR, r.sigS))) problems.push({ code: 'REPORT_SIG', detail: 'the report signature does not verify under the VCEK' });
  } catch (e) { problems.push({ code: 'CHAIN', detail: e.message }); }
  out.reportData = hex(r.reportData);
  if (!equal(r.reportData, reportData(programId, notary))) problems.push({ code: 'REPORT_DATA', detail: 'report_data does not bind this notary key to this program' });
  out.body = concat(r.measurement, r.hostData);
  out.measurement = measurementDigest('snp', out.body);
  out.launchMeasurement = hex(r.measurement); out.hostData = hex(r.hostData);
  out.reportedTcb = { bootloader: r.reportedTcb.bootloader, tee: r.reportedTcb.tee, snp: r.reportedTcb.snp, microcode: r.reportedTcb.microcode };
  if (expectedMeasurement && !equal(out.measurement, expectedMeasurement)) problems.push({ code: 'MEASUREMENT', detail: 'the measured launch is not the registered one' });
  out.ok = problems.length === 0;
  return out;
}
