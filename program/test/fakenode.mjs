/* A made-up Solana node on this machine for the refusal tests: it serves the account lists the way a node may after
   Agave 5.0. Modes: v2 (paged, two pages), v1 (old names), first-gone (only the second node of the list has them), gone (-32601), token (403),
   busy (429), cut (busy on page two). No chain, no key. */
import http from 'node:http';
const GONE = [200, { error: { code: -32601, message: 'Method not found' } }], TOKEN = [403, { error: { code: -32602, message: 'Indexed requests require a personal token' } }], BUSY = [429, { error: { code: 429, message: 'busy' } }];
const ok = result => [200, { result }], ctx = value => ok({ context: { slot: 9 }, value });
export const REFUSALS = ['cut', 'busy', 'gone', 'token']; // the refusals last: after one, scan.js leaves the paged method alone for ten minutes
/* programAccounts(program, options) and tokenAccounts(owner, what, options) -> [{ pubkey, account }]; other(method, params) -> result or undefined */
export async function fakeNode({ programAccounts = () => [], tokenAccounts = () => [], other = () => undefined } = {}) {
  const node = { mode: 'v2', asked: [] };
  const answer = (method, params, second) => {
    const m = node.mode, v2 = /V2$/.test(method), scan = /^getProgramAccounts/.test(method), tok = /^getTokenAccountsByOwner/.test(method);
    if (scan || tok) {
      if (node.only && !v2) return GONE; // only: the paged names, nothing else
      if (m === 'gone' || (m === 'first-gone' && !second)) return GONE;
      if (m === 'token') return TOKEN;
      if (m === 'busy') return BUSY;
      const o = (scan ? params[1] : params[2]) || {}, rows = scan ? programAccounts(params[0], o) : tokenAccounts(params[0], params[1], o);
      if (!v2) return tok || o.withContext ? ctx(rows) : ok(rows);
      if (m === 'v1' || m === 'first-gone') return GONE;
      const half = Math.ceil(rows.length / 2);
      if (!o.paginationKey) return ctx({ accounts: rows.slice(0, half), paginationKey: 'two' });
      return m === 'cut' ? BUSY : ctx({ accounts: rows.slice(half), paginationKey: null });
    }
    const r = other(method, params);
    if (r !== undefined) return ok(r);
    if (method === 'getSlot') return ok(9);
    if (method === 'getMultipleAccounts') return ctx(params[0].map(() => null));
    if (method === 'getAccountInfo') return ctx(null);
    if (method === 'getBalance') return ctx(1_000_000_000);
    if (method === 'getMinimumBalanceForRentExemption') return ok(890_880 + 6960 * params[0]);
    if (method === 'getLatestBlockhash') return ctx({ blockhash: '11111111111111111111111111111112', lastValidBlockHeight: 99 });
    return GONE;
  };
  const server = http.createServer((q, r) => { let b = ''; q.on('data', d => (b += d)).on('end', () => {
    if (!b) return r.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }).end(); // a browser asking first
    const j = JSON.parse(b), one = x => { node.asked.push(x.method); return answer(x.method, x.params || [], q.url.startsWith('/second')); };
    const list = [].concat(j).map(x => { const a = one(x); return [a[0], { jsonrpc: '2.0', id: x.id, ...a[1] }]; });
    r.writeHead(Math.max(...list.map(a => a[0])), { 'content-type': 'application/json', 'access-control-allow-origin': '*' }).end(JSON.stringify(Array.isArray(j) ? list.map(a => a[1]) : list[0][1]));
  }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${server.address().port}`;
  return Object.assign(node, { one: at + '/first', both: `${at}/first,${at}/second`, close: () => server.close() });
}
/* one call to a site function: { code, body } */
let ip = 0;
export const ask = (fn, { method = 'GET', query = {}, body, headers = {} } = {}) => new Promise((done, fail) => {
  const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k.toLowerCase()] = v; }, status(c) { this.statusCode = c; return this; }, json(j) { this.end(JSON.stringify(j)); }, send(b) { this.end(typeof b === 'string' || Buffer.isBuffer(b) ? b : JSON.stringify(b)); }, write() {},
    end(b) { let j = b; try { j = JSON.parse(String(b)); } catch {} done({ code: this.statusCode, body: j }); } };
  Promise.resolve(fn({ method, query, body, url: '/', headers: { host: 'x', 'x-forwarded-for': `10.0.${ip >> 8}.${++ip & 255}`, ...headers }, socket: {} }, res)).catch(fail);
});
/* the bytes of a program's record from its IDL: every field zero except those given (names as in the IDL; a key as its 32 bytes) */
export function record(IDL, name, values = {}) {
  const INT = { u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4, u64: 8, i64: 8, u128: 16, i128: 16 };
  const put = (t, v) => {
    if (INT[t]) { let n = BigInt.asUintN(INT[t] * 8, BigInt(v ?? 0)); return Array.from({ length: INT[t] }, () => { const b = Number(n & 255n); n >>= 8n; return b; }); }
    if (t === 'bool') return [v ? 1 : 0];
    if (t === 'pubkey') return v ? [...(v.toBytes ? v.toBytes() : v)] : Array(32).fill(0);
    if (t === 'bytes' || t === 'string' || t.vec) return [0, 0, 0, 0];
    if (t.option) return [0];
    if (t.array) return Array.from({ length: t.array[1] }, (_, i) => put(t.array[0], v && v[i])).flat();
    const d = IDL.types.find(x => x.name === t.defined.name).type;
    return d.kind === 'enum' ? [v ?? 0] : d.fields.flatMap(f => put(f.type, v && v[f.name]));
  };
  return Buffer.from([...IDL.accounts.find(a => a.name === name).discriminator, ...put({ defined: { name } }, values)]);
}
export const account = (data, owner, lamports = 3_000_000) => ({ owner, lamports, space: data.length, executable: false, rentEpoch: 0, data: [Buffer.from(data).toString('base64'), 'base64'] });
/* answers for a sender: every simulation passes, every send lands; `sent` counts them */
export const lands = node => (m => (m === 'simulateTransaction' ? { context: { slot: 9 }, value: { err: null, logs: [], unitsConsumed: 1 } } : m === 'sendTransaction' ? (node.sent = (node.sent || 0) + 1, '1'.repeat(64)) : m === 'getSignatureStatuses' ? { context: { slot: 9 }, value: [{ slot: 9, confirmations: null, err: null, confirmationStatus: 'confirmed' }] } : m === 'getBlockHeight' ? 9 : undefined));
