import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Logger } from '@nestjs/common';
import { createDatabase } from '../../src/database.js';
import type { Event } from '../../src/events/event.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { Cleaner } from '../../src/jobs/clean.js';
import { Scanner } from '../../src/jobs/scan.js';
import { replayEvents, reset, storeEvents } from './support.js';

let db: PrismaClient;
const opened = new Date('2026-12-01T10:45:30Z');
const DAY = 86_400_000;
const keep = { events: 7, incidents: 30, audits: 90 };
/** Runs the cleanup so many days, and a second, after the incident. */
const clean = (days: number, batch = 2) =>
  new Cleaner(
    db,
    () => new Date(opened.getTime() + days * DAY + 1000),
    keep,
    batch,
  ).run();
const counts = async () => ({
  events: await db.event.count(),
  incidents: await db.incident.count(),
  findings: await db.finding.count(),
  evidence: await db.evidence.count(),
  audits: await db.audit.count(),
  notifications: await db.notification.count(),
  explanations: await db.explanation.count(),
});

before(() => {
  db = createDatabase(process.env.DATABASE_URL ?? '');
  Logger.overrideLogger(false);
});
after(() => db?.$disconnect());
beforeEach(async () => {
  await reset(db);
  await storeEvents(db, replayEvents('C01', 'orders'), { received: opened });
  await new Scanner(db, () => opened, true, true).scan();
});
const close = () =>
  db.incident.updateMany({ data: { state: 'closed', closedAt: opened } });

test('AT34 events go after 7 days, and their evidence stays', async () => {
  const before = await counts();
  assert.ok(before.events > 2 && before.evidence > 2);
  await clean(6.9);
  assert.deepEqual(await counts(), before);
  await clean(7);
  assert.deepEqual(await counts(), { ...before, events: 0 });
  const [evidence] = await db.evidence.findMany();
  assert.equal(evidence?.eventPk, null);
  assert.ok(Object(evidence?.snapshot).data);
});

test('AT34 a closed incident goes after 30 days, its audit trail after 90', async () => {
  await close();
  await clean(29.9);
  assert.equal((await counts()).incidents, 1);
  await clean(30);
  assert.deepEqual(await counts(), {
    events: 0,
    incidents: 0,
    findings: 0,
    evidence: 0,
    audits: 1,
    notifications: 0,
    explanations: 0,
  });
  await clean(90);
  assert.equal((await counts()).audits, 0);
});

test('AT34 an open incident is never deleted', async () => {
  await clean(365);
  const { incidents, findings, evidence } = await counts();
  assert.ok(incidents === 1 && findings > 0 && evidence > 0);
});

test('AT34 recent rows survive beside old ones', async () => {
  await storeEvents(db, replayEvents('C03', 'billing'), {
    received: new Date(opened.getTime() + 5 * DAY),
  });
  const old = await db.event.count({ where: { service: 'orders' } });
  const all = await db.event.count();
  await clean(8, 1000);
  assert.ok(old > 0 && all > old);
  assert.equal(await db.event.count(), all - old);
});

test('AT60 a silence that ended goes after 90 days, with its message', async () => {
  const silence = (days: number, over: boolean) => {
    const startedAt = new Date(opened.getTime() + days * DAY);
    return db.silence.create({
      data: {
        sourceId: 'test',
        startedAt,
        endedAt: over ? startedAt : null,
        notification: {
          create: { payload: {}, createdAt: startedAt, dueAt: startedAt },
        },
      },
    });
  };
  await silence(0, true);
  const recent = await silence(5, true);
  const open = await silence(0, false);
  await clean(89);
  assert.equal(await db.silence.count(), 3);
  await clean(91);
  const left = await db.silence.findMany({ orderBy: { id: 'asc' } });
  assert.deepEqual(
    left.map(({ id }) => id),
    [recent.id, open.id],
  );
  assert.equal(
    await db.notification.count({ where: { silenceId: { not: null } } }),
    2,
  );
});

test('expired sessions go, others stay', async () => {
  const user = await db.user.create({
    data: { login: 'cleaned', passwordHash: 'x', role: 'viewer' },
  });
  for (const days of [0, 2]) {
    await db.session.create({
      data: {
        tokenHash: `clean-${days}`,
        userId: user.id,
        expiresAt: new Date(opened.getTime() + days * DAY),
      },
    });
  }
  await clean(1);
  assert.deepEqual(
    (await db.session.findMany()).map(({ tokenHash }) => tokenHash),
    ['clean-2'],
  );
  await db.user.delete({ where: { id: user.id } });
});

test('AT77 the last runs of a backup stay, and a retired one leaves', async () => {
  await db.event.deleteMany();
  const run = async (backup: string, day: number, status: string) => {
    const at = new Date(opened.getTime() + day * DAY);
    const id = `${backup}-${day}${status === 'retired' ? '-end' : ''}`;
    await storeEvents(
      db,
      [
        {
          ...{ v: 1, id, kind: 'backup', service: 'pg', env: 'stage' },
          at: at.toISOString(),
          data: { backup, status, dueHours: 800 },
        } as Event,
      ],
      { received: at },
    );
  };
  const left = async () =>
    (await db.event.findMany({ orderBy: { externalId: 'asc' } })).map(
      ({ externalId }) => externalId,
    );
  await run('dump', 0, 'success');
  await run('dump', 1, 'success');
  await run('dump', 2, 'failed');
  await run('gone', 0, 'success');
  await run('gone', 1, 'retired');
  // Both in the same second.
  await run('once', 1, 'success');
  await run('once', 1, 'retired');
  await clean(5);
  assert.equal((await left()).length, 7);
  await clean(60, 1);
  assert.deepEqual(await left(), ['dump-1', 'dump-2']);
});
