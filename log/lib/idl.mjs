/* A borsh codec driven by the program's own Anchor IDL (program/idl/apostille.json): instructions encode, accounts and
   events decode from the same file the program was built with. Anchor 0.30+/1.x IDL format (discriminators in the IDL;
   when an older IDL lacks them they are derived: sha256("global:<snake>"), sha256("account:<Name>"), sha256("event:<Name>")). */
import { sha256, concat, u8, u16le, u32le, u64le, enc, dec, b58, fromB58 } from './bytes.mjs';

const snake = s => s.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase();
const disc = (ns, name) => sha256(`${ns}:${name}`).slice(0, 8);
const key = b => (b.length === 8 ? Buffer.from(b).toString('hex') : '');

function toBytes32(v) {
  if (typeof v === 'string') return fromB58(v, 32);
  if (v?.toBytes) return v.toBytes();
  const b = Uint8Array.from(v);
  if (b.length !== 32) throw new Error('a pubkey is 32 bytes');
  return b;
}

export class IdlCoder {
  constructor(idl) {
    this.idl = idl;
    this.types = new Map((idl.types || []).map(t => [t.name, t]));
    this.ix = new Map((idl.instructions || []).map(i => [i.name, { ...i, discriminator: Uint8Array.from(i.discriminator || disc('global', snake(i.name))) }]));
    this.accounts = new Map((idl.accounts || []).map(a => [a.name, Uint8Array.from(a.discriminator || disc('account', a.name))]));
    this.events = new Map((idl.events || []).map(e => [key(Uint8Array.from(e.discriminator || disc('event', e.name))), e.name]));
  }

  encode(type, v) {
    if (typeof type === 'string') {
      switch (type) {
        case 'u8': case 'i8': return u8(v);
        case 'bool': return u8(v ? 1 : 0);
        case 'u16': case 'i16': return u16le(v);
        case 'u32': case 'i32': return u32le(v);
        case 'u64': return u64le(BigInt(v));
        case 'i64': { const b = new Uint8Array(8); new DataView(b.buffer).setBigInt64(0, BigInt(v), true); return b; }
        case 'u128': { const b = new Uint8Array(16); let n = BigInt(v); for (let i = 0; i < 16; i++) { b[i] = Number(n & 255n); n >>= 8n; } return b; }
        case 'pubkey': case 'publicKey': return toBytes32(v);
        case 'bytes': { const b = Uint8Array.from(v); return concat(u32le(b.length), b); }
        case 'string': { const b = enc.encode(v); return concat(u32le(b.length), b); }
        default: throw new Error(`type ${type}`);
      }
    }
    if (type.vec) { const a = [...v]; return concat(u32le(a.length), ...a.map(x => this.encode(type.vec, x))); }
    if (type.option) return v === null || v === undefined ? u8(0) : concat(u8(1), this.encode(type.option, v));
    if (type.array) {
      const [t, n] = type.array;
      if (t === 'u8') { const b = Uint8Array.from(v); if (b.length !== n) throw new Error(`[u8; ${n}] got ${b.length}`); return b; }
      if (v.length !== n) throw new Error(`array of ${n} got ${v.length}`);
      return concat(...[...v].map(x => this.encode(t, x)));
    }
    if (type.defined) {
      const name = typeof type.defined === 'string' ? type.defined : type.defined.name;
      const t = this.types.get(name);
      if (!t) throw new Error(`type ${name} not in the IDL`);
      if (t.type.kind === 'struct') return concat(...(t.type.fields || []).map(f => this.encode(f.type, v[f.name] ?? v[camel(f.name)])));
      if (t.type.kind === 'enum') { const i = typeof v === 'number' ? v : t.type.variants.findIndex(x => x.name === v); return u8(i); }
    }
    throw new Error(`cannot encode ${JSON.stringify(type)}`);
  }

