import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { createDatabase } from '../../src/database.js';
import type { Event } from '../../src/events/event.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { overview } from '../../src/incidents/overview.js';
import { Scanner } from '../../src/jobs/scan.js';
import { reset, storeEvents } from './support.js';

let db: PrismaClient;
let next = 0;
const time = (clock: string) => new Date(`2026-12-01T${clock}Z`);
const minutes = (from: string, count: number) =>
  Array.from({ length: count }, (_, index) =>
    new Date(time(`${from}:00`).getTime() + index * 60_000)
      .toISOString()
      .replace('.000', ''),
  );
type Counts = [desired: number | null, running: number, ready: number];
const UP: Counts = [1, 1, 1];
const DOWN: Counts = [1, 0, 0];

/** Reports as the collector does: every event also moves its last sighting. */
async function report(
  kind: string,
  service: string,
  at: string[],
  data: object,
  source = 'collector',
  env = 'prod',
) {
  const events = at.map(
    (it) =>
      ({
        ...{ v: 1, id: `o-${next++}`, kind, service, env, at: it },
        data,
      }) as Event,
  );
  await storeEvents(db, events, { source });
  const { _max } = await db.event.aggregate({
    where: { sourceId: source },
    _max: { receivedAt: true },
  });
  await db.source.update({
    where: { id: source },
    data: { lastSeenAt: _max.receivedAt },
  });
}
const state = (
  service: string,
  at: string[],
  [desired, running, ready]: Counts,
  source?: string,
) =>
  report(
    'state',
    service,
    at,
    { desired, running, ready, reason: 'none', app: 'other' },
    source,
  );
const look = async (clock: string) => {
  const { services } = await overview(db, time(clock));
  return services.map(({ service, state, reason, rules }) =>
    [service, state, reason ?? rules.join()].filter(Boolean).join(' '),
  );
};

before(() => {
  db = createDatabase(process.env.DATABASE_URL ?? '');
});
after(() => db?.$disconnect());
beforeEach(async () => {
  await reset(db);
  const scopes = { env: 'prod', services: ['*'], kinds: ['state', 'disk'] };
  await db.source.createMany({
    data: ['collector', 'second'].map((id) => ({
      ...{ id, tokenHash: id, scopes },
    })),
  });
});

test('AT55 every service has one of four states, the worst first', async () => {
  const at = minutes('10:40', 5);
  await state('web', at, UP);
  await state('api', at, DOWN);
  await state('old', at, [0, 0, 0]);
  await state('job', at, [null, 0, 0]);
  await state('new', at.slice(-1), UP);
  assert.deepEqual(await look('10:45:30'), [
    'api broken R6',
    'job unknown desired_unknown',
    'new unknown few_samples',
    'old off',
    'web healthy',
  ]);
  const { services, windowEnd } = await overview(db, time('10:45:30'));
  assert.deepEqual(windowEnd, time('10:45:00'));
  assert.deepEqual(services[0], {
    env: 'prod',
    service: 'api',
    state: 'broken',
    reason: null,
    rules: ['R6'],
    notices: [],
    incidentId: null,
    ready: 0,
    desired: 1,
    lastSampleAt: time('10:44:00'),
  });
});

test('AT55 a minute counts only once senders had time to report it', async () => {
  await state('web', minutes('10:40', 5), UP);
  // At 10:46:10 the minute of 10:45 is not due yet, so nothing is missing.
  assert.deepEqual(await look('10:46:10'), ['web healthy']);
  assert.deepEqual(await look('10:46:30'), ['web unknown few_samples']);
});

test('AT55 without the collector everything becomes unknown and stays listed', async () => {
  const at = minutes('10:35', 10);
  await state('web', at, UP);
  await state('api', at, DOWN);
  await state('old', at, [0, 0, 0]);
  const unknown = ['api', 'old', 'web'].map(
    (name) => `${name} unknown source_silent`,
  );
  assert.deepEqual(await look('10:48:30'), unknown);
  // Also on the next day.
  const { services, collectors } = await overview(
    db,
    new Date('2026-12-02T12:00:00Z'),
  );
  assert.deepEqual(
    services.map(({ state }) => state),
    ['unknown', 'unknown', 'unknown'],
  );
  assert.deepEqual(collectors[0], {
    id: 'collector',
    env: 'prod',
    lastSeenAt: time('10:45:05'),
    silent: true,
  });
});

