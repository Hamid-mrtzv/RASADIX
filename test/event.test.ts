import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkMeaning, type Event, isEvent } from '../src/events/event.js';

const now = new Date('2026-12-01T10:44:30Z');
const event = (change: object) =>
  ({
    v: 1,
    id: 'px-1044',
    kind: 'proxy',
    service: 'orders',
    env: 'stage',
    at: '2026-12-01T10:44:00Z',
    data: { total: 100, errors: 22, upstream5xx: 18, gatewayNoOrigin: 4 },
    ...change,
  }) as Event;
const counts = (total: number, errors: number, up: number, gw: number) =>
  event({ data: { total, errors, upstream5xx: up, gatewayNoOrigin: gw } });
const backup = (change: object) =>
  event({
    kind: 'backup',
    at: '2026-12-01T10:44:07Z',
    data: { backup: 'orders-db', status: 'success', dueHours: 26, ...change },
  });
const CERT = {
  ...{ cert: 'valid', certFrom: '2026-09-12T10:00:00Z' },
  certTo: '2026-12-11T10:00:00Z',
};
const route = (change: object) =>
  event({
    kind: 'route',
    data: {
      ...{ route: 'a.example.com', tls: true, status: 200, failure: 'none' },
      ...{ backend: 'open', port: 80 },
      ...change,
    },
  });
const exit = { workload: 'api', exitCode: 1, planned: null };

for (const [name, sample, expected] of [
  ['the design example', event({}), null],
  ['more errors than requests', counts(2, 3, 3, 0), 'inconsistent_counts'],
  ['parts above the errors', counts(9, 3, 2, 2), 'inconsistent_counts'],
  ['two minutes ahead', event({ at: '2026-12-01T10:46:00Z' }), null],
  ['three minutes ahead', event({ at: '2026-12-01T10:47:00Z' }), 'time_range'],
  ['29 minutes old', event({ at: '2026-12-01T10:15:00Z' }), null],
  ['31 minutes old', event({ at: '2026-12-01T10:13:00Z' }), 'time_range'],
  [
    'a summary off the minute',
    event({ at: '2026-12-01T10:44:01Z' }),
    'not_minute_start',
  ],
  [
    'an exit off the minute',
    event({ kind: 'exit', at: '2026-12-01T10:44:01Z', data: exit }),
    null,
  ],
  [
    'more ready than running',
    event({
      kind: 'state',
      data: { desired: 2, running: 1, ready: 2, reason: 'none', app: 'other' },
    }),
    'inconsistent_counts',
  ],
  [
    'an exit for lack of memory',
    event({ kind: 'exit', data: { ...exit, oom: true } }),
    null,
  ],
  [
    'a backup that ended before it was reported',
    backup({ endedAt: '2026-11-30T02:10:00Z' }),
    null,
  ],
  [
    'a backup that ends tomorrow',
    backup({ endedAt: '2026-12-02T02:10:00Z' }),
    'inconsistent_times',
  ],
  ['a certificate with its time', route(CERT), null],
  [
    'a certificate without its time',
    route({ cert: 'valid' }),
    'inconsistent_times',
  ],
  [
    'a refused certificate with a time',
    route({ ...CERT, cert: 'name', status: null, failure: 'tls' }),
    'inconsistent_times',
  ],
] as const) {
  test(`meaning: ${name}`, () => {
    assert.ok(isEvent(sample));
    assert.equal(checkMeaning(sample, now), expected);
  });
}

test('a date that does not exist is malformed', () => {
  assert.equal(isEvent(event({ at: '2026-02-30T10:44:00Z' })), false);
  assert.equal(isEvent(event({ at: '2026-12-01T25:00:00Z' })), false);
});

test('AT78 a log event holds a known code and a count, and no text', () => {
  const log = (data: object) => isEvent(event({ kind: 'log', data }));
  assert.ok(log({ code: 'connection_refused', count: 3 }));
  assert.ok(!log({ code: 'canary text', count: 3 }));
  assert.ok(!log({ code: 'dns', count: 3, text: 'canary' }));
  assert.ok(!log({ code: 'dns', count: 0 }));
});
