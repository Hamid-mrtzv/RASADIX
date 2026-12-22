import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  completeness,
  evaluate,
  type Rule,
  THRESHOLDS,
  verdict,
} from '../src/detection/evaluate.js';
import type { Event } from '../src/events/event.js';

type Case = {
  case: string;
  description: string;
  windowEnd: string;
  expectedActive: string[];
  events: Event[];
};
const cases: Case[] = JSON.parse(readFileSync('fixtures/cases.json', 'utf8'));
const checks = JSON.parse(readFileSync('contracts/checks.json', 'utf8'));
const load = (name: string) => {
  const found = cases.find((item) => item.case === name);
  assert.ok(found);
  return structuredClone(found);
};
const end = new Date('2026-12-01T10:45:00Z');
const run = (events: Event[], since?: Date) =>
  evaluate(events, end, THRESHOLDS, since);
const rules = (events: Event[], since?: Date) =>
  run(events, since).map(({ rule }) => rule);
const judge = (rule: Rule, resource: string, events: Event[]) =>
  verdict(rule, resource, events, end, THRESHOLDS);
const gaps = (rule: Rule, resource: string, events: Event[]) =>
  completeness(rule, resource, events, end, THRESHOLDS);

let next = 0;
/** `at` is mm:ss within 10:00, or a full minute number. */
const make = (kind: string, at: number | string, data: object) => {
  const time = typeof at === 'number' ? `${at}:00` : at;
  return {
    v: 1,
    id: `e-${next++}`,
    kind,
    service: 'orders',
    env: 'stage',
    at: `2026-12-01T10:${time}Z`,
    data,
  } as Event;
};
const proxy = (minute: number, total: number, errors: number, gateway = 0) =>
  make('proxy', minute, {
    total,
    errors,
    upstream5xx: errors - gateway,
    gatewayNoOrigin: gateway,
  });
const minutes = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => from + index);
const db = (minute: number, used: number, rejected: number) =>
  make('db', minute, { used, capacity: 100, rejected });
const exit = (at: number | string, planned: boolean | null, exitCode = 1) =>
  make('exit', at, { workload: 'api', exitCode, planned });
const disk = (minute: number, freePct: number, mount = 'main') =>
  make('disk', minute, { mount, freePct });
const deploy = (at: number | string, release = 'rel-v2') =>
  make('deploy', at, { release, status: 'success' });

for (const { case: name, description, ...item } of cases) {
  test(`replay ${name}: ${description}`, () => {
    const windowEnd = new Date(item.windowEnd);
    const expected = evaluate(item.events, windowEnd, THRESHOLDS);
    assert.deepEqual(
      expected.map(({ rule }) => rule),
      item.expectedActive,
    );
    // Any order and any number of deliveries give the same result.
    const shuffled = [...item.events, ...item.events].sort((a, b) =>
      a.id.split('').reverse().join('') < b.id.split('').reverse().join('')
        ? -1
        : 1,
    );
    for (const events of [item.events.toReversed(), shuffled]) {
      assert.deepEqual(evaluate(events, windowEnd, THRESHOLDS), expected);
    }
    for (const { rule, checkId, evidence } of expected) {
      assert.ok(checks[rule].includes(checkId));
      assert.ok(evidence.length > 0);
    }
  });
}

test('C01 reports the numbers of the worked example', () => {
  const [r1, r5] = run(load('C01').events);
  assert.deepEqual(
    [r1?.verdict, r1?.severity, r1?.checkId, r1?.facts],
    [
      'strong',
      'critical',
      'DB_CAPACITY',
      {
        observed: { usedRatios: [0.92, 0.96], rejected: 7 },
        limits: { usedPct: 90, rejected: 1 },
      },
    ],
  );
  assert.deepEqual(
    r1?.evidence.map(({ id }) => id),
    ['db-43', 'db-44'],
  );
  assert.deepEqual(
    [r5?.verdict, r5?.severity, r5?.checkId, r5?.facts.observed],
    [
      'context',
      'warning',
      'RELEASE_DIFF',
      {
        release: 'rel-v2',
        total: 500,
        errors: 110,
        errorRate: 0.22,
        baselineTotal: 1000,
        baselineErrors: 10,
        baselineErrorRate: 0.01,
      },
    ],
  );
  assert.equal(r5?.evidence.length, 16);
});

