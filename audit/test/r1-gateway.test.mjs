// Apostille audit, round 1: proof tests against the gateway's canonicaliser (gateway/src/canon.mjs, json.mjs).
// Each test states the SECURE behaviour and fails while its finding is open. Skipped while the gateway sources are absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';

const here = p => new URL(p, import.meta.url);
const have = existsSync(here('../../gateway/src/canon.mjs'));
const canon = have ? await import('../../gateway/src/canon.mjs') : null;
const json = have ? await import('../../gateway/src/json.mjs') : null;
const opt = have ? {} : { skip: 'gateway/src/canon.mjs not present' };
const ev = (type, o) => ({ event: type, data: JSON.stringify({ type, ...o }) });

test('AP-22a: an upstream stream cannot write to Array.prototype through a structural index', opt, () => {
  const a = canon.assembler('anthropic.messages');
  a.event(ev('message_start', { message: { id: 'm', content: [], model: 'x' } }));
  a.event(ev('content_block_delta', { index: '__proto__', delta: { type: 'text_delta', text: 'polluted' } }));
  const leaked = [].text;
  delete Array.prototype.text; // keep the rest of the suite clean
  assert.equal(leaked, undefined, 'a content_block_delta with index "__proto__" set Array.prototype.text');
});

test('AP-22b: an absurd block index does not crash or blow up the assembler', opt, () => {
  for (const index of ['length', 4e8, -1, 1.5]) {
    const a = canon.assembler('anthropic.messages');
    a.event(ev('message_start', { message: { id: 'm', content: [], model: 'x' } }));
    a.event(ev('content_block_start', { index, content_block: { type: 'text', text: '' } }));
    let r;
    assert.doesNotThrow(() => { r = a.finish(); }, `index ${index} makes finish() throw`);
    assert.ok(r.body.content.length <= 4096, `index ${index} makes a content array of ${r.body.content.length}`);
  }
});

test('AP-23: exponent-form integers beyond 2^53 are refused like plain ones (two int64 values, one commit)', opt, () => {
  const a = '{"seed":12345678901234567890e0}';
  const b = '{"seed":12345678901234567891e0}';
  let va, vb;
  try { va = json.parseStrict(a); vb = json.parseStrict(b); } catch { return; }
  assert.notEqual(json.jcs(va), json.jcs(vb), 'two different decimal values parse to one double and share one canonical form');
});

test('AP-08 (gateway half): the gateway refuses duplicate keys and unsafe integers', opt, () => {
  assert.throws(() => json.parseStrict('{"model":"a","model":"b"}'));
  assert.throws(() => json.parseStrict('{"seed":12345678901234567890}'));
});

test('AP-23 (SDK half): the SDK refuses exponent-form integers beyond 2^53 when it re-canonicalises', async () => {
  const sdk = await import('../../sdk/dist/index.js');
  const salt = new Uint8Array(32).fill(7);
  let ca, cb;
  try {
    ca = await sdk.requestCommit(salt, '{"seed":12345678901234567890e0}');
    cb = await sdk.requestCommit(salt, '{"seed":12345678901234567891e0}');
  } catch { return; }
  assert.notEqual(ca, cb, 'two different decimal values, one commit');
});

test('AP-22c: chat choice / tool call and Google candidate indexes cannot reach a prototype either', opt, () => {
  const before = Object.getOwnPropertyNames(Object.prototype).length;
  const c = canon.assembler('chat.completions');
  c.event({ data: JSON.stringify({ id: 'x', choices: [{ index: '__proto__', delta: { content: 'p' } }] }) });
  c.event({ data: JSON.stringify({ id: 'x', choices: [{ index: 0, delta: { tool_calls: [{ index: '__proto__', function: { name: 'p' } }] } }] }) });
  assert.doesNotThrow(() => c.finish());
  const g = canon.assembler('google.generateContent');
  g.event({ data: JSON.stringify({ candidates: [{ index: 'constructor', content: { parts: [{ text: 'p' }] } }] }) });
  assert.doesNotThrow(() => g.finish());
  assert.equal(Object.getOwnPropertyNames(Object.prototype).length, before);
  assert.equal([].content, undefined);
});
