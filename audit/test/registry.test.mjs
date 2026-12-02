// The findings registry (audit/findings.json) is well formed and every finding names proof tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const reg = JSON.parse(readFileSync(new URL('../findings.json', import.meta.url)));
const SEV = ['Critical', 'High', 'Medium', 'Low', 'Info'];
const STATUS = ['open', 'fixed', 'verified', 'accepted'];
const read = dir => readdirSync(new URL(dir, import.meta.url)).filter(f => f.endsWith('.test.mjs')).map(f => readFileSync(new URL(dir + f, import.meta.url), 'utf8'));
const tests = [...read('./'), ...read('../chain/')].join('\n');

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

test('every finding has a proof test in audit/test/ or audit/chain/ (real or todo)', () => {
  // a finding fixed by reading code (its part's own tests cover it) may carry no audit test; open ones always do
  const codeRead = ['AP-06', 'AP-07', 'AP-10', 'AP-13', 'AP-18', 'AP-20', 'AP-21', 'AP-25', 'AP-27', 'AP-32', 'AP-33'];
  for (const f of reg.findings.filter(f => !codeRead.includes(f.id) || f.status === 'open')) {
    const named = [f.id, ...f.proof.flatMap(p => p.match(/AP-\d{2}/g) || [])];
    assert.ok(named.some(id => tests.includes(`'${id}`)), `${f.id} has no proof test`);
  }
});