test('C01 without rejections keeps only the release context', () => {
  const { events } = load('C01');
  for (const event of events) if (event.kind === 'db') event.data.rejected = 0;
  assert.deepEqual(rules(events), ['R5']);
  const partial = events.filter(({ id }) => id !== 'proxy-33');
  assert.deepEqual(rules(partial), []);
  assert.deepEqual(gaps('R5', 'orders', partial), [
    {
      reason: 'missing_samples',
      kind: 'proxy',
      minutes: ['2026-12-01T10:33:00.000Z'],
    },
  ]);
  assert.equal(judge('R5', 'orders', partial), 'unknown');
});

test('AT13 one step below either limit is not capacity pressure', () => {
  assert.deepEqual(rules([db(43, 90, 1), db(44, 90, 0)]), ['R1']);
  assert.deepEqual(rules([db(43, 89, 1), db(44, 90, 1)]), []);
  assert.deepEqual(rules([db(39, 99, 9), db(40, 99, 0)]), []);
});

test('AT14 gateway errors need 100 requests, 10 failures and 5 percent', () => {
  const spread = (total: number, gateway: number) =>
    minutes(40, 45).map((minute) => {
      const last = minute === 44;
      return proxy(
        minute,
        last ? total - 80 : 20,
        last ? gateway : 0,
        last ? gateway : 0,
      );
    });
  assert.deepEqual(rules(spread(100, 10)), ['R2']);
  assert.deepEqual(rules(spread(99, 10)), []);
  assert.deepEqual(rules(spread(100, 9)), []);
  assert.deepEqual(rules(spread(380, 19)), ['R2']);
  assert.deepEqual(rules(spread(381, 19)), []);
  const critical = (total: number, gateway: number) =>
    run(spread(total, gateway)).map(({ severity }) => severity);
  assert.deepEqual(critical(100, 20), ['critical']);
  assert.deepEqual(critical(100, 19), ['warning']);
});

test('AT14 partial traffic never raises the severity', () => {
  const { events } = load('C01');
  const partial = events.filter(({ id }) => id !== 'proxy-42');
  assert.deepEqual(
    run(partial).map(({ rule, severity }) => [rule, severity]),
    [['R1', 'warning']],
  );
});

test('AT15 only independent, unplanned, nonzero exits in the window count', () => {
  const two = [exit('40:00', false), exit('44:59', false, 137)];
  assert.deepEqual(rules([...two, exit('41:30', false)]), ['R3']);
  assert.deepEqual(rules([...two, exit('39:59', false)]), []);
  assert.deepEqual(rules([...two, exit('45:00', false)]), []);
  assert.deepEqual(rules([...two, exit('41:30', false, 0)]), []);
  assert.deepEqual(rules([...two, exit('41:30', null)]), []);
});

test('AT16 each mount is judged on its own three last minutes', () => {
  const low = (mount: string) =>
    minutes(42, 45).map((minute) => disk(minute, 10, mount));
  assert.deepEqual(
    run([...low('var'), ...low('main')]).map(({ resource }) => resource),
    ['main', 'var'],
  );
  assert.deepEqual(rules([disk(41, 5), disk(42, 5), disk(43, 5)]), []);
  assert.deepEqual(rules([disk(42, 5), disk(43, 10.01), disk(44, 5)]), []);
});

const traffic = (base: number, now: number) => [
  ...minutes(30, 40).map((minute) => proxy(minute, 100, base)),
  ...minutes(40, 45).map((minute) => proxy(minute, 100, now)),
];

test('AT17 the release limits are exact', () => {
  assert.deepEqual(rules([...traffic(0, 5), deploy(40)]), ['R5']);
  assert.deepEqual(rules([...traffic(0, 4), deploy(40)]), []);
  // Three points more, but not twice the baseline.
  assert.deepEqual(rules([...traffic(12, 15), deploy(40)]), []);
  assert.deepEqual(rules([...traffic(3, 6), deploy(40)]), ['R5']);
  // Exactly three points, although 17 / 300 - 8 / 300 rounds to less than 0.03.
  const scaled = [
    ...minutes(30, 40).map((minute) => proxy(minute, 30, minute < 38 ? 1 : 0)),
    ...minutes(40, 45).map((minute) => proxy(minute, 60, minute < 42 ? 4 : 3)),
    deploy(40),
  ];
  assert.deepEqual(rules(scaled), ['R5']);
});

