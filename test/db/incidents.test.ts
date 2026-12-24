import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { Logger } from '@nestjs/common';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/database.js';
import type { Event } from '../../src/events/event.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { Incidents } from '../../src/incidents/incidents.js';
import { Scanner, ScanSchedule } from '../../src/jobs/scan.js';
import { reset, storeEvents } from './support.js';

type Case = { case: string; expectedActive: string[]; events: Event[] };
const cases: Case[] = JSON.parse(readFileSync('fixtures/cases.json', 'utf8'));
const scope = { env: 'stage', service: 'orders' };
const logs: string[] = [];
let db: PrismaClient;
let now: Date;
let scanner: Scanner;
let incidents: Incidents;

/** 30 seconds after the given minute, when its window is due. */
const due = (minute: string) => new Date(`2026-12-01T${minute}:30Z`);
const at = (minute: string) => new Date(`2026-12-01T${minute}:00Z`);
const scanAt = async (minute: string) => {
  now = due(minute);
  await scanner.scan();
};

let next = 0;
const make = (
  kind: string,
  time: string,
  data: object,
  service = 'orders',
): Event =>
  ({
    v: 1,
    id: `e-${next++}`,
    kind,
    service,
    env: 'stage',
    at: `2026-12-01T${time}:00Z`,
    data,
  }) as Event;
const full = (time: string, rejected = 1, service?: string) =>
  make('db', time, { used: 95, capacity: 100, rejected }, service);
const healthy = (time: string) =>
  make('db', time, { used: 40, capacity: 100, rejected: 0 });

const store = (events: Event[], received?: Date) =>
  storeEvents(db, events, received && { received });

const live = () =>
  db.finding.findMany({
    where: { supersededAt: null },
    orderBy: [{ windowEnd: 'asc' }, { rule: 'asc' }, { resource: 'asc' }],
  });
const only = async () => {
  const [incident, ...others] = await db.incident.findMany();
  assert.ok(incident);
  assert.equal(others.length, 0);
  return incident;
};
const actions = async () =>
  (await db.audit.findMany({ orderBy: { id: 'asc' } })).map(
    ({ actor, action }) => `${actor}:${action}`,
  );
const refused = (work: Promise<unknown>, status: number, code: string) =>
  assert.rejects(work, { status, code });

before(() => {
  db = createDatabase(process.env.DATABASE_URL ?? '');
  const record = (...parts: unknown[]) => {
    logs.push(parts.map(String).join(' '));
  };
  Logger.overrideLogger({ log: record, warn: record, error: record });
  scanner = new Scanner(db, () => now);
  incidents = new Incidents(db, () => now);
});
after(() => db?.$disconnect());
beforeEach(async () => {
  logs.length = 0;
  await reset(db);
});

test('every replay case gives the same rules through the database', async () => {
  for (const { case: name, events, expectedActive } of cases) {
    await db.audit.deleteMany();
    await db.finding.deleteMany();
    await db.incident.deleteMany();
    await db.event.deleteMany();
    await db.scan.deleteMany();
    // Only the window under test: the ones before it have their own results.
    await db.scan.create({ data: { ...scope, watermark: at('10:44') } });
    await store(events);
    await scanAt('10:45');
    assert.deepEqual(
      (await live()).map(({ rule }) => rule),
      expectedActive,
      name,
    );
    assert.equal(await db.incident.count(), expectedActive.length ? 1 : 0);
  }
});

test('AT18 a finding opens one incident with its evidence', async () => {
  await store([full('10:43', 3), full('10:44', 4)]);
  await scanAt('10:45');
  const { id, ...incident } = await only();
  assert.deepEqual(incident, {
    ...scope,
    state: 'open',
    openedAt: at('10:45'),
    seenAt: at('10:45'),
    version: 1,
    revision: 1,
    closedAt: null,
    closeReason: null,
  });
  const [finding] = await live();
  assert.deepEqual(finding?.facts, {
    observed: { usedRatios: [0.95, 0.95], rejected: 7 },
    limits: { usedPct: 90, rejected: 1 },
  });
  assert.deepEqual(
    [finding?.incidentId, finding?.ruleVersion, finding?.checkId],
    [id, 5, 'DB_CAPACITY'],
  );

  // The snapshot outlives the event it came from.
  await db.event.deleteMany();
  const evidence = await db.evidence.findMany({ orderBy: { id: 'asc' } });
  assert.deepEqual(
    evidence.map(({ eventPk }) => eventPk),
    [null, null],
  );
  assert.deepEqual(evidence[1]?.snapshot, {
    source: 'test',
    kind: 'db',
    at: '2026-12-01T10:44:00.000Z',
    receivedAt: '2026-12-01T10:45:05.000Z',
    data: { used: 95, capacity: 100, rejected: 4 },
  });
});

