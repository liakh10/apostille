// The provider and endpoint tables (CONTRACT §4) and the route map of the base URL. Upstream hosts are an allow-list: the gateway
// opens TLS to these hosts and nothing else (plus the RPC pool and the log store, which are not reachable from a route).

export const PROVIDERS = {
  anthropic: { id: 1, host: 'api.anthropic.com', prefix: '', semanticHeaders: ['anthropic-version', 'anthropic-beta'], requestIdHeaders: ['request-id'] },
  openai: { id: 2, host: 'api.openai.com', prefix: '', semanticHeaders: ['openai-beta'], requestIdHeaders: ['x-request-id'] },
  google: { id: 3, host: 'generativelanguage.googleapis.com', prefix: '', semanticHeaders: [], requestIdHeaders: ['x-goog-request-id'] },
  xai: { id: 4, host: 'api.x.ai', prefix: '', semanticHeaders: [], requestIdHeaders: ['x-request-id'] },
  openrouter: { id: 5, host: 'openrouter.ai', prefix: '/api', semanticHeaders: [], requestIdHeaders: ['x-generation-id'] },
};
export const PROVIDER_BY_ID = Object.fromEntries(Object.entries(PROVIDERS).map(([k, v]) => [v.id, k]));

/** Endpoint = the API shape, independent of the provider that serves it. */
export const ENDPOINTS = { 'anthropic.messages': 1, 'chat.completions': 2, responses: 3, 'google.generateContent': 4 };
export const ENDPOINT_BY_ID = Object.fromEntries(Object.entries(ENDPOINTS).map(([k, v]) => [v, k]));

/** Request body fields that only shape the transport (CONTRACT §4: removed before the request is committed). */
export const TRANSPORT_FIELDS = {
  'anthropic.messages': ['stream'],
  'chat.completions': ['stream', 'stream_options'],
  responses: ['stream', 'stream_options'],
  'google.generateContent': [],
};
/** Query parameters never committed: the credential only (audit A2-15: everything else the upstream sees is committed). */
export const QUERY_DROP = new Set(['key']);

/** Headers that carry credentials. Forwarded upstream once, never stored, logged, hashed or echoed. */
export const AUTH_HEADERS = new Set(['authorization', 'x-api-key', 'x-goog-api-key', 'api-key', 'cookie', 'proxy-authorization']);

// Sealed generation routes: [provider, regex on the path after the provider prefix, endpoint, upstream path template]
const SEALED = [
  ['anthropic', /^\/v1\/messages$/, 'anthropic.messages'],
  ['anthropic', /^\/v1\/chat\/completions$/, 'chat.completions'],
  ['openai', /^\/v1\/chat\/completions$/, 'chat.completions'],
  ['openai', /^\/v1\/responses$/, 'responses'],
  ['google', /^\/(v1beta|v1)\/models\/([A-Za-z0-9._-]+):(generateContent|streamGenerateContent)$/, 'google.generateContent'],
  ['google', /^\/v1beta\/openai\/chat\/completions$/, 'chat.completions'],
  ['xai', /^\/v1\/chat\/completions$/, 'chat.completions'],
  ['xai', /^\/v1\/responses$/, 'responses'],
  ['xai', /^\/v1\/messages$/, 'anthropic.messages'],
  ['openrouter', /^\/v1\/chat\/completions$/, 'chat.completions'],
  ['openrouter', /^\/v1\/responses$/, 'responses'],
];
// Unsealed helper routes some clients call on start (model lists, token counts). They pass through with `Apostille-Sealed: no`.
const PASS = [
  ['anthropic', /^\/v1\/models(\/[A-Za-z0-9._-]+)?$/, 'GET'],
  ['anthropic', /^\/v1\/messages\/count_tokens$/, 'POST'],
  ['openai', /^\/v1\/models(\/[A-Za-z0-9._:-]+)?$/, 'GET'],
  ['google', /^\/(v1beta|v1)\/models(\/[A-Za-z0-9._-]+)?$/, 'GET'],
  ['google', /^\/(v1beta|v1)\/models\/[A-Za-z0-9._-]+:countTokens$/, 'POST'],
  ['google', /^\/v1beta\/openai\/models(\/[A-Za-z0-9._-]+)?$/, 'GET'],
  ['xai', /^\/v1\/models(\/[A-Za-z0-9._-]+)?$/, 'GET'],
  ['openrouter', /^\/v1\/models(\/[A-Za-z0-9._/-]+)?$/, 'GET'],
];

/**
 * Resolve a request path (tab segment already removed) to a route.
 * Accepted prefixes: /anthropic, /openai, /google, /xai, /openrouter (also /openrouter/api), and the bare root for Anthropic
 * (`ANTHROPIC_BASE_URL=https://api.<domain>` makes the SDKs call /v1/messages).
 */
export function resolve(method, pathname) {
  let provider, rest;
  const m = /^\/(anthropic|openai|google|xai|openrouter)(\/.*)$/.exec(pathname);
  if (m) { provider = m[1]; rest = m[2]; }
  else if (/^\/v1\/(messages|models)/.test(pathname)) { provider = 'anthropic'; rest = pathname; }
  else return null;
  if (provider === 'openrouter' && rest.startsWith('/api/')) rest = rest.slice(4);
  const P = PROVIDERS[provider];
  for (const [p, re, endpoint] of SEALED) {
    if (p !== provider) continue;
    const mm = re.exec(rest);
    if (!mm) continue;
    if (method !== 'POST') return { provider, error: 'method', allow: 'POST' };
    const r = { provider, providerId: P.id, endpoint, endpointId: ENDPOINTS[endpoint], sealed: true, upstreamPath: P.prefix + rest };
    if (endpoint === 'google.generateContent') { r.pathModel = mm[2]; r.pathStream = mm[3] === 'streamGenerateContent'; }
    return r;
  }
  for (const [p, re, verb] of PASS) {
    if (p === provider && re.test(rest)) {
      if (method !== verb) return { provider, error: 'method', allow: verb };
      return { provider, providerId: P.id, sealed: false, upstreamPath: P.prefix + rest };
    }
  }
  return null;
}
