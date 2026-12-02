// Upstream TLS to the provider allow-list only. Certificates are checked against Node's bundled Mozilla roots (part of the measured
// binary; NODE_EXTRA_CA_CERTS and the system store are not consulted), and the leaf certificate's SPKI hash goes into the receipt.
// Lab mode (Grade B only) may point a provider at a local mock over plain HTTP; then tls_spki_hash is zero.
import https from 'node:https';
import http from 'node:http';
import tls from 'node:tls';
import crypto from 'node:crypto';
import { PROVIDERS } from './providers.mjs';

const agentHttps = new https.Agent({ keepAlive: true, maxSockets: 256, ca: tls.rootCertificates, minVersion: 'TLSv1.2' });
const agentHttp = new http.Agent({ keepAlive: true, maxSockets: 256 });
const spkiCache = new Map();

export function spkiHashOf(socket) {
  if (!socket || typeof socket.getPeerCertificate !== 'function') return Buffer.alloc(32);
  const cert = socket.getPeerCertificate(false);
  if (!cert?.raw) return Buffer.alloc(32);
  const fp = cert.fingerprint256;
  if (spkiCache.has(fp)) return spkiCache.get(fp);
  const spki = new crypto.X509Certificate(cert.raw).publicKey.export({ type: 'spki', format: 'der' });
  const h = crypto.createHash('sha256').update(spki).digest();
  if (spkiCache.size > 64) spkiCache.clear();
  spkiCache.set(fp, h);
  return h;
}

/**
 * Open the upstream request. `overrides` maps a provider to a base URL (lab only). Resolves with the response (status, headers,
 * readable body) and the SPKI hash; the caller streams the body.
 */
export function openUpstream({ provider, path, query, method, headers, body, overrides, timeoutMs = 600_000, signal }) {
  const P = PROVIDERS[provider];
  let mod = https, agent = agentHttps, host = P.host, port = 443, prefix = '';
  const ov = overrides?.[provider];
  if (ov) {
    const u = new URL(ov);
    mod = u.protocol === 'https:' ? https : http;
    agent = u.protocol === 'https:' ? agentHttps : agentHttp;
    host = u.hostname; port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80); prefix = u.pathname.replace(/\/$/, '');
  }
  return new Promise((resolve, reject) => {
    // Headers are set on the request object, never passed in `options`: a keep-alive Agent keeps the options of the request that
    // opened a socket for the socket's whole life (its listeners close over them), which would pin the first caller's provider key
    // in memory. The live test's heap snapshot found exactly that; now the key lives only as long as this one request.
    const req = mod.request({ host, port, method, path: prefix + path + (query || ''), headers: { host: ov ? `${host}:${port}` : host }, agent, servername: ov ? undefined : host, signal });
    for (const [k, v] of Object.entries(headers)) if (k !== 'host') req.setHeader(k, v);
    if (body) req.setHeader('content-length', String(body.length));
    req.setTimeout(timeoutMs, () => req.destroy(Error('upstream timeout')));
    req.on('response', res => resolve({ res, spki: spkiHashOf(res.socket), req }));
    req.on('error', reject);
    req.end(body);
  });
}