  decode(type, b, o = 0) {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const need = n => { if (o + n > b.length) throw new Error('borsh truncated'); };
    if (typeof type === 'string') {
      switch (type) {
        case 'u8': need(1); return [b[o], o + 1];
        case 'i8': need(1); return [dv.getInt8(o), o + 1];
        case 'bool': need(1); return [b[o] !== 0, o + 1];
        case 'u16': need(2); return [dv.getUint16(o, true), o + 2];
        case 'i16': need(2); return [dv.getInt16(o, true), o + 2];
        case 'u32': need(4); return [dv.getUint32(o, true), o + 4];
        case 'i32': need(4); return [dv.getInt32(o, true), o + 4];
        case 'u64': need(8); return [dv.getBigUint64(o, true), o + 8];
        case 'i64': need(8); return [dv.getBigInt64(o, true), o + 8];
        case 'u128': { need(16); let n = 0n; for (let i = 15; i >= 0; i--) n = n * 256n + BigInt(b[o + i]); return [n, o + 16]; }
        case 'pubkey': case 'publicKey': need(32); return [b58(b.slice(o, o + 32)), o + 32];
        case 'bytes': { need(4); const n = dv.getUint32(o, true); need(4 + n); return [b.slice(o + 4, o + 4 + n), o + 4 + n]; }
        case 'string': { need(4); const n = dv.getUint32(o, true); need(4 + n); return [dec.decode(b.slice(o + 4, o + 4 + n)), o + 4 + n]; }
        default: throw new Error(`type ${type}`);
      }
    }
    if (type.vec) { need(4); const n = dv.getUint32(o, true); o += 4; const out = []; for (let i = 0; i < n; i++) { let v; [v, o] = this.decode(type.vec, b, o); out.push(v); } return [out, o]; }
    if (type.option) { need(1); if (b[o] === 0) return [null, o + 1]; return this.decode(type.option, b, o + 1); }
    if (type.array) {
      const [t, n] = type.array;
      if (t === 'u8') { need(n); return [b.slice(o, o + n), o + n]; }
      const out = []; for (let i = 0; i < n; i++) { let v; [v, o] = this.decode(t, b, o); out.push(v); } return [out, o];
    }
    if (type.defined) {
      const name = typeof type.defined === 'string' ? type.defined : type.defined.name;
      const t = this.types.get(name);
      if (!t) throw new Error(`type ${name} not in the IDL`);
      if (t.type.kind === 'struct') { const out = {}; for (const f of t.type.fields || []) { let v; [v, o] = this.decode(f.type, b, o); out[f.name] = v; } return [out, o]; }
      if (t.type.kind === 'enum') { need(1); return [t.type.variants[b[o]]?.name ?? b[o], o + 1]; }
    }
    throw new Error(`cannot decode ${JSON.stringify(type)}`);
  }

  /** instruction data and the account metas in IDL order; `accounts` maps account names to pubkeys (null = absent optional) */
  instruction(name, args, accounts) {
    const ix = this.ix.get(name);
    if (!ix) throw new Error(`instruction ${name} not in the IDL`);
    const data = concat(ix.discriminator, ...(ix.args || []).map(a => {
      const v = args[a.name] ?? args[camel(a.name)];
      if (v === undefined && !a.type.option) throw new Error(`${name}: argument ${a.name} missing`);
      return this.encode(a.type, v);
    }));
    const keys = [];
    for (const a of flatten(ix.accounts || [])) {
      let k = accounts[a.name] ?? accounts[camel(a.name)];
      if (k === undefined && a.address) k = a.address;
      if ((k === undefined || k === null) && a.optional) { keys.push({ pubkey: this.idl.address, isSigner: false, isWritable: false }); continue; }
      if (k === undefined || k === null) throw new Error(`${name}: account ${a.name} missing`);
      keys.push({ pubkey: typeof k === 'string' ? k : b58(toBytes32(k)), isSigner: !!a.signer, isWritable: !!a.writable });
    }
    return { data, keys };
  }

  account(name, data) {
    const d = this.accounts.get(name);
    if (!d) throw new Error(`account ${name} not in the IDL`);
    if (data.length < 8 || key(data.slice(0, 8)) !== key(d)) throw new Error(`not a ${name} account`);
    return this.decode({ defined: { name } }, data, 8)[0];
  }

  /** an event from the bytes after "Program data: " (base64): {name, data} or null */
  event(bytes) {
    if (bytes.length < 8) return null;
    const name = this.events.get(key(bytes.slice(0, 8)));
    if (!name) return null;
    try { return { name, data: this.decode({ defined: { name } }, bytes, 8)[0] }; } catch { return null; }
  }
}
const camel = s => s.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
const flatten = accs => accs.flatMap(a => (a.accounts ? flatten(a.accounts) : [a]));
