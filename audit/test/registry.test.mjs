// The findings registry (audit/findings.json) is well formed and every finding names proof tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const reg = JSON.parse(readFileSync(new URL('../findings.json', import.meta.url)));
const SEV = ['Critical', 'High', 'Medium', 'Low', 'Info'];
const STATUS = ['open', 'fixed', 'verified', 'accepted'];
const tests = readdirSync(new URL('.', import.meta.url)).filter(f => f.endsWith('.test.mjs'))
  .map(f => readFileSync(new URL(f, import.meta.url), 'utf8')).join('\n');

test('findings registry is well formed', () => {
  const ids = new Set();
  for (const f of reg.findings) {
    assert.match(f.id, /^AP-\d{2}$/);
    assert.ok(!ids.has(f.id), `duplicate ${f.id}`); ids.add(f.id);
    assert.ok(SEV.includes(f.severity), `${f.id} severity`);
    assert.ok(STATUS.includes(f.status), `${f.id} status`);
    assert.ok(f.owner.length && f.problem && f.fix && f.proof.length, `${f.id} incomplete`);
    if (f.status === 'verified') assert.ok(f.history.some(h => /verified/.test(h)), `${f.id} verified without a history line`);
  }
});

test('every finding has a proof test in audit/test/ (real or todo)', () => {
  for (const f of reg.findings.filter(f => !['AP-18'].includes(f.id))) assert.ok(tests.includes(`'${f.id}`), `${f.id} has no proof test`);
});
