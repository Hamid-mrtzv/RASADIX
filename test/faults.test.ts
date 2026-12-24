import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { type Fault, judge, type Prepared, parse } from './faults.js';

const faults: { faults: Fault[]; healthy: Prepared[] } = {
  faults: [
    {
      ...{ service: 'crash', made: '', rule: 'R9' },
      ...{ causes: ['off', 'crash_loop'], also: ['R6'] },
    },
    { service: 'bank', made: '', rule: 'R1' },
    { service: 'host', made: '', rule: 'R4', missing: { kubernetes: 'none' } },
    { service: 'image', made: '', rule: 'R6', blind: { kubernetes: 'hidden' } },
  ],
  healthy: ['good', 'old', 'lost'].map((service) => ({ service, made: '' })),
};
const see = (text: string) => parse(text);

test('AT82 every rate has its denominator', () => {
  const result = judge(
    'kubernetes',
    faults,
    see(`service|crash
service|good
service|old
service|rasadix-app
finding|crash|R9|off
finding|crash|R9|crash_loop
finding|crash|R6|
finding|crash|R8|
finding|good|R7|`),
  );
  assert.deepEqual(result, {
    platform: 'kubernetes',
    detected: { part: 1, whole: 3 },
    correct: { part: 3, whole: 5 },
    // Only what was prepared and reported counts, not what runs anyway.
    alarmed: { part: 1, whole: 2 },
    unseen: ['lost'],
    missed: ['bank'],
    lines: [
      'found   crash: R9 off',
      'MISSED  bank: R1',
      'cannot  host: none',
      'BLIND   image: hidden',
      'UNSEEN  lost',
      'WRONG   crash: R8',
      'WRONG   good: R7',
    ],
  });
});

test('AT82 the right rule with the wrong cause is missed, and wrong', () => {
  const result = judge('docker', faults, see('finding|crash|R9|refused'));
  assert.equal(result.detected.part, 0);
  assert.deepEqual(result.correct, { part: 0, whole: 1 });
  assert.ok(result.lines.includes('WRONG   crash: R9 refused'));
});

test('AT82 a run that saw no healthy service proves nothing', () => {
  assert.throws(() => see('ERROR: relation does not exist'), /not a line/);
  const { alarmed } = judge('docker', faults, see('service|crash'));
  assert.deepEqual(alarmed, { part: 0, whole: 0 });
});

test('AT82 every fault names a rule and a reason to be left out', () => {
  const all: typeof faults = JSON.parse(
    readFileSync('fixtures/faults.json', 'utf8'),
  );
  const names = [...all.faults, ...all.healthy].map((it) => it.service);
  assert.equal(names.length, 17);
  assert.equal(new Set(names).size, 17);
  for (const { made, rule, missing = {} } of all.faults) {
    assert.ok(made);
    assert.match(rule, /^R\d+$/);
    for (const platform of Object.keys(missing)) {
      assert.match(platform, /^(docker|dokploy|kubernetes)$/);
    }
  }
});