test('AT17 the release must be 5 to 10 minutes old and the only one', () => {
  const events = [
    ...minutes(24, 30).map((minute) => proxy(minute, 100, 0)),
    ...traffic(0, 0).slice(0, 5),
    ...minutes(35, 45).map((minute) => proxy(minute, 100, 20)),
  ];
  assert.deepEqual(rules([...events, deploy(35)]), ['R5']);
  assert.deepEqual(rules([...events, deploy('34:59')]), []);
  assert.deepEqual(rules([...traffic(0, 20), deploy('40:01')]), []);
  // The deploy minute itself is not part of the baseline.
  const midMinute = [proxy(29, 100, 0), ...traffic(0, 20), deploy('39:30')];
  assert.deepEqual(rules(midMinute), ['R5']);
  assert.deepEqual(rules([...traffic(0, 20), deploy(40), deploy(30)]), []);
  assert.deepEqual(rules([...traffic(0, 20), deploy(40), deploy('29:59')]), [
    'R5',
  ]);
});

test('AT17 a baseline needs 100 requests', () => {
  const quiet = (last: number) => [
    ...minutes(30, 40).map((minute) =>
      proxy(minute, minute === 39 ? last : 10, 0),
    ),
    ...traffic(0, 20).slice(10),
    deploy(40),
  ];
  assert.deepEqual(rules(quiet(10)), ['R5']);
  assert.deepEqual(rules(quiet(9)), []);
  assert.equal(judge('R5', 'orders', quiet(9)), 'unknown');
});

test('after a closure, older data serves only as a baseline', () => {
  const since = new Date('2026-12-01T10:43:30Z');
  assert.deepEqual(rules(load('C23').events, since), []);
  assert.deepEqual(
    rules(load('C01').events, new Date('2026-12-01T10:40:00Z')),
    ['R1', 'R5'],
  );
});

test('missing data is unknown and only a complete window is clear', () => {
  const healthy = [
    ...minutes(40, 45).map((minute) => proxy(minute, 100, 1)),
    ...minutes(40, 45).map((minute) => db(minute, 40, 0)),
    ...minutes(42, 45).map((minute) => disk(minute, 60)),
  ];
  const all = [
    ['R1', 'orders'],
    ['R2', 'orders'],
    ['R4', 'main'],
    ['R5', 'orders'],
  ] as const;
  for (const [rule, resource] of all) {
    assert.equal(judge(rule, resource, healthy), 'clear', rule);
    assert.equal(judge(rule, resource, []), 'unknown', rule);
  }
  assert.equal(judge('R4', 'other', healthy), 'unknown');
  for (const missing of [40, 44]) {
    const partial = healthy.filter(({ at }) => !at.includes(`10:${missing}`));
    for (const rule of ['R1', 'R2', 'R5'] as const) {
      assert.equal(judge(rule, 'orders', partial), 'unknown', rule);
    }
  }
  // No traffic is an answer. No sample is not.
  assert.equal(judge('R2', 'orders', load('C09').events), 'clear');
  assert.equal(judge('R2', 'orders', load('C10').events), 'unknown');
});

test('a quiet exit stream is not proof that nothing stopped', () => {
  assert.equal(judge('R3', 'api', []), 'unknown');
  assert.equal(judge('R3', 'api', load('C11').events), 'strong');
  assert.deepEqual(
    gaps('R3', 'api', load('C14').events).map(({ reason }) => reason),
    ['intent_unknown', 'no_heartbeat'],
  );
});

test('high errors without a usable release stay unexplained', () => {
  const reason = (events: Event[]) =>
    gaps('R5', 'orders', events).map((gap) => gap.reason);
  assert.deepEqual(reason(load('C19').events), ['no_recent_deploy']);
  assert.deepEqual(reason(load('C21').events), ['overlapping_deploys']);
  assert.deepEqual(reason(load('C28').events), ['deploy_too_recent']);
  assert.equal(judge('R5', 'orders', load('C22').events), 'clear');
});
