import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { Ajv2020 } from 'ajv/dist/2020.js';

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
// The schemas pair every date-time format with a pattern, which does the checking.
const ajv = new Ajv2020({ formats: { 'date-time': true } });
const isEvent = ajv.compile(read('contracts/event.schema.json'));
const isExplanation = ajv.compile(read('contracts/explanation.schema.json'));

test('every event in the 76 replay cases matches the event schema', () => {
  const cases: { case: string; events: { id: string }[] }[] = read(
    'fixtures/cases.json',
  );
  assert.equal(cases.length, 76);
  for (const { case: name, events } of cases) {
    for (const event of events) {
      assert.ok(isEvent(event), `${name} ${event.id}`);
    }
  }
});

test('the schema rejects malformed events and leaves count rules to the app', () => {
  const samples: { expected: number; reason: string; payload: unknown }[] =
    read('fixtures/negative.json');
  assert.equal(samples.length, 3);
  for (const { expected, reason, payload } of samples) {
    assert.equal(isEvent(payload), expected === 422, reason);
  }
});

test('the sample explanation matches its schema and the allowed checks', () => {
  const explanation: { items: { rule: string; check: string }[] } = read(
    'fixtures/valid-explanation.json',
  );
  const allowed: Record<string, string[]> = read('contracts/checks.json');
  assert.ok(isExplanation(explanation));
  for (const { rule, check } of explanation.items) {
    assert.ok(allowed[rule]?.includes(check), `${rule} ${check}`);
  }
});

test('AT83 the Dokploy template carries the same gate as every other install', () => {
  const template = readFileSync('ops/dokploy/template.toml', 'utf8');
  const [, content] = template.split(/'''\n/);
  assert.equal(content, readFileSync('ops/gate.cfg', 'utf8'));
  // Dokploy would take it for a variable of its own.
  assert.ok(!content?.includes('${'));
});
