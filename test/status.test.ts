import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { THRESHOLDS } from '../src/detection/evaluate.js';
import { serviceStatus } from '../src/detection/status.js';
import type { Event } from '../src/events/event.js';

const cases: { case: string; events: Event[] }[] = JSON.parse(
  readFileSync('fixtures/cases.json', 'utf8'),
);
const end = new Date('2026-12-01T10:45:00Z');
const judge = (events: Event[]) => {
  const { state, reason, findings } = serviceStatus(events, end, THRESHOLDS);
  return [state, reason ?? findings.map(({ rule }) => rule).join()];
};
const replay = (name: string) =>
  judge(cases.find((item) => item.case === name)?.events ?? []);

type Counts = [desired: number | null, running: number, ready: number];
/** One sample for each given state. The last one is of 10:44. */
const minutes = (...states: (Counts | null)[]) =>
  judge(
    states.flatMap((counts, index) => {
      if (!counts) return [];
      const minute = 45 - states.length + index;
      const [desired, running, ready] = counts;
      return {
        ...{ v: 1, id: `s-${minute}`, kind: 'state' },
        ...{
          service: 'orders',
          env: 'stage',
          at: `2026-12-01T10:${minute}:00Z`,
        },
        data: { desired, running, ready, reason: 'none', app: 'other' },
      } as Event;
    }),
  );
const UP: Counts = [2, 2, 2];
const DOWN: Counts = [2, 0, 0];
const OFF: Counts = [0, 0, 0];

test('AT55 a strong finding makes a service broken, whatever else is known', () => {
  assert.deepEqual(replay('C29'), ['broken', 'R6']);
  assert.deepEqual(replay('C35'), ['broken', 'R7']);
  // It runs again, and memory did run out a moment ago.
  assert.deepEqual(replay('C40'), ['broken', 'R8']);
  // Alternating samples look fine every other minute.
  assert.deepEqual(replay('C39'), ['broken', 'R3']);
  // Without any state sample the finding still counts.
  assert.deepEqual(replay('C15'), ['broken', 'R4']);
});

test('AT55 a release close in time does not make a service broken', () => {
  assert.deepEqual(replay('C18'), ['unknown', 'no_samples']);
});

test('AT55 healthy needs three complete minutes with everything ready', () => {
  assert.deepEqual(minutes(UP, UP, UP), ['healthy', '']);
  assert.deepEqual(minutes(UP, UP), ['unknown', 'few_samples']);
  assert.deepEqual(minutes(UP, null, UP), ['unknown', 'few_samples']);
  assert.deepEqual(minutes(UP, UP, null), ['unknown', 'few_samples']);
  assert.deepEqual(minutes(UP, UP, null, null, null), [
    'unknown',
    'no_samples',
  ]);
  assert.deepEqual(minutes(), ['unknown', 'no_samples']);
});

test('AT55 what is neither ready nor long enough down is not healthy', () => {
  const early = ['unknown', 'not_ready_yet'];
  assert.deepEqual(minutes(UP, UP, [2, 2, 1]), early);
  assert.deepEqual(minutes(UP, DOWN, DOWN), early);
  assert.deepEqual(minutes(DOWN, DOWN, UP), early);
  assert.deepEqual(minutes([null, 2, 2], UP, UP), early);
});

test('AT64 healthy needs an answer from every domain, too', () => {
  assert.deepEqual(replay('C46'), ['broken', 'R9']);
  assert.deepEqual(replay('C57'), ['healthy', '']);
  assert.deepEqual(replay('C55'), ['unknown', 'domain_failing']);
  assert.deepEqual(replay('C56'), ['unknown', 'domain_missing']);
  assert.deepEqual(replay('C59'), ['unknown', 'domain_missing']);
  assert.deepEqual(replay('C58'), ['off', '']);
});

test('AT55 off on purpose is only said when it is known', () => {
  assert.deepEqual(replay('C30'), ['off', '']);
  assert.deepEqual(replay('C31'), ['off', '']);
  assert.deepEqual(minutes(DOWN, DOWN, OFF), ['off', '']);
  assert.deepEqual(replay('C32'), ['unknown', 'desired_unknown']);
  assert.deepEqual(minutes(OFF, OFF, [null, 0, 0]), [
    'unknown',
    'desired_unknown',
  ]);
});

test('AT76 AT77 a certificate or a backup does not make a running service broken', () => {
  const look = (name: string) => {
    const events = cases.find((item) => item.case === name)?.events ?? [];
    const { state, notices } = serviceStatus(events, end, THRESHOLDS);
    return [state, notices.map(({ rule }) => rule).join()];
  };
  assert.deepEqual(look('C68'), ['healthy', 'R10']);
  assert.deepEqual(look('C74'), ['healthy', 'R11']);
  assert.deepEqual(look('C75'), ['healthy', 'R11']);
  assert.deepEqual(look('C69'), ['healthy', '']);
});

test('AT80 a full database with unknown refusals is not healthy', () => {
  const at = (kind: string, data: (minute: number) => object) =>
    [40, 41, 42, 43, 44].map((minute) => ({
      ...{ v: 1, id: `${kind}-${minute}`, kind, service: 'pg', env: 'stage' },
      ...{ at: `2026-12-01T10:${minute}:00Z`, data: data(minute) },
    }));
  const running = at('state', () => ({
    ...{ desired: 1, running: 1, ready: 1, reason: 'none', app: 'other' },
  }));
  const used = (last: number) =>
    judge([
      ...running,
      ...at('db', (minute) => ({
        ...{ used: minute > 42 ? last : 40, capacity: 97, rejected: null },
      })),
    ] as Event[]);
  assert.deepEqual(used(97), ['unknown', 'refusals_unknown']);
  assert.deepEqual(used(41), ['healthy', '']);
});
