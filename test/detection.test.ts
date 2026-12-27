import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  completeness,
  evaluate,
  type Rule,
  type Settled,
  THRESHOLDS,
  verdict,
} from '../src/detection/evaluate.js';
import type { Event } from '../src/events/event.js';

type Case = {
  case: string;
  description: string;
  windowEnd: string;
  expectedActive: string[];
  /** What R9 names, a row of the table of causes. */
  expectedCause?: string;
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
const run = (events: Event[], since?: Date, settled?: Settled[]) =>
  evaluate(events, end, THRESHOLDS, since, settled);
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
const db = (minute: number, used: number, rejected: number | null) =>
  make('db', minute, { used, capacity: 100, rejected });
const exit = (at: number | string, planned: boolean | null, exitCode = 1) =>
  make('exit', at, { workload: 'api', exitCode, planned });
const disk = (minute: number, freePct: number, mount = 'main') =>
  make('disk', minute, { mount, freePct });
const deploy = (at: number | string, release = 'rel-v2') =>
  make('deploy', at, { release, status: 'success' });

/** Desired, running and ready instances of one minute. */
const state = (
  minute: number,
  [desired, running, ready]: [number | null, number, number],
  reason = 'none',
) => make('state', minute, { desired, running, ready, reason, app: 'other' });

for (const { case: name, description, ...item } of cases) {
  test(`replay ${name}: ${description}`, () => {
    const windowEnd = new Date(item.windowEnd);
    const expected = evaluate(item.events, windowEnd, THRESHOLDS);
    assert.deepEqual(
      expected.map(({ rule }) => rule),
      item.expectedActive,
    );
    const domain = expected.find(({ rule }) => rule === 'R9');
    assert.equal(domain?.facts.observed.cause, item.expectedCause);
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

test('AT64 a broken domain is strong and critical, and names what it saw', () => {
  const [found, ...rest] = run(load('C60').events);
  assert.deepEqual(rest, []);
  assert.deepEqual(
    [found?.resource, found?.verdict, found?.severity, found?.facts],
    [
      'admin.example.com',
      'strong',
      'critical',
      {
        observed: {
          status: 502,
          failure: 'none',
          cause: 'refused',
          port: 9000,
          tls: 1,
          minutes: 3,
        },
        limits: { domainMinutes: 3 },
      },
    ],
  );
});

test('AT64 a cause comes with the samples that show it', () => {
  const kinds = (name: string) => {
    const found = run(load(name).events).find(({ rule }) => rule === 'R9');
    return found?.evidence.map(({ kind }) => kind).join(' ');
  };
  const [route, state] = ['route route route', 'state state state'];
  for (const name of ['C43', 'C44', 'C45', 'C46']) {
    assert.equal(kinds(name), `${route} ${state}`, name);
  }
  assert.equal(kinds('C49'), route);
  // Without the state nobody knows whether the service was ready.
  const alone = load('C46').events.filter(({ kind }) => kind === 'route');
  assert.equal(run(alone)[0]?.facts.observed.cause, 'refused');
  const failing = load('C45').events.filter(({ kind }) => kind === 'route');
  assert.equal(run(failing)[0]?.facts.observed.cause, 'no_address');
});

test('AT64 a service that is off explains a refused connection first', () => {
  const change = (failure: 'refused' | 'closed', running: number) =>
    load('C53').events.map((event): Event => {
      if (event.kind === 'route')
        return {
          ...event,
          data: { ...event.data, failure, backend: 'unknown' },
        };
      if (event.kind !== 'state') return event;
      return { ...event, data: { ...event.data, running, ready: running } };
    });
  const cause = (events: Event[]) =>
    run(events).find(({ rule }) => rule === 'R9')?.facts.observed.cause;
  assert.equal(cause(change('refused', 0)), 'off');
  assert.equal(cause(change('refused', 1)), 'proxy');
  assert.equal(cause(change('closed', 1)), 'unknown');
});

test('AT64 a stuck update does not explain a domain that others still serve', () => {
  const causeWith = (ready: number) =>
    run(
      load('C66').events.map((event) =>
        event.kind === 'state'
          ? { ...event, data: { ...event.data, desired: 4, ready } }
          : event,
      ),
    ).find(({ rule }) => rule === 'R9')?.facts.observed.cause;
  assert.equal(causeWith(0), 'image_pull');
  assert.equal(causeWith(3), 'not_ready');
});

test('AT64 a domain is only clear when every minute was checked', () => {
  const judgeDomain = (name: string) =>
    judge('R9', 'shop.example.com', load(name).events);
  assert.equal(judgeDomain('C46'), 'strong');
  assert.equal(judgeDomain('C57'), 'clear');
  assert.equal(judgeDomain('C60'), 'clear');
  assert.equal(judgeDomain('C56'), 'unknown');
  assert.equal(judgeDomain('C59'), 'unknown');
  assert.equal(judge('R9', 'gone.example.com', load('C46').events), 'unknown');
});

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

test('AT80 without known refusals, full connections stay an open question', () => {
  const quiet = [db(40, 41, null), db(41, 41, null), db(42, 41, null)];
  const full = [...quiet, db(43, 95, null), db(44, 96, null)];
  assert.deepEqual(rules(full), []);
  assert.equal(judge('R1', 'orders', full), 'unknown');
  assert.deepEqual(gaps('R1', 'orders', full), [
    { reason: 'refusals_unknown', kind: 'db' },
  ]);
  // One refusal that was seen is enough, whatever else was not.
  const refused = [...quiet, db(43, 95, null), db(44, 100, 1)];
  assert.deepEqual(rules(refused), ['R1']);
  // Below the limit, no refusal could make it pressure.
  const low = [...quiet, db(43, 95, null), db(44, 41, null)];
  assert.equal(judge('R1', 'orders', low), 'clear');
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

test('AT56 a service is down when nothing ran in each of the last three minutes', () => {
  const [r6, ...others] = run(load('C29').events);
  assert.equal(others.length, 0);
  assert.deepEqual(
    [r6?.rule, r6?.resource, r6?.verdict, r6?.severity, r6?.facts],
    [
      'R6',
      'orders',
      'strong',
      'critical',
      {
        observed: { desired: 1, minutes: 3 },
        limits: { downMinutes: 3 },
      },
    ],
  );
  assert.deepEqual(
    r6?.evidence.map(({ id }) => id),
    ['state-42', 'state-43', 'state-44'],
  );
  // One instance that runs is enough, ready or not.
  const down = [42, 43].map((minute) => state(minute, [2, 0, 0]));
  assert.deepEqual(rules([...down, state(44, [2, 1, 0])]), []);
  assert.deepEqual(rules([...down, state(44, [2, 0, 0])]), ['R6']);
  // Minutes before a closure do not open it again.
  const closed = new Date('2026-12-01T10:43:00Z');
  assert.deepEqual(rules(load('C29').events, closed), []);
});

test('AT56 down is only clear when it is known what should run', () => {
  const of = (name: string) => judge('R6', 'orders', load(name).events);
  assert.equal(of('C30'), 'clear');
  assert.equal(of('C32'), 'unknown');
  assert.equal(of('C34'), 'unknown');
  assert.deepEqual(
    gaps('R6', 'orders', load('C32').events).map(({ reason }) => reason),
    ['desired_unknown'],
  );
});

test('AT57 not ready needs five minutes, or three of a crash loop', () => {
  const [unhealthy] = run(load('C35').events);
  assert.deepEqual(
    [unhealthy?.verdict, unhealthy?.severity, unhealthy?.facts],
    [
      'strong',
      'warning',
      {
        observed: {
          desired: 1,
          ready: [0, 0, 0, 0, 0, 0],
          reason: 'unhealthy',
        },
        limits: { samples: 6 },
      },
    ],
  );
  const [loop] = run(load('C37').events);
  assert.deepEqual(loop?.facts, {
    observed: { desired: 2, ready: [1, 1, 1], reason: 'crash_loop' },
    limits: { samples: 3 },
  });
  assert.equal(loop?.evidence.length, 3);
  // One ready minute, or one nobody knows, interrupts it.
  const slow = minutes(39, 45).map((minute) => state(minute, [2, 2, 1]));
  assert.deepEqual(rules(slow), ['R7']);
  // Five samples lie only four minutes apart, so a start may have ended by now.
  assert.deepEqual(rules(slow.slice(1)), []);
  // What was seen before the closure does not count.
  assert.deepEqual(rules(slow, new Date('2026-12-01T10:40:00Z')), []);
  assert.deepEqual(rules(slow.with(3, state(42, [2, 2, 2]))), []);
  assert.deepEqual(rules(slow.with(3, state(42, [null, 2, 1]))), []);
  assert.equal(judge('R7', 'orders', slow.slice(1)), 'unknown');
});

test('AT57 what Swarm replaces for its health is not ready, and neither down nor off', () => {
  // Every sample fell between the end of one task and the start of the next.
  const between = minutes(39, 45).map((minute) =>
    state(minute, [1, 0, 0], 'unhealthy'),
  );
  assert.deepEqual(rules(between), ['R7']);
  const routes = load('C43').events.filter(({ kind }) => kind === 'route');
  const cause = run([...between, ...routes]).find(({ rule }) => rule === 'R9')
    ?.facts.observed.cause;
  assert.equal(cause, 'not_ready');
});

test('AT69 a service that is down is told with the sign the platform gave', () => {
  const [r6] = run(load('C65').events);
  assert.deepEqual(r6?.facts.observed, {
    desired: 2,
    minutes: 3,
    reason: 'image_pull',
  });
  // A sign that changed on the way does not explain all of it.
  const mixed = load('C65').events.with(0, state(42, [2, 0, 0]));
  assert.deepEqual(run(mixed)[0]?.facts.observed, { desired: 2, minutes: 3 });
});

test('AT57 a service that is down is not called ready', () => {
  const { events } = load('C38');
  assert.deepEqual(rules(events), ['R6']);
  assert.equal(judge('R7', 'orders', events), 'strong');
});

test('AT58 one exit that Docker reports as out of memory is enough', () => {
  const [r8] = run(load('C40').events);
  assert.deepEqual(
    [r8?.resource, r8?.verdict, r8?.severity, r8?.facts],
    [
      'orders-1',
      'strong',
      'warning',
      { observed: { exits: 1 }, limits: { oomExits: 1 } },
    ],
  );
  assert.deepEqual(
    r8?.evidence.map(({ id }) => id),
    ['exit-1'],
  );
  // Silence after it does not prove that memory is enough now.
  assert.equal(judge('R8', 'orders-1', load('C31').events), 'unknown');
});

const cert = (
  minute: number,
  certTo: string,
  certFrom = '2026-09-01T00:00:00Z',
) =>
  make('route', minute, {
    ...{ route: 'a.example.com', tls: true, status: 200, failure: 'none' },
    ...{ backend: 'open', port: 80, cert: 'valid', certFrom, certTo },
  });

test('AT76 a certificate is told from 14 days before its end', () => {
  const [found] = run(load('C68').events);
  assert.deepEqual(
    [found?.resource, found?.verdict, found?.severity, found?.facts],
    [
      'shop.example.com',
      'strong',
      'warning',
      {
        observed: { daysLeft: 9, until: '2026-12-11T10:00:00Z' },
        limits: { days: 14 },
      },
    ],
  );
  const three = (to: string, from?: string) =>
    rules([42, 43, 44].map((minute) => cert(minute, to, from)));
  assert.deepEqual(three('2026-12-15T10:42:00Z'), []);
  assert.deepEqual(three('2026-12-15T10:41:59Z'), ['R10']);
  // One of six days is renewed when two are left. That alone is no problem.
  assert.deepEqual(three('2026-12-03T10:00:00Z', '2026-11-27T10:00:00Z'), []);
  assert.deepEqual(three('2026-12-02T09:00:00Z', '2026-11-26T09:00:00Z'), [
    'R10',
  ]);
  const last = [43, 44].map((it) => cert(it, '2026-12-02T10:00:00Z'));
  assert.deepEqual(rules(last), []);
  assert.equal(judge('R10', 'a.example.com', last), 'unknown');
});

test('AT76 a certificate an operator knows about is not reported again', () => {
  const to = '2026-12-10T10:00:00Z';
  const events = [42, 43, 44].map((minute) => cert(minute, to));
  const closed = (until: string) => [
    {
      ...{ rule: 'R10', resource: 'a.example.com', closedAt: new Date(0) },
      facts: { observed: { until }, limits: {} },
    },
  ];
  assert.deepEqual(run(events, undefined, closed(to)), []);
  // Another certificate that ends soon is another problem.
  const other = closed('2026-12-01T09:00:00Z');
  assert.equal(run(events, undefined, other).length, 1);
});

const backup = (
  at: string,
  status: string,
  { dueHours = 24, ...rest }: { dueHours?: number; endedAt?: string } = {},
) =>
  ({
    ...make('backup', 0, { backup: 'main', status, dueHours, ...rest }),
    at,
  }) as Event;
const told = (events: Event[], closed?: Date) =>
  run(
    events,
    closed,
    closed && [
      {
        ...{ rule: 'R11', resource: 'main', closedAt: closed },
        facts: { observed: {}, limits: {} },
      },
    ],
  ).map(({ facts }) => facts.observed);

test('AT77 a failed backup and a missing one are told apart', () => {
  const good = backup('2026-12-01T01:00:00Z', 'success');
  const bad = backup('2026-12-01T09:00:00Z', 'failed');
  assert.deepEqual(told([good]), []);
  assert.deepEqual(told([good, bad]), [
    {
      status: 'failed',
      hours: 9,
      succeeded: 1,
      failed: 1,
      lastSuccess: '2026-12-01T01:00:00Z',
    },
  ]);
  // The end counts, not when it was reported.
  const old = backup('2026-12-01T10:00:00Z', 'success', {
    endedAt: '2026-11-30T10:45:00Z',
  });
  assert.deepEqual(told([old]), [
    {
      status: 'late',
      hours: 24,
      succeeded: 1,
      failed: 0,
      lastSuccess: '2026-11-30T10:45:00Z',
    },
  ]);
  const minuteLess = { endedAt: '2026-11-30T10:46:00Z' };
  assert.deepEqual(
    told([backup('2026-12-01T10:00:00Z', 'success', minuteLess)]),
    [],
  );
  // Both at once: the last success is too long ago, and the last run failed.
  const [both] = told([backup('2026-11-29T01:00:00Z', 'success'), bad]);
  assert.deepEqual([both?.status, both?.failed, both?.hours], ['late', 1, 57]);
  // It never succeeded.
  assert.deepEqual(told([bad]), [
    { status: 'failed', hours: 1, succeeded: 0, failed: 1, lastSuccess: '' },
  ]);
  assert.equal(judge('R11', 'main', [good]), 'clear');
  assert.equal(judge('R11', 'main', [bad]), 'strong');
  assert.equal(judge('R11', 'main', []), 'unknown');
});

test('AT77 a backup nobody expects any more is not missed', () => {
  const old = backup('2026-11-20T01:00:00Z', 'success');
  const retired = backup('2026-11-25T01:00:00Z', 'retired');
  assert.deepEqual(told([old]).length, 1);
  assert.deepEqual(told([old, retired]), []);
  assert.equal(judge('R11', 'main', [old, retired]), 'clear');
  // Expected again. What was before does not count.
  const [again] = told([
    old,
    retired,
    backup('2026-12-01T09:00:00Z', 'failed'),
  ]);
  assert.deepEqual([again?.status, again?.succeeded], ['failed', 0]);
});

test('AT77 a closed incident comes back with the next missed or failed run', () => {
  const closed = new Date('2026-12-01T09:30:00Z');
  const missed = (at: string) => told([backup(at, 'success')], closed).length;
  // Due at 09:00, before the closing, and again at 10:00 the day after.
  assert.equal(missed('2026-11-30T09:00:00Z'), 0);
  assert.equal(missed('2026-11-30T10:00:00Z'), 1);
  assert.equal(missed('2026-11-29T10:00:00Z'), 1);
  const failed = (at: string) =>
    told(
      [backup('2026-12-01T01:00:00Z', 'success'), backup(at, 'failed')],
      closed,
    ).length;
  assert.equal(failed('2026-12-01T09:29:00Z'), 0);
  assert.equal(failed('2026-12-01T09:31:00Z'), 1);
  // Told again later, for example by a collector that lost its memory.
  const again = backup('2026-12-01T10:00:00Z', 'failed', {
    endedAt: '2026-12-01T09:00:00Z',
  });
  assert.deepEqual(told([again], closed), []);
  // Another problem was closed, and nobody has heard of this one.
  assert.equal(run([again], closed).length, 1);
});