test('AT55 a service that was removed is unknown, and leaves after a day', async () => {
  const at = minutes('10:35', 10);
  await state('api', at, DOWN);
  // The only service is gone, but the collector still reports its disk.
  const disk = { mount: 'docker', freePct: 60 };
  await report('disk', 'host', minutes('10:35', 20), disk);
  assert.deepEqual(await look('10:55:30'), ['api unknown removed']);

  const later = minutes('10:35', 1).map((it) => it.replace('-01T', '-02T'));
  await report('disk', 'host', later, disk);
  const gone = await overview(db, new Date('2026-12-02T10:36:30Z'));
  assert.deepEqual(gone.services.length, 1);
  const last = later.map((it) => it.replace('10:35', '10:46'));
  await report('disk', 'host', last, disk);
  const after = await overview(db, new Date('2026-12-02T10:47:30Z'));
  assert.deepEqual(after.services, []);
  // It does not come back when the collector itself goes away.
  const silent = await overview(db, new Date('2026-12-02T11:47:30Z'));
  assert.deepEqual(silent.services, []);
});

test('AT55 one silent collector does not hide behind another', async () => {
  await state('web', minutes('10:35', 5), UP);
  await state('api', minutes('10:35', 10), UP, 'second');
  assert.deepEqual(await look('10:45:30'), [
    'web unknown source_silent',
    'api healthy',
  ]);
});

test('AT55 old samples that arrive late do not look like a removal', async () => {
  await state('web', minutes('10:20', 5), UP);
  await db.source.update({
    where: { id: 'collector' },
    data: { lastSeenAt: time('10:45:20') },
  });
  assert.deepEqual(await look('10:45:30'), ['web unknown source_silent']);
});

test('AT55 what sends no state is named apart, unless it is broken', async () => {
  const at = minutes('10:42', 3);
  await state('web', at, UP);
  await report('disk', 'host', at, { mount: 'docker', freePct: 60 });
  const { services, unwatched } = await overview(db, time('10:45:30'));
  assert.deepEqual(
    services.map(({ service }) => service),
    ['web'],
  );
  assert.deepEqual(unwatched, [{ env: 'prod', service: 'host' }]);

  await report('disk', 'full', at, { mount: 'docker', freePct: 5 });
  assert.deepEqual(await look('10:45:30'), ['full broken R4', 'web healthy']);
});

test('AT55 a service that left the collector is still shown when it is broken', async () => {
  await state('orders', minutes('10:35', 5), UP);
  const next = (clock: string, count: number) =>
    minutes(clock, count).map((it) => it.replace('-01T', '-03T'));
  await state('web', next('10:40', 5), UP);
  // Another source still reports it.
  await report('disk', 'orders', next('10:40', 5), {
    ...{ mount: 'docker', freePct: 5 },
  });
  const later = new Date('2026-12-03T10:45:30Z');
  const { services } = await overview(db, later);
  assert.deepEqual(
    services.map(({ service, state }) => `${service} ${state}`),
    ['orders broken', 'web healthy'],
  );
  await db.event.deleteMany({ where: { kind: 'disk' } });
  await report('disk', 'orders', next('10:40', 5), {
    ...{ mount: 'docker', freePct: 60 },
  });
  const calm = await overview(db, later);
  assert.deepEqual(calm.unwatched, [{ env: 'prod', service: 'orders' }]);
  assert.equal(calm.services.length, 1);
});

test('AT55 not ready is broken after the same time as in the rules', async () => {
  await state('api', minutes('10:39', 6), [1, 1, 0]);
  assert.deepEqual(await look('10:45:30'), ['api broken R7']);
});

test('AT55 a broken service links to its open incident', async () => {
  await state('api', minutes('10:40', 5), DOWN);
  await new Scanner(db, () => time('10:45:30')).scan();
  const { id } = await db.incident.findFirstOrThrow();
  const incident = async () =>
    (await overview(db, time('10:45:30'))).services[0]?.incidentId;
  assert.equal(await incident(), id);
  await db.incident.update({ where: { id }, data: { state: 'closed' } });
  assert.equal(await incident(), null);
});

