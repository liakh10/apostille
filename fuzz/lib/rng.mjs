// Seeded PRNG for every Apostille fuzz suite (no dependencies). xoshiro128** seeded by splitmix32 over a sha256 of the case name, so a
// case is addressed by (SEED, suite, index) and replays alone: `SEED=7 ONLY=merkle:1234 node fuzz/props.mjs`.
import crypto from 'node:crypto';

export const sha256 = (...parts) => crypto.createHash('sha256').update(Buffer.concat(parts.map(p => Buffer.from(p)))).digest();

export function rng(seedLike) {
  const h = sha256(Buffer.from(String(seedLike)));
  const s = new Uint32Array([h.readUInt32LE(0), h.readUInt32LE(4), h.readUInt32LE(8), h.readUInt32LE(12)]);
  if (!(s[0] | s[1] | s[2] | s[3])) s[0] = 1;
  const rotl = (x, k) => ((x << k) | (x >>> (32 - k))) >>> 0;
  function next() {
    const r = Math.imul(rotl(Math.imul(s[1], 5) >>> 0, 7), 9) >>> 0;
    const t = (s[1] << 9) >>> 0;
    s[2] ^= s[0]; s[3] ^= s[1]; s[1] ^= s[2]; s[0] ^= s[3]; s[2] ^= t; s[3] = rotl(s[3], 11);
    return r;
  }
  const R = {
    u32: next,
    float: () => (next() * 2 ** 21 + (next() >>> 11)) / 2 ** 53,
    int: n => (n <= 0 ? 0 : Math.floor(R.float() * n)),
    range: (a, b) => a + R.int(b - a + 1),
    bool: (p = 0.5) => R.float() < p,
    pick: arr => arr[R.int(arr.length)],
    u64: () => (BigInt(next()) << 32n) | BigInt(next()),
    big: (a, b) => a + (R.u64() * (1n << 64n) + R.u64()) % (b - a + 1n),
    bytes: n => { const b = Buffer.alloc(n); for (let i = 0; i < n; i += 4) { let v = next(); for (let j = 0; j < 4 && i + j < n; j++) { b[i + j] = v & 255; v >>>= 8; } } return b; },
    shuffle: arr => { const a = [...arr]; for (let i = a.length - 1; i > 0; i--) { const j = R.int(i + 1); [a[i], a[j]] = [a[j], a[i]]; } return a; },
    // sizes biased to the edges that break Merkle and split code: 0, 1, powers of two and their neighbours
    size: max => R.bool(0.35) ? Math.min(max, R.pick([0, 1, 2, 3, 4, 5, 7, 8, 9, 15, 16, 17, 31, 32, 33, 63, 64, 65, 127, 128, 129, 255, 256, 257])) : R.int(max + 1),
    edgeU64: () => R.pick([0n, 1n, 2n, 0xffn, 0x100n, 0xffffn, 0xffffffffn, 0x100000000n, (1n << 63n) - 1n, 1n << 63n, (1n << 64n) - 1n, R.u64()]),
    edgeU32: () => R.pick([0, 1, 2, 0xff, 0x100, 0xffff, 0x10000, 0x7fffffff, 0x80000000, 0xffffffff, next()]),
  };
  return R;
}
