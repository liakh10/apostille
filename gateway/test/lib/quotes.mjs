// SYNTHETIC TDX quote fixtures: the v4 header and TD report body laid out byte for byte as Intel's DCAP quote format, with our
// report_data and an RTMR3 that replays from a dstack-style event log. The signature section is filler (no Intel chain), so these test
// the gateway's parsing and binding, not DCAP verification (that is the verifier part, against recorded real quotes).
import crypto from 'node:crypto';
import { replayRtmr } from '../../src/attest.mjs';

const sha384 = b => crypto.createHash('sha384').update(b).digest();

export function dstackEvent(name, payloadHex, type = 0x08000001) {
  const t = Buffer.alloc(4); t.writeUInt32LE(type);
  const digest = sha384(Buffer.concat([t, Buffer.from(':'), Buffer.from(name), Buffer.from(':'), Buffer.from(payloadHex, 'hex')])).toString('hex');
  return { imr: 3, event_type: type, digest, event: name, event_payload: payloadHex };
}

export function makeQuote(reportData, { composeHash = 'c0'.repeat(32), mrTd = Buffer.alloc(48, 0x11) } = {}) {
  const events = [
    dstackEvent('system-preparing', ''),
    dstackEvent('app-id', 'a1'.repeat(20)),
    dstackEvent('compose-hash', composeHash),
    dstackEvent('instance-id', 'b2'.repeat(20)),
    dstackEvent('boot-mr-done', ''),
    dstackEvent('system-ready', ''),
  ];
  const rtmr3 = replayRtmr(events.map(e => Buffer.from(e.digest, 'hex')));
  const header = Buffer.alloc(48);
  header.writeUInt16LE(4, 0); header.writeUInt16LE(2, 2); header.writeUInt32LE(0x81, 4);
  Buffer.from('939a7233f79c4ca9940a0db3957f0607', 'hex').copy(header, 12); // Intel QE vendor id
  const body = Buffer.alloc(584);
  mrTd.copy(body, 136);
  for (let i = 0; i < 3; i++) Buffer.alloc(48, 0x20 + i).copy(body, 328 + 48 * i);
  rtmr3.copy(body, 472);
  Buffer.from(reportData).copy(body, 520);
  const sigData = Buffer.alloc(64, 0xee);
  const len = Buffer.alloc(4); len.writeUInt32LE(sigData.length);
  return { quote: Buffer.concat([header, body, len, sigData]), events, synthetic: true };
}
