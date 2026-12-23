import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fake } from '../src/explanation/model.js';
import { compare } from './compare.js';
import { type Gates, parseCsv, score } from './score.js';

const empty: Gates = JSON.parse(readFileSync('docs/pilot-gates.json', 'utf8'));
const full: Gates = {
  environment: 'stage-1',
  owner: 'sara',
  decisionOwner: 'ali',
  start: '2026-12-01',
  end: '2026-12-10',
  serviceDays: 20,
  accessViolations: 0,
};
const now = new Date('2026-12-22T00:00:00Z');
const row = (id: string, mode: string, change = {}) => ({
  incident_id: id,
  mode,
  truth: 'R1',
  predicted: 'R1',
  coverage: 'complete',
  seconds_to_evidence: mode === 'manual' ? '100' : '50',
  first_check_helpful: 'yes',
  evidence_error: '',
  fallback: '',
  cost: '',
  currency: '',
  reviewer: 'sara; ali',
  data: 'real',
  ...change,
});
type Rows = ReturnType<typeof row>[];
const pilot = (
  count: number,
  change: (i: number, mode: string) => object = () => ({}),
): Rows =>
  Array.from({ length: count }, (_, i) =>
    ['manual', 'off', 'on'].map((mode) =>
      row(`i-${i}`, mode, {
        ...(i === 0 && { truth: 'none', predicted: '' }),
        ...change(i, mode),
      }),
    ),
  ).flat();
const results = (rows: Rows, gates = full) =>
  new Map(score(rows, gates, now).map(({ name, result }) => [name, result]));
const line = (rows: Rows, name: string) =>
  score(rows, full, now).find((item) => item.name.trim().startsWith(name));

test('AT36 synthetic data can never meet a pilot gate', async () => {
  const synthetic = pilot(40).map((it) => ({ ...it, data: 'synthetic' }));
  const unmarked = pilot(40).map((it) => ({ ...it, data: '' }));
  for (const rows of [synthetic, unmarked, []]) {
    const states = [...results(rows, empty).values()].filter(Boolean);
    assert.ok(states.length >= 9);
    assert.ok(states.every((state) => state === 'pending'));
  }
  // Renaming the column does not turn a replay case into an incident.
  for (const { incident } of await compare(fake)) {
    assert.throws(() => score([row(incident, 'off')], full, now), /not a real/);
  }
});

test('AT36 too few real incidents leave the result unknown', () => {
  const states = results(pilot(29));
  assert.equal(states.get('Correct findings, at least 90%'), 'unknown');
  const oneReviewer = pilot(40, () => ({
    reviewer: 'Sara Ahmadi; sara ahmadi',
  }));
  assert.equal(
    results(oneReviewer).get('Correct findings, at least 90%'),
    'unknown',
  );
  const noQuiet = pilot(40, () => ({ truth: 'R1', predicted: 'R1' }));
  assert.equal(
    results(noQuiet).get('Correct findings, at least 90%'),
    'unknown',
  );
});

test('AT36 numbers have a numerator, a denominator and a rule', () => {
  // 30 incidents with a problem: 27 found, one of them with a wrong R4 as well.
  const rows = pilot(31, (i) =>
    i >= 1 && i <= 3
      ? { predicted: '' }
      : i === 4
        ? { predicted: 'R1 R4' }
        : {},
  );
  assert.equal(line(rows, 'Correct')?.value, '27/28 = 96%');
  assert.equal(line(rows, 'Correct')?.result, 'met');
  assert.equal(
    line(rows, 'R1')?.value,
    'correct 27/27 = 100%, detected 27/30 = 90%',
  );
  assert.equal(
    line(rows, 'R4')?.value,
    'correct 0/1 = 0%, detected 0/0 = unknown',
  );
  assert.equal(line(rows, 'Missed')?.value, '3 of 30');
  assert.equal(line(rows, 'False alarms')?.value, '1/20 = 0.05');
  assert.equal(line(rows, 'Median')?.result, 'met');
});

test('AT36 a bad pilot is not met', () => {
  const wrong = pilot(40, (i) => (i % 5 === 1 ? { predicted: 'R2' } : {}));
  assert.equal(line(wrong, 'Correct')?.result, 'not met');
  const slow = pilot(40, (_, mode) =>
    mode === 'off' ? { seconds_to_evidence: '81' } : {},
  );
  assert.equal(line(slow, 'Median')?.result, 'not met');
  assert.equal(line(pilot(40), 'Model: first')?.result, 'not met');
  const helped = (error: string) =>
    pilot(40, (i, mode) =>
      mode === 'off'
        ? { first_check_helpful: i % 2 ? 'yes' : 'no' }
        : { evidence_error: error },
    );
  assert.equal(line(helped(''), 'Model: first')?.result, 'met');
  assert.equal(line(helped('E9'), 'Model: first')?.result, 'not met');
});

test('AT36 a week that has not passed is pending', () => {
  const week = (start: string, end: string) =>
    results([], { ...full, start, end }).get('Shadow mode for 7 days');
  assert.equal(week('2026-12-15', '2026-12-22'), 'met');
  assert.equal(week('2026-12-16', '2026-12-31'), 'pending');
  assert.equal(week('', ''), 'pending');
});

test('AT36 a broken scorecard is refused', () => {
  assert.deepEqual(parseCsv('a,b,c\n1,"x, ""y""",\n'), [
    { a: '1', b: 'x, "y"', c: '' },
  ]);
  assert.throws(() => parseCsv('a,b\n1\n'), /Row 2/);
  const [first] = pilot(1);
  assert.ok(first);
  assert.throws(() => score([first, first], full, now), /twice/);
  assert.throws(() => score([row('i-1', 'maybe')], full, now), /mode/);
});

test('AT36 each comparison needs 30 incidents of its own', () => {
  const few = pilot(40, (i, mode) => ({
    ...(i > 0 && mode === 'manual' && { seconds_to_evidence: '' }),
    first_check_helpful: i === 1 ? (mode === 'on' ? 'yes' : 'no') : '',
  }));
  assert.equal(line(few, 'Median')?.result, 'unknown');
  assert.equal(line(few, 'Model: first')?.result, 'unknown');
});

test('AT36 a mistyped value is refused instead of ignored', () => {
  for (const change of [
    { predicted: 'r1' },
    { truth: 'R1, R4' },
    { truth: 'R10' },
    { truth: 'none R1' },
    { first_check_helpful: 'Yes' },
    { seconds_to_evidence: '2 min' },
  ]) {
    assert.throws(() => score([row('i-1', 'off', change)], full, now), /i-1/);
  }
  assert.throws(() => score([row('c01', 'off')], full, now), /not a real/);
  const [oneName] = [pilot(40, () => ({ reviewer: 'Sara Ahmadi' }))];
  assert.equal(line(oneName, '30 real')?.result, 'unknown');
});