test('AT76 AT77 what is about to go wrong stands beside a healthy service', async () => {
  const at = minutes('10:39', 6);
  await state('web', at, UP);
  const domain = {
    ...{ route: 'shop.example.com', tls: true, status: 200, failure: 'none' },
    ...{ backend: 'open', port: 3000, cert: 'valid' },
    certFrom: '2026-09-10T00:00:00Z',
    certTo: '2026-12-09T00:00:00Z',
  };
  await report('route', 'web', at, domain);
  const run = (day: string, status: string, service = 'pg') =>
    report('backup', service, [day], { backup: 'dump', status, dueHours: 26 });
  await run('2026-11-20T02:00:00Z', 'success');
  await run('2026-12-01T02:00:00Z', 'success', 'web');
  await run('2026-12-01T10:44:00Z', 'failed', 'web');
  const seen = await overview(db, time('10:45:30'));
  assert.deepEqual(
    seen.services.map(({ service, state, rules, notices }) => ({
      ...{ service, state, rules, notices },
    })),
    [
      {
        ...{ service: 'web', state: 'healthy', rules: [] },
        notices: ['R10', 'R11'],
      },
    ],
  );
  // One that only reports backups is no service nobody watches.
  assert.deepEqual(seen.unwatched, []);
  assert.deepEqual(seen.backups, [
    {
      ...{ env: 'prod', service: 'pg', backup: 'dump', state: 'late' },
      ...{ lastSuccessAt: '2026-11-20T02:00:00Z', lastFailureAt: null },
      dueAt: '2026-11-21T04:00:00Z',
    },
    {
      ...{ env: 'prod', service: 'web', backup: 'dump', state: 'failed' },
      lastSuccessAt: '2026-12-01T02:00:00Z',
      lastFailureAt: '2026-12-01T10:44:00Z',
      dueAt: '2026-12-02T04:00:00Z',
    },
  ]);
  assert.deepEqual(
    seen.certificates.map(({ route, cert, until }) => [route, cert, until]),
    [['shop.example.com', 'valid', '2026-12-09T00:00:00Z']],
  );
});

test('AT74 AT75 each disk has its estimate, and Docker its share', async () => {
  const at = minutes('04:00', 405);
  for (const [index, it] of at.entries()) {
    if (index % 5) continue;
    const freePct = Math.round((30 - index / 60) * 100) / 100;
    await report('disk', 'host', [it], { mount: 'docker', freePct });
  }
  await report('disk', 'host', at.slice(-1), { mount: 'data', freePct: 50 });
  const parts = { images: 5, containers: 6, volumes: 7, buildCache: 8 };
  await report('storage', 'host', ['2026-12-01T09:00:00Z'], parts);
  const last = { ...parts, images: 9 };
  await report('storage', 'host', ['2026-12-01T10:00:00Z'], last);
  const { disks } = await overview(db, time('10:45:30'));
  assert.deepEqual(
    disks.mounts.map(({ mount, freePct, full }) => [
      mount,
      freePct,
      full.state,
    ]),
    [
      ['data', 50, 'unknown'],
      ['docker', 23.33, 'filling'],
    ],
  );
  assert.deepEqual(disks.storage, [
    { env: 'prod', service: 'host', at: time('10:00:00'), ...last },
  ]);
  const { disks: old } = await overview(db, time('13:00:30'));
  assert.deepEqual(old.storage, []);
});

test('AT80 a database is shown with its connections, and nothing old', async () => {
  const use = (at: string, used: number, rejected: number | null = null) =>
    report('db', 'pg', [`2026-12-01T10:${at}:00Z`], {
      ...{ used, capacity: 97, rejected },
    });
  await use('43', 41);
  await use('44', 42);
  const { databases } = await overview(db, time('10:45:30'));
  assert.deepEqual(databases, [
    {
      ...{ env: 'prod', service: 'pg', at: time('10:44:00') },
      ...{ used: 42, capacity: 97, rejected: null },
    },
  ]);
  assert.deepEqual((await overview(db, time('10:55:30'))).databases, []);
});

test('AT81 services of one name on two servers stay apart', async () => {
  const at = minutes('10:40', 5);
  await state('web', at, UP);
  await report('disk', 'host', at, { mount: 'docker', freePct: 50 });
  const other = (kind: string, service: string, data: object) =>
    report(kind, service, at, data, 'second', 'prod-2');
  const down = { desired: 1, running: 0, ready: 0 };
  await other('state', 'web', { ...down, reason: 'none', app: 'other' });
  await other('disk', 'host', { mount: 'docker', freePct: 4 });
  const { services, disks } = await overview(db, time('10:45:30'));
  assert.deepEqual(
    services
      .filter(({ service }) => service === 'web')
      .map(({ env, state }) => [env, state]),
    [
      ['prod-2', 'broken'],
      ['prod', 'healthy'],
    ],
  );
  assert.deepEqual(
    disks.mounts.map(({ env, freePct }) => [env, freePct]),
    [
      ['prod', 50],
      ['prod-2', 4],
    ],
  );
});
