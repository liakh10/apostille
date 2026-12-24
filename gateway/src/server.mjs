// The gateway: the base URL that seals every model call (SPEC §6). One HTTP server:
//   POST /anthropic/v1/messages (and /v1/messages at the root for ANTHROPIC_BASE_URL), /anthropic/v1/chat/completions,
//   POST /openai/v1/chat/completions, /openai/v1/responses, /google/v1beta/models/<m>:generateContent|streamGenerateContent,
//   /google/v1beta/openai/chat/completions, /xai/v1/{chat/completions,responses,messages}, /openrouter/v1/{chat/completions,responses};
//   any of them behind /t/<tab-token>/ for clients without custom headers;
//   GET /r/:id (receipt view), GET /notary, GET /healthz, GET /meter/:tab.
// The response body is the provider's bytes, unchanged. Headers added: Apostille-Id, -Notary, -Grade, -Salt, -Request-Commit, and once
// the leaf is final -Seq, -Index, -Leaf, -Promise, -Response-Commit (as headers for buffered answers, as HTTP trailers for streams;
// always at GET /r/:id). Provider keys are forwarded to the provider once and never stored, logged, hashed or echoed.
import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { resolve as resolveRoute, PROVIDERS, AUTH_HEADERS } from './providers.mjs';
import { parseStrict } from './json.mjs';
import * as canon from './canon.mjs';
import { SseParser } from './sse.mjs';
import { FLAG, gradeBits, ZERO32 } from './receipt.mjs';
import { b58encode, fromHex } from './b58.mjs';
import { openUpstream } from './upstream.mjs';
import { ClockStale } from './clock.mjs';
import { MeterError } from './meter.mjs';
import { NOTARY_STATUS } from './chain.mjs';

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'te', 'trailer', 'upgrade', 'host', 'content-length', 'accept-encoding', 'expect']);
const RESP_DROP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'trailer', 'upgrade', 'proxy-connection']);
const EXPOSE = 'Apostille-Id, Apostille-Notary, Apostille-Grade, Apostille-Salt, Apostille-Request-Commit, Apostille-Response-Commit, Apostille-Seq, Apostille-Index, Apostille-Leaf, Apostille-Promise, Apostille-Issue-Slot, Apostille-Receipt, Apostille-Sealed, Apostille-Error';
const TRAILERS = 'Apostille-Seq, Apostille-Index, Apostille-Leaf, Apostille-Promise, Apostille-Issue-Slot, Apostille-Response-Commit, Apostille-Status';

