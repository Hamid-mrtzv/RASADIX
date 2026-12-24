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
    [
      ...['C01', 'C03', 'C06', 'C11', 'C15', 'C18', 'C23', 'C27'],
      ...['C29', 'C35', 'C37', 'C38', 'C39', 'C40'],
      ...['C43', 'C44', 'C45', 'C46', 'C47', 'C48', 'C49', 'C50', 'C51'],
      ...['C52', 'C53', 'C54', 'C60'],
      ...['C61', 'C62', 'C64', 'C65', 'C66', 'C67', 'C68'],
      ...['C70', 'C71', 'C72', 'C74', 'C75'],
    ],
  );
  return off.map((row, index) => [row, on[index]] as const);
};

test('AT30 the same cases give comparable steps with and without a model', async () => {
  for (const [off, on] of await pairs(fake)) {
    assert.equal(on?.incident, off.incident);
    assert.deepEqual(off.predicted, off.truth, off.incident);
    assert.equal(on?.fallback, '');
    // The model may choose the step, not the rules.
    const rules = (steps: string[] = []) =>
      [...new Set(steps.map((step) => step.split(':')[0]))].sort();
    assert.deepEqual(rules(off.steps), off.truth, off.incident);
    assert.deepEqual(rules(on?.steps), off.truth, off.incident);
    assert.notDeepEqual(on?.steps, off.steps, off.incident);
  }
});

test('AT30 a model that fails gives exactly the report without one', async () => {
  const broken = { name: 'broken', ask: async () => ({ text: 'no' }) };
  for (const [off, on] of await pairs(broken)) {
    assert.deepEqual(on?.steps, off.steps);
    assert.equal(on?.fallback, 'invalid_json');
  }
});