test('AT18 repeats join the incident, and only news raises its version', async () => {
  await store([full('10:43'), full('10:44'), full('10:45')]);
  await scanAt('10:45');
  await scanAt('10:46');
  let incident = await only();
  assert.deepEqual([incident.version, incident.seenAt], [1, at('10:46')]);
  assert.equal((await live()).length, 2);

  await store(
    ['10:44', '10:45', '10:46'].map((time) =>
      make('disk', time, { mount: 'main', freePct: 4 }),
    ),
  );
  await scanAt('10:47');
  incident = await only();
  assert.equal(incident.version, 2);
  assert.deepEqual(await actions(), ['system:opened', 'system:revised']);
});

test('AT18 a higher severity is news', async () => {
  const proxy = (time: string) =>
    make('proxy', time, {
      total: 100,
      errors: 30,
      upstream5xx: 30,
      gatewayNoOrigin: 0,
    });
  await store([full('10:43'), full('10:44'), full('10:45')]);
  await store(['10:41', '10:42', '10:43', '10:44', '10:45'].map(proxy));
  await scanAt('10:45');
  assert.equal((await live())[0]?.severity, 'warning');
  await scanAt('10:46');
  assert.equal((await live())[1]?.severity, 'critical');
  assert.equal((await only()).version, 2);
});

test('AT18 services do not share an incident', async () => {
  await store([full('10:43'), full('10:44')]);
  await store([full('10:43', 1, 'billing'), full('10:44', 1, 'billing')]);
  await scanAt('10:45');
  const services = await db.incident.findMany({ orderBy: { service: 'asc' } });
  assert.deepEqual(
    services.map(({ service }) => service),
    ['billing', 'orders'],
  );
});

test('AT18 acknowledge and close need the current version and leave a trail', async () => {
  await store([full('10:43'), full('10:44')]);
  await scanAt('10:45');
  const { id } = await only();
  await refused(incidents.acknowledge('none', 1, 'sara'), 404, 'not_found');
  await refused(incidents.acknowledge(id, 2, 'sara'), 409, 'stale_version');
  await incidents.acknowledge(id, 1, 'sara');
  assert.equal((await only()).state, 'acknowledged');
  await refused(incidents.acknowledge(id, 2, 'sara'), 409, 'stale_version');
  await refused(incidents.close(id, 1, 'fixed', 'sara'), 409, 'stale_version');
  await refused(incidents.close(id, 2, '  ', 'sara'), 422, 'reason_required');
  await incidents.close(id, 2, 'fixed', 'sara');
  const closed = await only();
  assert.deepEqual(
    [closed.state, closed.version, closed.closedAt, closed.closeReason],
    ['closed', 3, now, 'fixed'],
  );
  await refused(incidents.close(id, 3, 'again', 'sara'), 409, 'stale_version');
  assert.deepEqual(await actions(), [
    'system:opened',
    'sara:acknowledged',
    'sara:closed',
  ]);
});

test('AT18 of two simultaneous closes one wins', async () => {
  await store([full('10:43'), full('10:44')]);
  await scanAt('10:45');
  const { id } = await only();
  const results = await Promise.allSettled(
    ['a', 'b', 'c'].map((actor) => incidents.close(id, 1, 'fixed', actor)),
  );
  assert.equal(results.filter((it) => it.status === 'fulfilled').length, 1);
  assert.equal((await actions()).length, 2);
});