export function createGateway(cfg) {
  const { notary, log, clock, meter, payments = null } = cfg;
  const lab = !!cfg.lab;
  if (cfg.overrides && (!lab || notary.grade !== 'B')) throw Error('gateway: upstream overrides are a Grade B lab feature only');
  const maxBody = cfg.maxBodyBytes ?? 32 * 1024 * 1024;
  const bodyTimeoutMs = cfg.bodyTimeoutMs ?? 30_000;
  const maxPerIp = cfg.maxPerIp ?? 256;
  const perIp = new Map();
  const lagSoft = BigInt(cfg.lagSoftSlots ?? 300), lagHard = BigInt(cfg.lagHardSlots ?? 450);
  let chainState = null;
  const access = cfg.accessLog ?? (line => process.stdout.write(JSON.stringify(line) + '\n'));
  const budget = cfg.budget || null;
  const stats = { sealed: 0, refused: 0, passthrough: 0, inflight: 0 };

  const onRequest = (req, res) => {
    handle(req, res).catch(e => {
      if (!res.headersSent) sendError(res, null, 500, 'internal', 'gateway error');
      else res.destroy();
      access({ t: Date.now(), event: 'error', message: String(e?.message || e).slice(0, 200) });
    });
  };
  // TLS inside the CVM when a certificate is provided (in-CVM ACME, e.g. dstack-ingress); otherwise plain HTTP behind dstack-gateway,
  // which terminates TLS in its own attested CVM.
  const server = cfg.tls ? https.createServer({ key: cfg.tls.key, cert: cfg.tls.cert, minVersion: 'TLSv1.2' }, onRequest) : http.createServer(onRequest);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 70_000;
  // receiving the request (headers + body) is bounded (audit A2-10); the answer may stream for as long as the upstream runs
  server.requestTimeout = cfg.requestTimeoutMs ?? 60_000;

  async function handle(req, res) {
    cors(req, res);
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-max-age': '600' }); return res.end(); }
    const url = new URL(req.url, 'http://gateway.local');
    let pathname = url.pathname;
    let pathToken = null;
    const tm = /^\/t\/([A-Za-z0-9_-]{100,400})(\/.*)$/.exec(pathname);
    if (tm) { pathToken = tm[1]; pathname = tm[2]; }

    if (req.method === 'GET') {
      if (pathname === '/healthz') return json(res, 200, health());
      if (pathname === '/notary') return json(res, 200, notaryView());
      let m = /^\/r\/([1-9A-HJ-NP-Za-km-z]{10,40})$/.exec(pathname);
      if (m) {
        const v = await log.view(m[1]);
        if (v) return json(res, 200, v);
        if (inflight.has(m[1])) return json(res, 202, { id: m[1], status: 'in_flight' });
        return json(res, 404, { error: 'unknown receipt id' });
      }
      m = /^\/meter\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(pathname);
      if (m && meter) return json(res, 200, { ...meter.view(m[1]), reserve: await meter.offerKnown(m[1], clock.last?.slot ?? 0n) });
      if (pathname === '/reserve' && meter) {
        // the tab's session holder asks for this notary's signed reservation (A2-04/A2-16); anyone may then submit `reserve`
        const token = pathToken || req.headers['apostille-tab'];
        if (!token) return sendError(res, null, 401, 'tab_required', 'apostille: GET /reserve needs the tab token');
        try { return json(res, 200, await meter.reserveFor(token, clock.last?.slot ?? 0n)); } catch (e) {
          if (e instanceof MeterError) return sendError(res, null, e.status, e.code, `apostille: ${e.message}`);
          throw e;
        }
      }
    }

    const route = resolveRoute(req.method, pathname);
    if (!route) return sendError(res, null, 404, 'not_found', `no sealed route for ${req.method} ${pathname}`);
    if (route.error === 'method') { res.setHeader('allow', route.allow); return sendError(res, route, 405, 'method', 'method not allowed'); }

    // audit A2-10: who pays is decided from the headers before a byte of the body is read; the body has a size cap (declared and
    // counted), a read timeout, and each client address a cap on concurrent requests
    const ip = req.socket.remoteAddress || '';
    if ((perIp.get(ip) || 0) >= maxPerIp) return sendError(res, route, 429, 'too_many', 'apostille: too many concurrent requests from this address');
    perIp.set(ip, (perIp.get(ip) || 0) + 1);
    res.on('close', () => { const n = (perIp.get(ip) || 1) - 1; if (n > 0) perIp.set(ip, n); else perIp.delete(ip); });
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > maxBody) { res.setHeader('connection', 'close'); return sendError(res, route, 413, 'too_large', `request body over ${maxBody} bytes`); }
    const isSealed = route.sealed && !truthy(req.headers['apostille-passthrough']);
    const token = pathToken || req.headers['apostille-tab'];
    let tick = null, ticket = null, x402Ticket = null;
    const refuse = (status, code, msg) => { stats.refused++; res.setHeader('connection', 'close'); return sendError(res, route, status, code, msg); };
    let lag = null;
    if (isSealed) {
      try { tick = clock.now(); } catch (e) {
        if (e instanceof ClockStale) return refuse(503, 'clock_stale', 'apostille: no fresh slot reading; the call was not sent (set Apostille-Passthrough: 1 to send it unsealed)');
        throw e;
      }
      if (cfg.notaryState) {
        // audit A2-24: the notary's own status on chain, re-read every few seconds. Not active (proposed, retired, faulted) or
        // unknown: nothing is sealed, nothing is charged, no payment is taken (fail closed, trust point 6).
        let st;
        try { st = await cfg.notaryState(); } catch { return refuse(503, 'notary_status', 'apostille: the notary status on chain cannot be read; the call was not sent'); }
        chainState = st;
        if (!st || st.status !== 1) return refuse(503, 'notary_inactive', `apostille: this notary is ${st ? NOTARY_STATUS[st.status] || 'not active' : 'not registered'} on chain; the call was not sent`);
        // audit A2-23 / fuzz FZ-18: backpressure on posting lag. Past `lagSoft` slots calls that settle nothing on chain (x402,
        // holder-exempt, open) are refused; past `lagHard` every call is (its promise could not be kept).
        lag = log.postingLag(st.nextSeq, tick.slot);
        if (lag.slots > lagHard) { res.setHeader('retry-after', '30'); return refuse(503, 'posting_lag', `apostille: batches are ${lag.slots} slots behind on chain; no call is sealed until they land`); }
      }
    }
    const soft = lag !== null && lag.slots > lagSoft;
    const lagRefuse = () => { res.setHeader('retry-after', '15'); return refuse(503, 'posting_lag', `apostille: batches are ${lag.slots} slots behind on chain; calls that settle nothing on chain wait`); };
    if (soft && isSealed && !token) return lagRefuse(); // x402 or open: refused before any payment is looked at
    if (!cfg.open || (isSealed && (token || req.headers['x-payment']))) {
      let slot = tick?.slot;
      if (slot === undefined) { try { slot = clock.now().slot; } catch { slot = clock.last?.slot ?? 0n; } }
      try {
        if (token && meter) {
          ticket = await meter.authorize(token, slot);
          if (soft && isSealed && ticket.exempt) { meter.release(ticket); return lagRefuse(); }
        }
        else if (payments && req.headers['x-payment']) x402Ticket = await payments.authorize(req.headers['x-payment'], { slot, resource: url.pathname, dryRun: !isSealed });
        else if (!cfg.open) {
          stats.refused++;
          res.setHeader('connection', 'close');
          if (payments) return sendChallenge(res, route, payments.challenge(url.pathname));
          return sendError(res, route, isSealed ? 401 : 402, 'tab_required', isSealed ? 'apostille: send Apostille-Tab: <token> or use /t/<token>/...' : 'apostille: unsealed calls need a tab too (Apostille-Tab or /t/<token>/...)');
        }
      } catch (e) {
        if (e instanceof MeterError || e?.status) return refuse(e.status || 402, e.code || 'payment', `apostille: ${e.message}`);
        throw e;
      }
    }
    const releaseAll = () => { meter?.release(ticket); payments?.release(x402Ticket); };
    const body = await readBody(req, maxBody, bodyTimeoutMs);
    if (body === null || body === 'timeout') { releaseAll(); return refuse(body === null ? 413 : 408, body === null ? 'too_large' : 'body_timeout', body === null ? `request body over ${maxBody} bytes` : 'apostille: request body not received in time'); }
    const query = url.search;
    const fwdHeaders = forwardHeaders(req.headers);
    if (!isSealed) {
      // audit AP-28: unsealed traffic is never an open relay (checked above); nothing is charged: no receipt, no fee
      releaseAll();
      stats.passthrough++;
      return passthrough(req, res, route, pathname, query, fwdHeaders, body);
    }
    return sealed(req, res, route, url, fwdHeaders, body, { tick, ticket, x402Ticket, releaseAll });
  }

  const inflight = new Set();

  async function sealed(req, res, route, url, fwdHeaders, body, { tick, ticket, x402Ticket, releaseAll }) {
    const tStart = Date.now();
    // 1. the request must be strict JSON (CONTRACT §4) so that its commit is unambiguous
    let parsed;
    try { parsed = parseStrict(body); } catch (e) { releaseAll(); stats.refused++; return sendError(res, route, 400, 'strict_json', `apostille: ${e.message}`); }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) { releaseAll(); return sendError(res, route, 400, 'strict_json', 'apostille: request body must be a JSON object'); }
    const model = canon.modelRequested(route, parsed);
    const stream = canon.wantsStream(route, parsed);
    if (log.halted) { releaseAll(); stats.refused++; return sendError(res, route, 503, 'log_halted', 'apostille: the notary log is halted; the call was not sent'); }
    // (2. the slot reading and 3. who pays were settled from the headers before the body was read, see handle())

    // 4. lab budget guard (real calls during the build): cheapest exact models only, worst case checked before the call
    let budgetWorst = 0;
    if (budget) {
      budgetWorst = budget.worst(model, body.length, parsed);
      const why = budget.check(model, body.length, parsed);
      if (why) { meter?.release(ticket); payments?.release(x402Ticket); stats.refused++; return sendError(res, route, 403, 'budget', `apostille lab budget: ${why}`); }
    }

    // 5. salt and the request commit, before a byte goes upstream
    let salt;
    if (req.headers['apostille-salt']) {
      try { salt = fromHex(String(req.headers['apostille-salt']).trim(), 32); } catch { meter?.release(ticket); payments?.release(x402Ticket); return sendError(res, route, 400, 'salt', 'apostille: Apostille-Salt must be 64 hex characters'); }
    } else salt = crypto.randomBytes(32);
    let reqEnv;
    try { reqEnv = canon.requestEnvelope({ provider: route.provider, endpoint: route.endpoint, model, headers: req.headers, query: url.search, body: parsed }); } catch (e) {
      releaseAll(); stats.refused++; return sendError(res, route, 400, 'query', `apostille: ${e.message}`);
    }
    const requestCommit = canon.requestCommit(salt, reqEnv);
    const publish = truthy(req.headers['apostille-publish']);
    const id = b58encode(crypto.randomBytes(16));
    inflight.add(id);
    stats.inflight++;

    const base = {
      'apostille-id': id, 'apostille-notary': notary.pubB58, 'apostille-grade': notary.grade, 'apostille-salt': salt.toString('hex'),
      'apostille-request-commit': requestCommit.toString('hex'), 'apostille-receipt': `/r/${id}`,
    };

    const ac = new AbortController();
    let up;
    try {
      up = await openUpstream({ provider: route.provider, path: route.upstreamPath, query: url.search, method: 'POST', headers: fwdHeaders, body, overrides: cfg.overrides, signal: ac.signal });
    } catch (e) {
      inflight.delete(id); stats.inflight--;
      meter?.release(ticket); payments?.release(x402Ticket);
      access({ t: tStart, id, provider: route.provider, endpoint: route.endpoint, model, status: 502, error: 'upstream_unreachable' });
      return sendError(res, route, 502, 'upstream_unreachable', `apostille: upstream ${route.provider} unreachable`);
    }
    const { res: ures, spki } = up;
    const ttfbUp = Date.now() - tStart;
    const status = ures.statusCode;
    const uh = ures.headers;
    const isSse = /text\/event-stream/i.test(String(uh['content-type'] || ''));
    const streamMode = isSse || (stream && status >= 200 && status < 300);
    const enc = String(uh['content-encoding'] || '').toLowerCase();

    // the client going away aborts the upstream; the receipt still seals what was seen (incomplete)
    let clientGone = false;
    res.on('close', () => { if (!res.writableFinished) { clientGone = true; ac.abort(); } });

    const finalize = async (envelope, tEnd) => {
      const ex = canon.extract(route.endpoint, route.provider, envelope.body);
      const rid = canon.requestIdHash(route.provider, uh, ex.bodyId);
      let flags = FLAG.salted | gradeBits(notary.grade);
      if (streamMode) flags |= FLAG.streamed;
      if (publish) flags |= FLAG.published;
      if (status < 200 || status >= 300 || envelope.error !== undefined || envelope.incomplete) flags |= FLAG.upstreamError;
      if (ticket?.exempt) flags |= FLAG.exempt;
      if (x402Ticket) flags |= FLAG.x402;
      const responseCommit = canon.responseCommit(salt, envelope);
      const fields = {
        provider_id: route.providerId, endpoint_id: route.endpointId, model_requested: model, model_reported: ex.modelReported,
        request_commit: requestCommit, response_commit: responseCommit, usage_in: ex.usageIn, usage_out: ex.usageOut,
        provider_request_id_hash: rid.hash, tls_spki_hash: spki, after_blockhash: tick.blockhash, after_slot: tick.slot,
        t_start_ms: tStart, t_end_ms: tEnd, tab: ticket ? ticket.tab : ZERO32, flags,
      };
      const published = publish ? { salt: salt.toString('hex'), request: reqEnv, response: envelope } : undefined;
      const sealedLeaf = log.append(fields, { id, published, issueSlot: clock.last?.slot ?? tick.slot });
      await sealedLeaf.durable; // nothing is charged or handed out before the leaf is on disk
      await log.pqSig(sealedLeaf.seq, sealedLeaf.index); // nor before the second, post-quantum signature exists (GET /r/:id carries it)
      if (ticket) meter.charge(ticket, sealedLeaf.leaf, ex);
      if (x402Ticket) payments.charge(x402Ticket, sealedLeaf.leaf).catch(e => access({ t: Date.now(), event: 'x402_settle_error', id, message: String(e.message).slice(0, 200) }));
      budget?.record(model, ex, rid.id, budgetWorst);
      stats.sealed++;
      return { ...sealedLeaf, responseCommit, usage: ex };
    };
    const after = (s) => ({
      'apostille-seq': String(s.seq), 'apostille-index': String(s.index), 'apostille-leaf': s.leaf.toString('hex'),
      'apostille-promise': s.promise.toString('hex'), 'apostille-issue-slot': String(s.issueSlot), 'apostille-response-commit': s.responseCommit.toString('hex'),
    });
    const done = (s, extra = {}) => {
      inflight.delete(id); stats.inflight--;
      access({ t: tStart, id, provider: route.provider, endpoint: route.endpoint, model, status, stream: streamMode, ttfb_up_ms: ttfbUp, ms: Date.now() - tStart, seq: s ? String(s.seq) : null, index: s ? s.index : null, ...extra });
    };

    if (!streamMode) {
      // buffered: read it all, seal, then answer with every Apostille header (fail closed: no seal, no body)
      let raw;
      try { raw = await readAll(ures); } catch { raw = null; }
      if (raw === null) { meter?.release(ticket); payments?.release(x402Ticket); done(null, { error: 'upstream_read' }); return sendError(res, route, 502, 'upstream_read', 'apostille: upstream answer was cut'); }
      let decoded = raw;
      try { decoded = decode(enc, raw); } catch { decoded = raw; }
      const env = canon.responseEnvelopeBuffered(status, decoded);
      let s;
      try { s = await finalize(env, Date.now()); } catch (e) {
        meter?.release(ticket); payments?.release(x402Ticket); done(null, { error: 'seal_failed' });
        return sendError(res, route, 503, 'seal_failed', 'apostille: the answer could not be sealed and was withheld');
      }
      const h = responseHeaders(uh);
      Object.assign(h, base, after(s));
      h['content-length'] = String(raw.length);
      h['apostille-sealed'] = 'yes'; // buffered: these headers leave only after the leaf is signed and on disk
      res.writeHead(status, h);
      res.end(raw);
      return done(s);
    }

    // streamed: headers first (Apostille-Id is known), chunks pass through as they arrive, the seal goes into trailers
    const h = responseHeaders(uh);
    delete h['content-length'];
    // audit AP-29: a stream is not called sealed up front; `Apostille-Sealed: pending` now, `Apostille-Status: sealed` in the trailer
    // after the leaf is signed and on disk (or `/r/:id`)
    Object.assign(h, base, { 'apostille-sealed': 'pending', trailer: TRAILERS });
    res.writeHead(status, h);
    const asm = canon.assembler(route.endpoint);
    const sse = new SseParser(ev => asm.event(ev));
    const nonSse = [];
    const sink = isSse ? (c => sse.push(c)) : (c => nonSse.push(c));
    let inflate = null;
    if (enc === 'gzip' || enc === 'deflate' || enc === 'br') {
      inflate = enc === 'gzip' ? zlib.createGunzip() : enc === 'br' ? zlib.createBrotliDecompress() : zlib.createInflate();
      inflate.on('data', sink);
      inflate.on('error', () => {});
    }
    let firstByte = null;
    await new Promise(resolveStream => {
      ures.on('data', chunk => {
        if (firstByte === null) firstByte = Date.now() - tStart;
        if (inflate) inflate.write(chunk); else sink(chunk);
        if (!clientGone && !res.write(chunk)) { ures.pause(); res.once('drain', () => ures.resume()); }
      });
      const end = () => resolveStream();
      ures.on('end', end);
      ures.on('error', end);
      ures.on('aborted', end);
      ures.on('close', end);
    });
    if (inflate) await new Promise(r => { inflate.once('end', r); inflate.once('error', r); inflate.end(); });
    const cut = !ures.complete;
    let env;
    if (isSse) {
      sse.end();
      const a = asm.finish();
      if (cut) a.incomplete = true;
      env = canon.responseEnvelopeStream(status, a);
    } else {
      const all = Buffer.concat(nonSse);
      let v = null;
      try { v = parseStrict(all); } catch { v = undefined; }
      if (route.endpoint === 'google.generateContent' && Array.isArray(v)) {
        for (const c of v) asm.chunk?.(c);
        const a = asm.finish();
        if (cut) a.incomplete = true;
        env = canon.responseEnvelopeStream(status, a);
      } else {
        env = canon.responseEnvelopeBuffered(status, all);
        if (cut) env.incomplete = true;
      }
    }
    let s = null;
    try { s = await finalize(env, Date.now()); } catch (e) { s = null; access({ t: Date.now(), event: 'seal_failed', id, message: String(e.message).slice(0, 200) }); }
    if (!clientGone && cut) res.destroy(); // the upstream cut the stream: the caller sees the same cut (the seal is at /r/:id)
    else if (!clientGone) {
      const tr = s ? { ...after(s), 'apostille-status': 'sealed' } : { 'apostille-status': 'seal_failed' };
      res.addTrailers(Object.fromEntries(Object.entries(tr).map(([k, v]) => [k.replace(/(^|-)([a-z])/g, (m, a, b) => a + b.toUpperCase()), v])));
      res.end();
    }
    if (!s) { meter?.release(ticket); payments?.release(x402Ticket); }
    done(s, { ttfb_ms: firstByte, client_gone: clientGone || undefined });
  }

  async function passthrough(req, res, route, pathname, query, fwdHeaders, body) {
    let up;
    try {
      up = await openUpstream({ provider: route.provider, path: route.upstreamPath, query, method: req.method, headers: fwdHeaders, body: body.length ? body : undefined, overrides: cfg.overrides });
    } catch { return sendError(res, route, 502, 'upstream_unreachable', `apostille: upstream ${route.provider} unreachable`); }
    const h = responseHeaders(up.res.headers);
    h['apostille-sealed'] = 'no';
    res.writeHead(up.res.statusCode, h);
    up.res.pipe(res);
  }

  function health() {
    const lag = chainState && clock.last ? log.postingLag(chainState.nextSeq, clock.last.slot) : { slots: 0n, waiting: 0n };
    return { ok: true, notary: notary.pubB58, grade: notary.grade, clock: clock.status(),
      chain: chainState ? { status: NOTARY_STATUS[chainState.status], index: chainState.index, next_seq: String(chainState.nextSeq), posting_lag_slots: String(lag.slots), waiting_batches: String(lag.waiting) } : null,
      alerts: log.alerts.slice(-5), halted: log.halted, open_batch: log.open ? { seq: String(log.open.seq), size: log.open.leaves.length } : null, next_seq: String(log.nextSeq), stats };
  }
  function notaryView() {
    const a = notary.attestation;
    return {
      notary: notary.pubB58, pq: notary.pq ? { alg: notary.pq.alg, key: notary.pq.pub.toString('hex') } : null, grade: notary.grade, program_id: b58encode(notary.programId), domain: b58encode(notary.domain), report_data: notary.reportData.toString('hex'),
      attestation: a ? { platform: a.platform, quote: a.quote.toString('hex'), quote_hash: a.quoteHash.toString('hex'), mr_td: a.mrTd.toString('hex'), rtmr: a.rtmr.map(x => x.toString('hex')), compose_hash: a.composeHash } : null,
      label: notary.grade === 'B' ? 'Grade B: signed by the operator server key; proves only that this server saw the exchange' : 'Grade A: key generated inside a TDX confidential VM',
    };
  }

  function sendChallenge(res, route, challenge) {
    res.writeHead(402, { 'content-type': 'application/json', 'apostille-error': 'payment_required' });
    res.end(JSON.stringify(challenge));
  }

  return {
    server, stats, notary, log, clock, meter,
    listen(port = cfg.port ?? 5891, host = cfg.host ?? '127.0.0.1') { return new Promise(r => server.listen(port, host, () => r(server.address()))); },
    close() { return new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }); },
  };
}

