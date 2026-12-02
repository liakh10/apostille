// Base58 (Bitcoin alphabet), base64url and hex helpers. No dependencies: the enclave image stays small and fully measured.
const ALPHA = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const MAP = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHA.length; i++) MAP[ALPHA.charCodeAt(i)] = i;

export function b58encode(bytes) {
  const b = Uint8Array.from(bytes);
  let zeros = 0;
  while (zeros < b.length && b[zeros] === 0) zeros++;
  const digits = [];
  for (let i = zeros; i < b.length; i++) {
    let carry = b[i];
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8;
      digits[j] = carry % 58;
      carry = (carry / 58) | 0;
    }
    while (carry) { digits.push(carry % 58); carry = (carry / 58) | 0; }
  }
  let out = '1'.repeat(zeros);
  for (let i = digits.length - 1; i >= 0; i--) out += ALPHA[digits[i]];
  return out;
}

export function b58decode(str) {
  if (typeof str !== 'string') throw Error('b58: not a string');
  let zeros = 0;
  while (zeros < str.length && str[zeros] === '1') zeros++;
  const bytes = [];
  for (let i = zeros; i < str.length; i++) {
    const c = str.charCodeAt(i);
    const v = c < 128 ? MAP[c] : -1;
    if (v < 0) throw Error('b58: bad character');
    let carry = v;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  const out = Buffer.alloc(zeros + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[out.length - 1 - i] = bytes[i];
  return out;
}

export const b64u = buf => Buffer.from(buf).toString('base64url');
export const fromB64u = s => {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw Error('base64url: bad characters');
  return Buffer.from(s, 'base64url');
};
export const hex = buf => Buffer.from(buf).toString('hex');
export const fromHex = (s, len) => {
  if (typeof s !== 'string' || !/^([0-9a-f]{2})*$/i.test(s)) throw Error('hex: bad characters');
  const b = Buffer.from(s, 'hex');
  if (len !== undefined && b.length !== len) throw Error(`hex: want ${len} bytes, got ${b.length}`);
  return b;
};
