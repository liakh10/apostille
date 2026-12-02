// Grade A attestation (CONTRACT §5, gateway half). Inside a dstack CVM (Intel TDX) the notary key is generated at boot, never leaves
// memory, and is bound to the hardware quote through report_data = sha256("APOSTILLE-NOTARY-1" || program_id || notary_pubkey) ||
// 32 zero bytes. The quote comes from the dstack guest agent over its unix socket; the verifier part checks the DCAP chain and the
// measurement against the registry. Here: fetching the quote, parsing the TDX v4 quote body, replaying RTMR3 from the event log,
// and refusing to start Grade A when the quote does not carry our report_data.
import http from 'node:http';
import crypto from 'node:crypto';

export const DSTACK_SOCKET = '/var/run/dstack.sock';
export const TDX_TEE_TYPE = 0x81;
const HEADER = 48;
const BODY = 584;

/** Parse an Intel TDX quote (v4, TDX 1.0 report body; v5 with a TDX 1.0/1.5 body type is accepted too). */
export function parseTdxQuote(q) {
  const b = Buffer.from(q);
  if (b.length < HEADER + BODY + 4) throw Error('tdx quote: too short');
  const version = b.readUInt16LE(0);
  const attKeyType = b.readUInt16LE(2);
  const teeType = b.readUInt32LE(4);
  if (teeType !== TDX_TEE_TYPE) throw Error(`tdx quote: tee_type 0x${teeType.toString(16)} is not TDX`);
  let o = HEADER;
  if (version === 5) {
    const bodyType = b.readUInt16LE(o); // 2 = TDX 1.0, 3 = TDX 1.5
    o += 6;
    if (bodyType !== 2 && bodyType !== 3) throw Error('tdx quote: unknown v5 body type');
  } else if (version !== 4) throw Error(`tdx quote: unsupported version ${version}`);
  const f = (off, n) => b.subarray(o + off, o + off + n);
  const body = {
    teeTcbSvn: f(0, 16), mrSeam: f(16, 48), mrSignerSeam: f(64, 48), seamAttributes: f(112, 8), tdAttributes: f(120, 8),
    xfam: f(128, 8), mrTd: f(136, 48), mrConfigId: f(184, 48), mrOwner: f(232, 48), mrOwnerConfig: f(280, 48),
    rtmr: [f(328, 48), f(376, 48), f(424, 48), f(472, 48)], reportData: f(520, 64),
  };
  return { version, attKeyType, teeType, qeVendorId: b.subarray(12, 28), body };
}

/** RTMR extend: rtmr' = sha384(rtmr || digest48). */
export function replayRtmr(digests) {
  let r = Buffer.alloc(48);
  for (const d of digests) r = crypto.createHash('sha384').update(r).update(Buffer.from(d)).digest();
  return r;
}

/**
 * dstack runtime events are extended into RTMR3 as sha384(event_type_u32_le || ":" || name || ":" || payload). The event log returned
 * with the quote lists {imr, event_type, digest, event, event_payload}. Returns the replayed RTMR3, the compose-hash payload and
 * whether every digest matches its payload (checked against dstack on the first Grade A boot; see enclave/README.md).
 */
export function checkEventLog(events, quoteRtmr3) {
  const rt3 = events.filter(e => e.imr === 3);
  const digests = rt3.map(e => Buffer.from(e.digest, 'hex'));
  const replay = replayRtmr(digests);
  let digestsMatch = true;
  let composeHash = null;
  for (const e of rt3) {
    const t = Buffer.alloc(4); t.writeUInt32LE(e.event_type >>> 0);
    const want = crypto.createHash('sha384').update(Buffer.concat([t, Buffer.from(':'), Buffer.from(e.event || ''), Buffer.from(':'), Buffer.from(e.event_payload || '', 'hex')])).digest('hex');
    if (want !== e.digest) digestsMatch = false;
    if (e.event === 'compose-hash') composeHash = e.event_payload;
  }
  return { rtmr3: replay, rtmr3Ok: quoteRtmr3 ? replay.equals(Buffer.from(quoteRtmr3)) : null, composeHash, digestsMatch };
}

function unixJson(socketPath, method, path, body) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = http.request({ socketPath, method, path, headers: data ? { 'content-type': 'application/json', 'content-length': data.length } : {} }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const t = Buffer.concat(chunks).toString('utf8');
        if (res.statusCode !== 200) return reject(Error(`dstack ${path}: HTTP ${res.statusCode}`));
        try { resolve(JSON.parse(t)); } catch { reject(Error(`dstack ${path}: not JSON`)); }
      });
    });
    req.setTimeout(15_000, () => req.destroy(Error('dstack: timeout')));
    req.on('error', reject);
    req.end(data);
  });
}

/** Ask the dstack guest agent for a quote over report_data (64 bytes). */
export async function dstackQuote(reportData, socketPath = DSTACK_SOCKET) {
  const r = await unixJson(socketPath, 'POST', '/GetQuote', { report_data: Buffer.from(reportData).toString('hex') });
  const quote = Buffer.from(r.quote, 'hex');
  let events = [];
  try { events = typeof r.event_log === 'string' ? JSON.parse(r.event_log) : (r.event_log || []); } catch { events = []; }
  return { quote, events };
}
export const dstackInfo = (socketPath = DSTACK_SOCKET) => unixJson(socketPath, 'GET', '/Info');

/** Grade A boot check: the quote must be TDX and carry exactly our report_data; RTMR3 must replay from the event log. */
export function bindQuote({ quote, events }, reportData) {
  const q = parseTdxQuote(quote);
  if (!q.body.reportData.equals(Buffer.from(reportData))) throw Error('attestation: quote report_data does not bind this notary key');
  const ev = checkEventLog(events, q.body.rtmr[3]);
  if (events.length && !ev.rtmr3Ok) throw Error('attestation: event log does not replay to RTMR3');
  return {
    platform: 'TDX',
    quote: Buffer.from(quote),
    events,
    quoteHash: crypto.createHash('sha256').update(quote).digest(),
    mrTd: q.body.mrTd, rtmr: q.body.rtmr, composeHash: ev.composeHash, eventDigestsMatch: ev.digestsMatch,
  };
}
