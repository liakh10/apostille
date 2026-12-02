/* Records the sample attestations the tests replay: a TDX quote v4 with its full DCAP collateral and a dstack RTMR3 event
   log, and an SEV-SNP report v3 with its VCEK/ASK/ARK chain. They are made under TEST roots (an "Intel-shaped" P-256
   PKI and an "AMD-shaped" RSA-PSS PKI) because no TEE host exists before launch; the byte formats, the extensions, the
   CRLs and the signed JSON are the real ones, and the verifiers run the production code path with the root swapped.
   The first real quote from the launch CVM is recorded next to these (owner step: TEE host).
     node scripts/make-fixtures.mjs          writes test/fixtures/{tdx,snp}/ (overwrites)
*/
import 'reflect-metadata';
import fs from 'node:fs';
import path from 'node:path';
import { webcrypto, createHash, randomBytes, sign as csign, createPrivateKey } from 'node:crypto';
import * as x509 from '@peculiar/x509';
import { seq, octet, int, enumerated, oid, ia5 } from '../lib/der.mjs';
import { reportData, measurementDigest } from '../../log/lib/receipt.mjs';
import { concat, u16le, u32le, b58, sha256 } from '../../log/lib/bytes.mjs';
import { dstackDigest } from '../lib/attest/tdx.mjs';

x509.cryptoProvider.set(webcrypto);
const subtle = webcrypto.subtle;
const here = path.dirname(new URL(import.meta.url).pathname);
const outDir = path.join(here, '..', 'test', 'fixtures');
const sha384 = (...p) => new Uint8Array(p.reduce((h, x) => h.update(x), createHash('sha384')).digest());

// the binding every sample carries: a fixed program id and notary key (public only; no secret is involved)
const PROGRAM_ID = sha256('apostille-fixture-program');
const NOTARY = sha256('apostille-fixture-notary');
const NOW = new Date('2026-12-02T00:00:00Z');
const NB = new Date('2026-01-01T00:00:00Z'), NA = new Date('2046-01-01T00:00:00Z');
const ISSUE = '2026-11-01T00:00:00Z', NEXT = '2027-11-01T00:00:00Z';
const ec = { name: 'ECDSA', namedCurve: 'P-256' }, ecSig = { name: 'ECDSA', hash: 'SHA-256' };
const KU = x509.KeyUsageFlags;
const pem = c => c.toString('pem');
const der = c => new Uint8Array(c.rawData);
const rawSig = async (key, data, hash = 'SHA-256') => new Uint8Array(await subtle.sign({ name: 'ECDSA', hash }, key, data));
const rawPub = async key => new Uint8Array(await subtle.exportKey('raw', key)).slice(1); // x ‖ y