test('AT18 only evidence after the closure opens a new incident', async () => {
  await store([full('10:43'), full('10:44')]);
  await scanAt('10:45');
  const { id } = await only();
  now = new Date('2026-12-01T10:45:40Z');
  await incidents.close(id, 1, 'fixed', 'sara');

  // 10:45 began before the closure, so it cannot be half of a new pair.
  await store([full('10:45'), full('10:46')]);
  await scanAt('10:46');
  await scanAt('10:47');
  assert.equal(await db.incident.count(), 1);

  await store([full('10:47')]);
  await scanAt('10:48');
  const all = await db.incident.findMany({ orderBy: { openedAt: 'asc' } });
  assert.deepEqual(
    all.map(({ state }) => state),
    ['closed', 'open'],
  );
  assert.notEqual(all[1]?.id, id);
});

test('concurrent scans store each window once', async () => {
  await store([full('10:43'), full('10:44'), full('10:45')]);
  now = due('10:46');
  await Promise.all(
    Array.from({ length: 4 }, () => new Scanner(db, () => now).scan()),
  );
  await scanner.scan();
  assert.equal((await only()).version, 1);
  assert.equal((await live()).length, 2);
  assert.equal(await db.finding.count(), 2);
  assert.deepEqual(logs, []);
});

test('a scan that waited its turn skips windows finished meanwhile', async () => {
  await store([full('10:43'), full('10:44')]);
  await db.scan.create({ data: { ...scope, watermark: at('10:44') } });
  now = due('10:45');
  let scan: Promise<unknown> | undefined;
  await db.$transaction(async (tx) => {
    // Another scan has done this window and is about to commit.
    await tx.scan.updateMany({ data: { watermark: at('10:45') } });
    scan = scanner.scan();
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  await scan;
  assert.equal(await db.finding.count(), 0);
  assert.deepEqual(logs, []);
});

test('a close that commits during a scan is respected', async () => {
  await store([full('10:43'), full('10:44'), full('10:45')]);
  await scanAt('10:45');
  now = due('10:46');
  let scan: Promise<unknown> | undefined;
  await db.$transaction(async (tx) => {
    await tx.incident.updateMany({
      data: { state: 'closed', closedAt: at('10:46'), version: 2 },
    });
    scan = scanner.scan();
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  await scan;
  assert.equal((await only()).version, 2);
  assert.equal(await db.finding.count(), 1);
});

test('stopping starts no other window, not even a correction', async () => {
  await store([full('10:43')]);
  await scanAt('10:45');
  await store([full('10:44')], new Date('2026-12-01T10:45:50Z'));
  now = due('10:46');
  const stopped = new Scanner(db, () => now);
  stopped.stop();
  await stopped.scan();
  assert.equal(await db.finding.count(), 0);
});

test('shutdown waits for the window that is being written', async () => {
  await store([full('10:43'), full('10:44')]);
  await db.scan.create({ data: { ...scope, watermark: at('10:44') } });
  now = due('10:45');
  const schedule = new ScanSchedule(new Scanner(db, () => now));
  let stopped = false;
  let stopping: Promise<void> | undefined;
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT 1 FROM scan FOR UPDATE`;
    schedule.onApplicationBootstrap();
    await new Promise((resolve) => setTimeout(resolve, 300));
    stopping = schedule.onModuleDestroy().then(() => {
      stopped = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(stopped, false);
  });
  await stopping;
  assert.equal(await db.finding.count(), 1);
});

test('a database in another time zone changes nothing', async () => {
  await db.$executeRaw`ALTER DATABASE rasadix SET timezone = 'Asia/Tehran'`;
  const other = createDatabase(process.env.DATABASE_URL ?? '');
  try {
    await store([full('10:43'), full('10:44')]);
    now = due('10:45');
    await new Scanner(other, () => now).scan();
    assert.deepEqual((await only()).openedAt, at('10:45'));
  } finally {
    await other.$disconnect();
    await db.$executeRaw`ALTER DATABASE rasadix RESET timezone`;
  }
});

test('the database refuses a second active incident', async () => {
  const row = { ...scope, openedAt: at('10:45'), seenAt: at('10:45') };
  const results = await Promise.allSettled([
    db.incident.create({ data: { ...row, state: 'open' } }),
    db.incident.create({ data: { ...row, state: 'acknowledged' } }),
  ]);
  const failed = results.filter((it) => it.status === 'rejected');
  assert.deepEqual(
    failed.map(({ reason }) => reason.code),
    ['P2002'],
  );
  await db.incident.create({ data: { ...row, state: 'closed' } });
});

test('a crash between two windows resumes without loss or repeats', async () => {
  await store(['10:42', '10:43', '10:44', '10:45'].map((time) => full(time)));
  // The third window fails in the middle of its transaction.
  await db.$executeRaw`
    ALTER TABLE evidence ADD CONSTRAINT crash
    CHECK (snapshot_json->>'at' <> '2026-12-01T10:45:00.000Z')`;
  try {
    await scanAt('10:46');
  } finally {
    await db.$executeRaw`ALTER TABLE evidence DROP CONSTRAINT crash`;
  }
  const scan = await db.scan.findFirst();
  assert.deepEqual(scan?.watermark, at('10:45'));
  assert.equal(await db.finding.count(), 2);
  assert.equal(logs.length, 1);
  assert.match(logs.join(), /Scan of stage\/orders failed/);

  await scanAt('10:47');
  assert.deepEqual(
    (await live()).map(({ windowEnd }) => windowEnd),
    [at('10:44'), at('10:45'), at('10:46'), at('10:47')],
  );
  await only();
});

test('after an outage at most 30 minutes are caught up', async () => {
  await db.scan.create({ data: { ...scope, watermark: at('09:00') } });
  await store([full('10:11'), full('10:12'), full('10:43'), full('10:44')]);
  await scanAt('10:45');
  const windows = (await live()).map(({ windowEnd }) => windowEnd);
  assert.deepEqual(windows, [at('10:16'), at('10:45')]);
  assert.match(logs.join(), /75 windows of stage\/orders were not evaluated/);
});

test('data up to two minutes late corrects the window and keeps the old result', async () => {
  await store([full('10:43'), full('10:44')]);
  await scanAt('10:45');
  // This late sample touches window 10:45 but does not change its result.
  const spare = make('disk', '10:44', { mount: 'main', freePct: 60 });
  await store([spare], new Date('2026-12-01T10:45:50Z'));
  // Minute 10:45 arrives one minute late and completes a pair for 10:46.
  await scanAt('10:46');
  await store([full('10:45', 5)], new Date('2026-12-01T10:47:00Z'));
  await scanAt('10:47');

  const rows = await db.finding.findMany({
    where: { windowEnd: at('10:46') },
    orderBy: { id: 'asc' },
  });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0]?.supersededAt, now);
  assert.equal(rows[1]?.supersededAt, null);
  assert.notDeepEqual(rows[0]?.facts, rows[1]?.facts);
  const unchanged = await db.finding.findMany({
    where: { windowEnd: at('10:45') },
  });
  assert.equal(unchanged.length, 1);
  assert.equal((await only()).version, 2);
  assert.deepEqual(await actions(), ['system:opened', 'system:revised']);

  // The next scan looks at window 10:46 again and finds nothing new.
  await scanAt('10:48');
  assert.equal((await only()).version, 2);
});

test('exactly two minutes late still corrects both earlier windows', async () => {
  await store([full('10:43')]);
  await scanAt('10:45');
  await scanAt('10:46');
  await store([full('10:44')], new Date('2026-12-01T10:47:00Z'));
  await scanAt('10:47');
  assert.deepEqual(
    (await live()).map(({ windowEnd }) => windowEnd),
    [at('10:45'), at('10:46'), at('10:47')],
  );
});

test('correcting an earlier window does not move the last sighting back', async () => {
  const disk = (time: string, freePct: number) =>
    make('disk', time, { mount: 'main', freePct });
  await store([full('10:41'), full('10:42')]);
  await store([disk('10:42', 5), disk('10:43', 5), disk('10:45', 50)]);
  await scanAt('10:45');
  await store([disk('10:44', 5)], new Date('2026-12-01T10:45:50Z'));
  await scanAt('10:46');
  // This scan looks at window 10:45 once more, but not at 10:46.
  await scanAt('10:47');
  assert.deepEqual(
    (await live()).map(({ rule, windowEnd }) => [rule, windowEnd]).at(-2),
    ['R4', at('10:45')],
  );
  assert.deepEqual((await only()).seenAt, at('10:46'));
});

test('an event stored just after the scan it was meant for is not lost', async () => {
  await store([full('10:43')]);
  await scanAt('10:45');
  await store([full('10:44')], new Date('2026-12-01T10:45:25Z'));
  await scanAt('10:46');
  assert.equal((await live()).length, 2);
});

test('a correction does not let in data that came too late', async () => {
  await store([full('10:41')]);
  await scanAt('10:45');
  const received = new Date('2026-12-01T10:45:50Z');
  // One sample is 2:50 late. The other is in time and reopens window 10:45.
  await store([full('10:42')], received);
  await store(
    [make('disk', '10:44', { mount: 'main', freePct: 60 })],
    received,
  );
  await scanAt('10:46');
  assert.deepEqual(
    (await live()).map(({ windowEnd }) => windowEnd),
    [at('10:46')],
  );
});

test('a correction keeps the delayed data a catch-up scan has used', async () => {
  // The sender was cut off and delivered everything at 10:45.
  await store([full('10:41'), full('10:42')], at('10:45'));
  await scanAt('10:45');
  const before = await db.finding.findMany();
  assert.equal(before.length, 3);
  const disk = make('disk', '10:44', { mount: 'main', freePct: 60 });
  await store([disk], new Date('2026-12-01T10:45:50Z'));
  await scanAt('10:46');
  assert.equal(await db.finding.count({ where: { supersededAt: null } }), 4);
  assert.equal(await db.finding.count(), 4);
});

test('later data stays in the history and changes no result', async () => {
  await store([full('10:41'), healthy('10:43')]);
  await scanAt('10:45');
  await store([full('10:42')], new Date('2026-12-01T10:45:50Z'));
  await scanAt('10:46');
  // 10:46 is evaluated for the first time, so it uses all that is stored.
  assert.deepEqual(
    (await live()).map(({ windowEnd }) => windowEnd),
    [at('10:46')],
  );
});

test('late data never changes a closed incident', async () => {
  await store([full('10:42'), full('10:43')]);
  await scanAt('10:45');
  const { id } = await only();
  await incidents.close(id, 1, 'fixed', 'sara');
  const before = [await only(), await db.finding.findMany()];
  await store([full('10:44', 9)], new Date('2026-12-01T10:45:50Z'));
  await scanAt('10:46');
  assert.deepEqual([await only(), await db.finding.findMany()], before);
});

test('three complete clear windows suggest closing, missing data does not', async () => {
  await store([full('10:43'), full('10:44')]);
  await scanAt('10:45');
  const { id } = await only();
  await store(
    ['10:45', '10:46', '10:47', '10:48', '10:49', '10:50'].map(healthy),
  );
  await scanAt('10:49');
  assert.equal(await incidents.suggestsClosing(id), false);
  // The pair leaves the window at 10:49. Windows 10:49 to 10:51 are clear.
  await scanAt('10:50');
  assert.equal(await incidents.suggestsClosing(id), false);
  await scanAt('10:51');
  assert.equal(await incidents.suggestsClosing(id), true);
  assert.equal((await only()).state, 'open');
  // Without new scans the same windows stop counting.
  now = due('10:56');
  assert.equal(await incidents.suggestsClosing(id), false);
  // Minute 10:51 never arrives.
  await scanAt('10:52');
  assert.equal(await incidents.suggestsClosing(id), false);
});

test('the app scans by itself unless detection is off', async () => {
  await store([full('10:43'), full('10:44')]);
  now = due('10:45');
  const databaseUrl = process.env.DATABASE_URL ?? '';
  const run = async (detection: boolean) => {
    const app = await createApp(
      {
        port: 0,
        databaseUrl,
        detection,
        model: { mode: 'off', apiKey: '', perDay: 20 },
        notifyUrl: '',
        heartbeatUrl: '',
        telegram: null,
        keep: { events: 7, incidents: 30, audits: 90 },
      },
      () => now,
    );
    await app.init();
    for (let tries = 0; tries < 20 && !(await db.incident.count()); tries++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    await app.close();
    return db.incident.count();
  };
  assert.equal(await run(false), 0);
  assert.equal(await db.scan.count(), 0);
  assert.equal(await run(true), 1);
});

test('no closing is suggested while requests still fail', async () => {
  const proxy = (time: string, total: number, errors: number) =>
    make('proxy', time, {
      total,
      errors,
      upstream5xx: 0,
      gatewayNoOrigin: errors,
    });
  await store(
    ['10:40', '10:41', '10:42', '10:43', '10:44'].map((time) =>
      proxy(time, 40, 40),
    ),
  );
  await scanAt('10:45');
  const { id } = await only();
  // R2 needs 100 requests, so this quiet but broken service has no signal.
  const later = [
    '10:45',
    '10:46',
    '10:47',
    '10:48',
    '10:49',
    '10:50',
    '10:51',
    '10:52',
  ];
  await store(later.map((time) => proxy(time, 5, 5)));
  await scanAt('10:53');
  assert.equal(await incidents.suggestsClosing(id), false);

  const quiet = ['10:53', '10:54', '10:55', '10:56', '10:57', '10:58', '10:59'];
  await store(quiet.map((time) => proxy(time, 0, 0)));
  await scanAt('11:00');
  assert.equal(await incidents.suggestsClosing(id), false);

  const well = ['11:00', '11:01', '11:02', '11:03', '11:04', '11:05', '11:06'];
  await store(well.map((time) => proxy(time, 5, 0)));
  await scanAt('11:07');
  assert.equal(await incidents.suggestsClosing(id), true);
});

test('no closing is suggested after the proxy data stops', async () => {
  const db95 = (time: string, used: number, rejected: number) =>
    make('db', time, { used, capacity: 100, rejected });
  await store([
    make('proxy', '10:00', {
      total: 100,
      errors: 30,
      upstream5xx: 30,
      gatewayNoOrigin: 0,
    }),
    db95('10:43', 95, 1),
    db95('10:44', 95, 1),
  ]);
  await scanAt('10:45');
  const { id } = await only();
  const later = ['10:45', '10:46', '10:47', '10:48', '10:49', '10:50', '10:51'];
  await store(later.map((time) => db95(time, 10, 0)));
  await scanAt('10:52');
  assert.equal(await incidents.suggestsClosing(id), false);
  // Without any proxy source there is nothing to miss.
  await db.event.deleteMany({ where: { kind: 'proxy' } });
  assert.equal(await incidents.suggestsClosing(id), true);
});

/** Desired, running and ready instances of one minute. */
const state = (time: string, counts: [number | null, number, number]) => {
  const [desired, running, ready] = counts;
  const data = { desired, running, ready, reason: 'none', app: 'other' };
  return make('state', time, data);
};
const span = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, index) => `10:${from + index}`);

test('AT56 closing a down service is suggested once it is ready or off on purpose', async () => {
  for (const [after, suggested] of [
    [[1, 1, 1], true],
    [[0, 0, 0], true],
    // It runs again, but it does not work yet.
    [[1, 1, 0], false],
    [[null, 0, 0], false],
  ] as [[number | null, number, number], boolean][]) {
    await reset(db);
    await store(span(40, 45).map((time) => state(time, [1, 0, 0])));
    await scanAt('10:45');
    const { id } = await only();
    await store(span(45, 50).map((time) => state(time, after)));
    await scanAt('10:47');
    assert.equal(await incidents.suggestsClosing(id), false);
    await scanAt('10:50');
    assert.equal(await incidents.suggestsClosing(id), suggested, `${after}`);
  }
});

test('AT56 AT57 a crash loop that comes and goes is announced once', async () => {
  const loud = new Scanner(db, () => now, false, true);
  const times = span(10, 50);
  // Down for three samples, up for one, over and over.
  await store(
    times.map((time, index) =>
      index % 4 === 3
        ? state(time, [1, 1, 1])
        : make('state', time, {
            ...{ desired: 1, running: 0, ready: 0, reason: 'crash_loop' },
          }),
    ),
  );
  for (const time of times.slice(5)) {
    now = due(time);
    await loud.scan();
  }
  const { id } = await only();
  const said = await db.notification.findMany();
  assert.deepEqual(
    said.map(({ incidentId, payload }) => [
      incidentId,
      Object(payload).severity,
    ]),
    [[id, 'critical']],
  );
});

test('AT56 a service that was removed gets no hint and no endless outage', async () => {
  await store(span(42, 45).map((time) => state(time, [1, 0, 0])));
  await scanAt('10:55');
  const incident = await only();
  // The last window with a finding is the last one with data.
  assert.deepEqual(incident.seenAt, at('10:45'));
  assert.equal(await incidents.suggestsClosing(incident.id), false);
});

const ran = (time: string, status: string, day = '01'): Event => ({
  ...make('backup', time, { backup: 'dump', status, dueHours: 26 }),
  at: `2026-${day.includes('-') ? day : `12-${day}`}T${time}:00Z`,
});
const recorded = async () =>
  (await db.finding.findMany({ distinct: ['incidentId', 'rule'] }))
    .map(({ rule }) => rule)
    .sort();
const close = async (id: string) => {
  await db.incident.update({
    where: { id },
    data: { state: 'closed', closedAt: now },
  });
};

test('AT77 a correction does not lose the success it knew', async () => {
  await store(
    [ran('02:00', 'failed', '11-28'), ran('10:00', 'success', '11-30')],
    at('09:00'),
  );
  await store([healthy('09:58')], at('09:59'));
  await scanAt('10:00');
  assert.equal(await db.incident.count(), 0);
  // Too late for the window that ended at 10:00, unlike the other one.
  await store(
    [ran('09:57', 'success')],
    new Date(at('10:00').getTime() + 45e3),
  );
  await store([healthy('09:59')], new Date(at('10:00').getTime() + 50e3));
  await scanAt('10:01');
  assert.equal(await db.incident.count(), 0);
});

test('AT77 a failure nobody saw is reported after another incident was closed', async () => {
  await store([full('09:58'), full('09:59'), full('10:00')]);
  await scanAt('10:01');
  now = at('10:10');
  await close((await only()).id);
  await store([ran('10:05', 'failed')], at('10:12'));
  await scanAt('10:13');
  assert.deepEqual(await recorded(), ['R1', 'R11']);
  // Now it is known, and stays quiet until something else happens.
  const open = await db.incident.findFirstOrThrow({
    where: { state: { not: 'closed' } },
  });
  await close(open.id);
  await scanAt('10:16');
  assert.equal(await db.incident.count(), 2);
});

test('AT76 a notice does not keep an incident open whose problem is over', async () => {
  const ends = (time: string) =>
    make('route', time, {
      ...{ route: 'a.test', tls: true, status: 200, failure: 'none' },
      ...{ backend: 'open', port: 80, cert: 'valid' },
      certFrom: '2026-09-15T00:00:00Z',
      certTo: '2026-12-10T00:00:00Z',
    });
  const state = (time: string, ready: number) =>
    make('state', time, {
      ...{ desired: 1, running: ready, ready, reason: 'none', app: 'other' },
    });
  for (let minute = 0; minute < 12; minute++) {
    const time = `10:${String(minute).padStart(2, '0')}`;
    await store([ends(time), state(time, minute < 4 ? 0 : 1)]);
  }
  await scanAt('10:04');
  assert.deepEqual(await recorded(), ['R10', 'R6']);
  await scanAt('10:12');
  const { id } = await only();
  assert.equal(await incidents.suggestsClosing(id), true);
  await close(id);
  for (const time of ['10:13', '10:14', '10:15', '10:16']) {
    await store([ends(time), state(time, 1)]);
  }
  await scanAt('10:17');
  assert.equal(await db.incident.count(), 1);
});

test('AT77 a backup that stays away is found although nothing arrives', async () => {
  const run = (day: number, status: string): Event => ({
    ...make('backup', '02:00', { backup: 'dump', status, dueHours: 26 }, 'pg'),
    at: `2026-12-0${day}T02:00:00Z`,
  });
  const scanOn = async (time: string) => {
    now = new Date(`2026-12-0${time}:30Z`);
    await scanner.scan();
  };
  await store([run(1, 'success')]);
  await scanOn('2T03:59');
  assert.equal(await db.incident.count(), 0);
  await scanOn('2T04:01');
  const incident = await only();
  assert.deepEqual(
    (await live()).map(({ rule, resource }) => [rule, resource]),
    [
      ['R11', 'dump'],
      ['R11', 'dump'],
    ],
  );
  assert.equal(incident.service, 'pg');
  // The next success is all it takes. This service has no state to judge.
  assert.equal(await incidents.suggestsClosing(incident.id), false);
  await store([{ ...run(2, 'success'), at: '2026-12-02T04:10:00Z' }]);
  await scanOn('2T04:14');
  assert.equal(await incidents.suggestsClosing(incident.id), true);
});
