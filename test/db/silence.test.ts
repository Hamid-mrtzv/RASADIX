import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Logger } from '@nestjs/common';
import { createDatabase } from '../../src/database.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { telegram, webhook } from '../../src/jobs/destination.js';
import { Notifier } from '../../src/jobs/notify.js';
import { Watcher } from '../../src/jobs/silence.js';
import { reset } from './support.js';

const time = (clock: string) => new Date(`2026-12-01T${clock}Z`);
let db: PrismaClient;
let now: Date;
let sent: { url: string; key: string | null; body: Record<string, string> }[];
let answer = 200;

const watcher = (notifies = true) => new Watcher(db, () => now, notifies);
/** One round of a running app. */
const tick = (watch: Watcher, clock: string) => {
  now = time(clock);
  return watch.run();
};
const heard = (clock: string, id = 'collector') =>
  db.source.update({ where: { id }, data: { lastSeenAt: time(clock) } });
const silences = async () =>
  (await db.silence.findMany({ orderBy: { id: 'asc' } })).map(
    ({ sourceId, startedAt, endedAt }) =>
      [sourceId, startedAt, endedAt]
        .map((it) => (it instanceof Date ? it.toISOString().slice(11, 19) : it))
        .join(' '),
  );
const deliver = (to = webhook('https://hooks.test/s3cret')) =>
  new Notifier(
    db,
    () => now,
    to,
    async (url, init) => {
      sent.push({
        url: String(url),
        key: new Headers(init?.headers).get('idempotency-key'),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(null, { status: answer });
    },
  ).run();

before(() => {
  Logger.overrideLogger(false);
  db = createDatabase(process.env.DATABASE_URL ?? '');
});
after(() => db?.$disconnect());
beforeEach(async () => {
  await reset(db);
  sent = [];
  answer = 200;
  const add = (id: string, services: string[], disabledAt?: Date) =>
    db.source.create({
      data: {
        ...{ id, tokenHash: id, disabledAt: disabledAt ?? null },
        scopes: { env: 'prod', services, kinds: ['state'] },
        lastSeenAt: time('10:00:00'),
      },
    });
  await add('collector', ['*']);
  // Neither of these is a collector that should report.
  await add('files', ['orders']);
  await add('retired', ['*'], time('10:00:00'));
});

test('AT60 three minutes of silence are recorded and announced once', async () => {
  const watch = watcher();
  await tick(watch, '09:59:30');
  await tick(watch, '10:02:59');
  assert.deepEqual(await silences(), []);
  await tick(watch, '10:03:00');
  await tick(watch, '10:03:30');
  await tick(watch, '11:00:00');
  assert.deepEqual(await silences(), ['collector 10:00:00 ']);
  await deliver();
  await deliver();
  assert.equal(sent.length, 1);
  const { id } = await db.silence.findFirstOrThrow();
  assert.deepEqual(
    [sent[0]?.key, sent[0]?.body],
    [
      `silence:${id}`,
      {
        key: `silence:${id}`,
        source: 'collector',
        env: 'prod',
        silentSince: '2026-12-01T10:00:00.000Z',
      },
    ],
  );
});

test('AT60 the return is recorded, and the next silence is a new one', async () => {
  const watch = watcher();
  await tick(watch, '09:59:30');
  await tick(watch, '10:03:00');
  await deliver();
  await heard('10:20:10');
  await tick(watch, '10:20:30');
  assert.deepEqual(await silences(), ['collector 10:00:00 10:20:10']);
  await tick(watch, '10:23:30');
  assert.deepEqual(await silences(), [
    'collector 10:00:00 10:20:10',
    'collector 10:20:10 ',
  ]);
  await deliver();
  assert.equal(sent.length, 2);
});

test('AT60 the silence of the app itself is not blamed on the collector', async () => {
  // The app was down for an hour. The collector needs time to deliver again.
  const watch = watcher();
  await tick(watch, '11:00:00');
  await tick(watch, '11:02:59');
  assert.deepEqual(await silences(), []);
  await tick(watch, '11:03:00');
  assert.deepEqual(await silences(), ['collector 10:00:00 ']);
});

test('AT60 after a failed round the three minutes start again', async () => {
  let down = false;
  const flaky = new Proxy(db, {
    get: (target, name) => {
      if (down) throw new Error('down');
      return Reflect.get(target, name);
    },
  });
  const watch = new Watcher(flaky, () => now, true);
  await tick(watch, '09:59:30');
  down = true;
  await assert.rejects(tick(watch, '10:02:00'));
  down = false;
  // Nobody could deliver while the database was away.
  await tick(watch, '10:06:00');
  await tick(watch, '10:08:59');
  assert.deepEqual(await silences(), []);
  await tick(watch, '10:09:00');
  assert.equal((await silences()).length, 1);
});

test('AT60 a silence is recorded even when nothing is announced', async () => {
  const watch = watcher(false);
  await tick(watch, '09:59:30');
  await tick(watch, '10:03:00');
  assert.equal((await silences()).length, 1);
  assert.equal(await db.notification.count(), 0);
});

test('AT60 a silence that is over is not announced late', async () => {
  const watch = watcher();
  await tick(watch, '09:59:30');
  await tick(watch, '10:03:00');
  answer = 503;
  await deliver();
  await heard('10:03:10');
  await tick(watch, '10:03:30');
  answer = 200;
  await deliver();
  assert.equal(sent.length, 1);
  assert.equal((await db.notification.findFirst())?.state, 'cancelled');
});

test('AT60 disabling a silent collector ends its silence and its message', async () => {
  const watch = watcher();
  await tick(watch, '09:59:30');
  await tick(watch, '10:03:00');
  await db.source.update({
    where: { id: 'collector' },
    data: { disabledAt: time('10:03:10') },
  });
  await tick(watch, '10:03:30');
  assert.deepEqual(await silences(), ['collector 10:00:00 10:03:10']);
  await deliver();
  assert.equal(sent.length, 0);
  await tick(watch, '11:00:00');
  assert.equal((await silences()).length, 1);
});

test('AT60 Telegram gets the silence as text', async () => {
  const watch = watcher();
  await tick(watch, '09:59:30');
  await tick(watch, '10:03:00');
  await deliver(telegram({ token: '1:made-up', chat: '42' }));
  const { text = '' } = sent[0]?.body ?? {};
  assert.match(text, /collector.*prod.*ساکت/);
  assert.ok(text.includes('نامعلوم'));
  assert.doesNotMatch(text, /undefined|Invalid/);
});

test('AT60 a collector that never reported has no silence to announce', async () => {
  await db.source.update({
    where: { id: 'collector' },
    data: { lastSeenAt: null },
  });
  const watch = watcher();
  await tick(watch, '10:00:00');
  await tick(watch, '11:00:00');
  assert.deepEqual(await silences(), []);
});