async function tdx() {
  const rootKeys = await subtle.generateKey(ec, true, ['sign', 'verify']);
  const pckCaKeys = await subtle.generateKey(ec, true, ['sign', 'verify']);
  const pckKeys = await subtle.generateKey(ec, true, ['sign', 'verify']);
  const tcbKeys = await subtle.generateKey(ec, true, ['sign', 'verify']);
  const attKeys = await subtle.generateKey(ec, true, ['sign', 'verify']);
  const rootName = 'CN=Apostille Test SGX Root CA, O=Apostille Test, C=US';
  const pckCaName = 'CN=Apostille Test SGX PCK Platform CA, O=Apostille Test, C=US';
  const root = await x509.X509CertificateGenerator.createSelfSigned({ serialNumber: '01', name: rootName, notBefore: NB, notAfter: NA, keys: rootKeys, signingAlgorithm: ecSig,
    extensions: [new x509.BasicConstraintsExtension(true, 1, true), new x509.KeyUsagesExtension(KU.keyCertSign | KU.cRLSign, true)] });
  const pckCa = await x509.X509CertificateGenerator.create({ serialNumber: '02', subject: pckCaName, issuer: rootName, notBefore: NB, notAfter: NA, publicKey: pckCaKeys.publicKey, signingKey: rootKeys.privateKey, signingAlgorithm: ecSig,
    extensions: [new x509.BasicConstraintsExtension(true, 0, true), new x509.KeyUsagesExtension(KU.keyCertSign | KU.cRLSign, true)] });
  const tcbSigner = await x509.X509CertificateGenerator.create({ serialNumber: '03', subject: 'CN=Apostille Test SGX TCB Signing, O=Apostille Test, C=US', issuer: rootName, notBefore: NB, notAfter: NA, publicKey: tcbKeys.publicKey, signingKey: rootKeys.privateKey, signingAlgorithm: ecSig,
    extensions: [new x509.BasicConstraintsExtension(false, undefined, true), new x509.KeyUsagesExtension(KU.digitalSignature | KU.nonRepudiation, true)] });
  // the Intel SGX extension: PPID, TCB (comp01..16, PCESVN, CPUSVN), PCE-ID, FMSPC, SGX type
  const cpuSvn = Uint8Array.from([2, 2, 2, 2, 3, 1, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0]);
  const pceSvn = 13, fmspc = Uint8Array.from([0x00, 0x80, 0x6f, 0x05, 0x00, 0x00]);
  const S = '1.2.840.113741.1.13.1';
  const tcbSeq = seq(...[...cpuSvn].map((v, i) => seq(oid(`${S}.2.${i + 1}`), int(v))), seq(oid(`${S}.2.17`), int(pceSvn)), seq(oid(`${S}.2.18`), octet(cpuSvn)));
  const sgxExt = seq(seq(oid(`${S}.1`), octet(randomBytes(16))), seq(oid(`${S}.2`), tcbSeq), seq(oid(`${S}.3`), octet(Uint8Array.of(0, 0))), seq(oid(`${S}.4`), octet(fmspc)), seq(oid(`${S}.5`), enumerated(0)));
  const pck = await x509.X509CertificateGenerator.create({ serialNumber: '0a', subject: 'CN=Apostille Test SGX PCK Certificate, O=Apostille Test, C=US', issuer: pckCaName, notBefore: NB, notAfter: NA, publicKey: pckKeys.publicKey, signingKey: pckCaKeys.privateKey, signingAlgorithm: ecSig,
    extensions: [new x509.BasicConstraintsExtension(false, undefined, true), new x509.KeyUsagesExtension(KU.digitalSignature | KU.nonRepudiation, true), new x509.Extension(S, false, sgxExt)] });
  const crl = async (issuer, key, entries = []) => new Uint8Array((await x509.X509CrlGenerator.create({ issuer, thisUpdate: new Date(ISSUE), nextUpdate: new Date(NEXT), signingKey: key, signingAlgorithm: ecSig, entries })).rawData);
  const rootCrl = await crl(rootName, rootKeys.privateKey);
  const pckCrl = await crl(pckCaName, pckCaKeys.privateKey, [{ serialNumber: '7f', revocationDate: new Date(ISSUE), reason: x509.X509CrlReason.keyCompromise }]);

  const comps = v => v.map(svn => ({ svn }));
  const teeTcbSvn = Uint8Array.from([5, 1, 2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  const tcbInfo = JSON.stringify({ id: 'TDX', version: 3, issueDate: ISSUE, nextUpdate: NEXT, fmspc: '00806F050000', pceId: '0000', tcbType: 0, tcbEvaluationDataNumber: 17,
    tcbLevels: [
      { tcb: { sgxtcbcomponents: comps([...cpuSvn]), pcesvn: 13, tdxtcbcomponents: comps([...teeTcbSvn]) }, tcbDate: '2026-08-01T00:00:00Z', tcbStatus: 'UpToDate', advisoryIDs: [] },
      { tcb: { sgxtcbcomponents: comps(new Array(16).fill(0)), pcesvn: 5, tdxtcbcomponents: comps(new Array(16).fill(0)) }, tcbDate: '2025-01-01T00:00:00Z', tcbStatus: 'OutOfDate', advisoryIDs: ['INTEL-SA-TEST'] },
    ] });
  const qeMrSigner = sha256('apostille-test-qe-signer');
  const qeIdentity = JSON.stringify({ id: 'TD_QE', version: 2, issueDate: ISSUE, nextUpdate: NEXT, tcbEvaluationDataNumber: 17, miscselect: '00000000', miscselectMask: 'FFFFFFFF',
    attributes: '11000000000000000000000000000000', attributesMask: 'FBFFFFFFFFFFFFFF0000000000000000', mrsigner: Buffer.from(qeMrSigner).toString('hex').toUpperCase(), isvprodid: 2,
    tcbLevels: [{ tcb: { isvsvn: 4 }, tcbDate: '2026-08-01T00:00:00Z', tcbStatus: 'UpToDate' }] });

  // the dstack RTMR3 log: the app's compose hash among the boot events
  const composeHash = sha256('apostille-fixture-app-compose.json');
  const ET = 0x08000001;
  const ev = (event, payload) => ({ imr: 3, event_type: ET, digest: Buffer.from(dstackDigest(ET, event, payload)).toString('hex'), event, event_payload: Buffer.from(payload).toString('hex') });
  const eventLog = [
    { imr: 0, event_type: 0x80000001, digest: Buffer.from(sha384('fw')).toString('hex'), event: '', event_payload: '' },
    ev('system-preparing', new Uint8Array(0)), ev('app-id', sha256('apostille-app').slice(0, 20)), ev('compose-hash', composeHash),
    ev('instance-id', randomBytes(20)), ev('boot-mr-done', new Uint8Array(0)), ev('key-provider', new TextEncoder().encode('{"name":"kms"}')),
  ];
  let rtmr3 = new Uint8Array(48);
  for (const e of eventLog) if (e.imr === 3) rtmr3 = sha384(rtmr3, Buffer.from(e.digest, 'hex'));

  const mrtd = sha384('apostille-fixture-mrtd'), rtmr = [sha384('rtmr0'), sha384('rtmr1'), sha384('rtmr2')];
  const header = concat(u16le(4), u16le(2), u32le(0x81), u16le(0), u16le(pceSvn), Uint8Array.from([0x93, 0x9A, 0x72, 0x33, 0xF7, 0x9C, 0x4C, 0xA9, 0x94, 0x0A, 0x0D, 0xB3, 0x95, 0x7F, 0x06, 0x07]), new Uint8Array(20));
  const tdAttributes = Uint8Array.from([0, 0, 0, 0x10, 0, 0, 0, 0]);
  const body = concat(teeTcbSvn, sha384('mrseam'), new Uint8Array(48), new Uint8Array(8), tdAttributes, Uint8Array.from([0xe7, 0x1a, 0x06, 0, 0, 0, 0, 0]),
    mrtd, new Uint8Array(48), new Uint8Array(48), new Uint8Array(48), rtmr[0], rtmr[1], rtmr[2], rtmr3, reportData(PROGRAM_ID, NOTARY));
  if (body.length !== 584) throw new Error('TD report length');
  const attPub = await rawPub(attKeys.publicKey);
  const quoteSig = await rawSig(attKeys.privateKey, concat(header, body));
  const qeAuth = randomBytes(32);
  const qeReport = concat(cpuSvn, u32le(0), new Uint8Array(28), Uint8Array.from([0x11, ...new Array(15).fill(0)]), sha256('qe-mrenclave'), new Uint8Array(32), qeMrSigner, new Uint8Array(96),
    u16le(2), u16le(4), new Uint8Array(60), concat(sha256(attPub, qeAuth), new Uint8Array(32)));
  if (qeReport.length !== 384) throw new Error('QE report length');
  const qeReportSig = await rawSig(pckKeys.privateKey, qeReport);
  const chainPem = new TextEncoder().encode(pem(pck) + '\n' + pem(pckCa) + '\n' + pem(root) + '\n');
  const inner = concat(u16le(5), u32le(chainPem.length), chainPem);
  const qeCert = concat(qeReport, qeReportSig, u16le(qeAuth.length), qeAuth, inner);
  const auth = concat(quoteSig, attPub, u16le(6), u32le(qeCert.length), qeCert);
  const quote = concat(header, body, u32le(auth.length), auth);

  const collateral = {
    pck_crl_issuer_chain: pem(pckCa) + '\n' + pem(root) + '\n', root_ca_crl: Array.from(rootCrl), pck_crl: Array.from(pckCrl),
    tcb_info_issuer_chain: pem(tcbSigner) + '\n' + pem(root) + '\n', tcb_info: tcbInfo, tcb_info_signature: Array.from(await rawSig(tcbKeys.privateKey, new TextEncoder().encode(tcbInfo))),
    qe_identity_issuer_chain: pem(tcbSigner) + '\n' + pem(root) + '\n', qe_identity: qeIdentity, qe_identity_signature: Array.from(await rawSig(tcbKeys.privateKey, new TextEncoder().encode(qeIdentity))),
    pck_certificate_chain: null,
  };
  const measurement = measurementDigest('tdx', concat(mrtd, ...rtmr, composeHash));
  const dir = path.join(outDir, 'tdx');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'quote.bin'), quote);
  fs.writeFileSync(path.join(dir, 'collateral.json'), JSON.stringify(collateral));
  fs.writeFileSync(path.join(dir, 'event_log.json'), JSON.stringify(eventLog, null, 1));
  fs.writeFileSync(path.join(dir, 'root.der'), der(root));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ note: 'TEST PKI, not Intel: verify with root.der', program_id: b58(PROGRAM_ID), notary: b58(NOTARY), now_secs: NOW.getTime() / 1000,
    measurement: Buffer.from(measurement).toString('hex'), compose_hash: Buffer.from(composeHash).toString('hex'), mrtd: Buffer.from(mrtd).toString('hex'), tcb_status: 'UpToDate' }, null, 1));
}