function truthy(v) { return v !== undefined && /^(1|true|yes)$/i.test(String(v)); }

function cors(req, res) {
  const o = req.headers.origin;
  if (!o) return;
  res.setHeader('access-control-allow-origin', o);
  res.setHeader('vary', 'origin');
  res.setHeader('access-control-allow-headers', req.headers['access-control-request-headers'] || '*');
  res.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  res.setHeader('access-control-expose-headers', EXPOSE);
}

/** Client headers to forward: everything but hop-by-hop, our own Apostille-* and x-payment; ask for an uncompressed answer. */
function forwardHeaders(h) {
  const out = {};
  for (const [k, v] of Object.entries(h)) {
    if (HOP.has(k) || k.startsWith('apostille-') || k === 'x-payment' || k === 'origin' || k === 'referer') continue;
    out[k] = v;
  }
  out['accept-encoding'] = 'identity';
  return out;
}
function responseHeaders(uh) {
  const out = {};
  for (const [k, v] of Object.entries(uh)) if (!RESP_DROP.has(k)) out[k] = v;
  return out;
}

function readBody(req, max, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let n = 0;
    const timer = setTimeout(() => resolve('timeout'), timeoutMs); // the caller answers 408 with connection: close
    req.on('data', c => { n += c.length; if (n > max) { clearTimeout(timer); resolve(null); } else if (n <= max) chunks.push(c); });
    req.on('end', () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
    req.on('error', e => { clearTimeout(timer); reject(e); });
  });
}
function readAll(s) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    s.on('data', c => chunks.push(c));
    s.on('end', () => (s.complete === false ? reject(Error('cut')) : resolve(Buffer.concat(chunks))));
    s.on('error', reject);
    s.on('aborted', () => reject(Error('aborted')));
  });
}
function decode(enc, raw) {
  if (enc === 'gzip') return zlib.gunzipSync(raw);
  if (enc === 'br') return zlib.brotliDecompressSync(raw);
  if (enc === 'deflate') return zlib.inflateSync(raw);
  return raw;
}

function json(res, status, v) {
  const b = Buffer.from(JSON.stringify(v));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': b.length, 'cache-control': 'no-store' });
  res.end(b);
}

/** Errors in the caller's API shape so SDKs surface them cleanly. Never echoes a request header. */
function sendError(res, route, status, code, message) {
  let body;
  const ep = route?.endpoint || (route?.provider === 'anthropic' ? 'anthropic.messages' : null);
  if (ep === 'anthropic.messages') body = { type: 'error', error: { type: code === 'strict_json' || code === 'salt' ? 'invalid_request_error' : 'api_error', message } };
  else if (ep === 'google.generateContent') body = { error: { code: status, message, status: 'FAILED_PRECONDITION' } };
  else body = { error: { message, type: 'apostille_error', code } };
  const b = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': b.length, 'apostille-error': code, 'apostille-sealed': 'no' });
  res.end(b);
}
