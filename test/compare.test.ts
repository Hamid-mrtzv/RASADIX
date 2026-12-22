import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fake } from '../src/explanation/model.js';
import { compare } from './compare.js';

/** Pairs the two modes of every case. */
const pairs = async (model: typeof fake) => {
  const rows = await compare(model);
  const off = rows.filter(({ mode }) => mode === 'off');
  const on = rows.filter(({ mode }) => mode === 'on');
  assert.deepEqual(
    off.map(({ incident }) => incident),
    // Every case in fixtures/cases.json that expects a problem.
    ['C01', 'C03', 'C06', 'C11', 'C15', 'C18', 'C23', 'C27'],
  );
  return off.map((row, index) => [row, on[index]] as const);
};

test('AT30 the same cases give the same facts with and without a model', async () => {
  for (const [off, on] of await pairs(fake)) {
    assert.equal(on?.incident, off.incident);
    assert.deepEqual(on?.report, off.report, off.incident);
    assert.equal(on?.fallback, '');
    // The model may choose the check, not the rules.
    const rules = (checks: string[] = []) =>
      [...new Set(checks.map((check) => check.slice(0, 2)))].sort();
    assert.deepEqual(rules(on?.checks), rules(off.checks), off.incident);
    assert.deepEqual(rules(off.checks), off.truth, off.incident);
    assert.notDeepEqual(on?.checks, off.checks, off.incident);
  }
});

test('AT30 a model that fails gives exactly the report without one', async () => {
  const broken = { name: 'broken', ask: async () => ({ text: 'no' }) };
  for (const [off, on] of await pairs(broken)) {
    assert.deepEqual(on?.report, off.report);
    assert.deepEqual(on?.checks, off.checks);
    assert.equal(on?.fallback, 'invalid_json');
  }
});