async function snp() {
  const pss = { name: 'RSA-PSS', hash: 'SHA-384', saltLength: 48 };
  const rsa = { name: 'RSA-PSS', modulusLength: 4096, publicExponent: Uint8Array.of(1, 0, 1), hash: 'SHA-384' };
  const arkKeys = await subtle.generateKey(rsa, true, ['sign', 'verify']);
  const askKeys = await subtle.generateKey(rsa, true, ['sign', 'verify']);
  const vcekKeys = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-384' }, true, ['sign', 'verify']);
  const arkName = 'CN=ARK-Test, OU=Apostille Test, O=Apostille Test, C=US', askName = 'CN=SEV-Test, OU=Apostille Test, O=Apostille Test, C=US';
  const ark = await x509.X509CertificateGenerator.createSelfSigned({ serialNumber: '01', name: arkName, notBefore: NB, notAfter: NA, keys: arkKeys, signingAlgorithm: pss,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true), new x509.KeyUsagesExtension(KU.keyCertSign | KU.cRLSign, true)] });
  const ask = await x509.X509CertificateGenerator.create({ serialNumber: '02', subject: askName, issuer: arkName, notBefore: NB, notAfter: NA, publicKey: askKeys.publicKey, signingKey: arkKeys.privateKey, signingAlgorithm: pss,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true), new x509.KeyUsagesExtension(KU.keyCertSign | KU.cRLSign, true)] });
  const chipId = randomBytes(64);
  const reported = { bootloader: 4, tee: 0, snp: 22, microcode: 213 };
  const A = '1.3.6.1.4.1.3704.1';
  const vcek = await x509.X509CertificateGenerator.create({ serialNumber: '03', subject: 'CN=SEV-VCEK, OU=Apostille Test, O=Apostille Test, C=US', issuer: askName, notBefore: NB, notAfter: NA, publicKey: vcekKeys.publicKey, signingKey: askKeys.privateKey, signingAlgorithm: pss,
    extensions: [new x509.Extension(`${A}.1`, false, int(1)), new x509.Extension(`${A}.2`, false, ia5('Milan-B0')), new x509.Extension(`${A}.3.1`, false, int(reported.bootloader)),
      new x509.Extension(`${A}.3.2`, false, int(reported.tee)), new x509.Extension(`${A}.3.3`, false, int(reported.snp)), new x509.Extension(`${A}.3.4`, false, int(0)),
      new x509.Extension(`${A}.3.5`, false, int(0)), new x509.Extension(`${A}.3.6`, false, int(0)), new x509.Extension(`${A}.3.7`, false, int(0)),
      new x509.Extension(`${A}.3.8`, false, int(reported.microcode)), new x509.Extension(`${A}.4`, false, chipId)] });
  const tcbBytes = Uint8Array.from([reported.bootloader, reported.tee, 0, 0, 0, 0, reported.snp, reported.microcode]);
  const r = new Uint8Array(0x4a0);
  const dv = new DataView(r.buffer);
  dv.setUint32(0, 3, true); dv.setUint32(4, 1, true); dv.setBigUint64(8, 0x30000n, true); // policy: SMT allowed, reserved bit 17, no debug
  dv.setUint32(0x30, 0, true); dv.setUint32(0x34, 1, true); r.set(tcbBytes, 0x38); dv.setBigUint64(0x40, 1n, true);
  r.set(reportData(PROGRAM_ID, NOTARY), 0x50);
  const launch = sha384('apostille-fixture-snp-launch'), hostData = sha256('apostille-fixture-host-data');
  r.set(launch, 0x90); r.set(hostData, 0xc0); r.set(tcbBytes, 0x180); r.set(chipId, 0x1a0); r.set(tcbBytes, 0x1e0); r.set(tcbBytes, 0x1f0);
  const pkcs8 = Buffer.from(await subtle.exportKey('pkcs8', vcekKeys.privateKey));
  const sig = csign('sha384', r.subarray(0, 0x2a0), { key: createPrivateKey({ key: pkcs8, format: 'der', type: 'pkcs8' }), dsaEncoding: 'ieee-p1363' });
  r.set(Uint8Array.from(sig.subarray(0, 48)).reverse(), 0x2a0);
  r.set(Uint8Array.from(sig.subarray(48, 96)).reverse(), 0x2a0 + 72);
  const dir = path.join(outDir, 'snp');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'report.bin'), r);
  fs.writeFileSync(path.join(dir, 'vcek.der'), der(vcek)); fs.writeFileSync(path.join(dir, 'ask.der'), der(ask)); fs.writeFileSync(path.join(dir, 'ark.der'), der(ark));
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({ note: 'TEST PKI, not AMD: pin ark.der', program_id: b58(PROGRAM_ID), notary: b58(NOTARY),
    ark_sha256: createHash('sha256').update(der(ark)).digest('hex'), measurement: Buffer.from(measurementDigest('snp', concat(launch, hostData))).toString('hex'), reported_tcb: reported }, null, 1));
}

await tdx();
await snp();
console.log(`fixtures written to ${outDir}`);
