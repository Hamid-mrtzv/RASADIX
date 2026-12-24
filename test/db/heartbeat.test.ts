import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, afterEach, beforeEach, test } from 'node:test';
import { Logger } from '@nestjs/common';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/database.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { Heartbeat } from '../../src/jobs/heartbeat.js';
import { Scanner, ScanSchedule } from '../../src/jobs/scan.js';
import { replayEvents, reset, storeEvents } from './support.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const db = createDatabase(databaseUrl);
const now = new Date('2026-12-01T10:45:30Z');
const logs: string[] = [];
let requests: { request: IncomingMessage; body: string }[];
/** What the service outside answers. Null means never. */
let answer: number | null;

const outside = createServer(async (request, response) => {
  let body = '';
  for await (const part of request) body += part;
  requests.push({ request, body });
  if (answer) response.writeHead(answer).end();
});
outside.listen(0, '127.0.0.1');
await once(outside, 'listening');
const { port } = outside.address() as AddressInfo;
const url = `http://127.0.0.1:${port}/s3cret`;

const log = (message: unknown) => logs.push(String(message));
Logger.overrideLogger({
  log: (message, context) => context === 'Heartbeat' && log(message),
  warn: log,
  error: log,
});

const events = (service: string) =>
  replayEvents('C01', service, Date.parse('2026-12-01T10:45:00Z'));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (met: () => boolean) => {
  for (let i = 0; i < 400 && !met(); i++) await pause(50);
  assert.ok(met());
};
/** The first round of a started app, what arrives after it, and its shutdown. */
const round = async (from: PrismaClient, expected: number) => {
  const scanner = new Scanner(from, () => now);
  const scan = scanner.scan.bind(scanner);
  let done = false;
  scanner.scan = () =>
    scan().finally(() => {
      done = true;
    });
  const schedule = new ScanSchedule(scanner, new Heartbeat(url));
  schedule.onApplicationBootstrap();
  await until(() => done);
  if (expected) await until(() => requests.length > 0);
  else await pause(300);
  await schedule.onModuleDestroy();
  assert.equal(requests.length, expected);
};

/** The database, but the scan of one service fails. */
const failing = (service: string) =>
  db.$extends({
    query: {
      scan: {
        findUnique: ({ args, query }) => {
          if (args.where.env_service?.service === service) {
            throw new Error('broken');
          }
          return query(args);
        },
      },
    },
  }) as unknown as PrismaClient;

beforeEach(async () => {
  await reset(db);
  requests = [];
  answer = 200;
  logs.length = 0;
});
afterEach(() => {
  // The address may hold a secret.
  assert.doesNotMatch(logs.join('\n'), /s3cret|127\.0\.0\.1/);
});
after(async () => {
  outside.closeAllConnections();
  outside.close();
  await db.$disconnect();
});

test('AT85 a complete round sends one empty request', async () => {
  await storeEvents(db, events('orders'));
  await round(db, 1);
  assert.equal(await db.scan.count(), 1);
  const [{ request, body } = { request: undefined, body: null }] = requests;
  assert.deepEqual(
    [request?.method, request?.url, body],
    ['GET', '/s3cret', ''],
  );
  assert.doesNotMatch(JSON.stringify(request?.rawHeaders), /orders|rasadix/i);
});

test('AT86 one service that cannot be checked holds the heartbeat back', async () => {
  await storeEvents(db, events('orders'));
  await storeEvents(db, events('shop'));
  await round(failing('orders'), 0);
  assert.equal(await db.scan.count(), 1);
  await round(db, 1);
});

test('AT86 a clock that went back checks nothing, so nothing is sent', async () => {
  await storeEvents(db, events('orders'));
  const watermark = new Date('2026-12-01T11:45:00Z');
  await db.scan.create({
    data: { env: 'stage', service: 'orders', watermark },
  });
  await round(db, 0);
});

test('AT86 no database, no heartbeat', async () => {
  const gone = createDatabase('postgresql://a:b@127.0.0.1:1/none');
  await round(gone, 0);
  await gone.$disconnect();
});

test('AT86 a round that was cut short sends nothing', async () => {
  await storeEvents(db, events('orders'));
  const heartbeat = new Heartbeat(url);
  const schedule = new ScanSchedule(new Scanner(db, () => now), heartbeat);
  schedule.onApplicationBootstrap();
  await schedule.onModuleDestroy();
  assert.equal(requests.length, 0);
});

test('AT87 a service outside that never answers delays neither scan nor shutdown', async (t) => {
  answer = null;
  // The next round is always 50 milliseconds away.
  t.mock.method(Date, 'now', () => Date.parse('2026-12-01T10:45:29.950Z'));
  let scans = 0;
  const scanner = new Scanner(db, () => now);
  const scan = scanner.scan.bind(scanner);
  scanner.scan = () => {
    scans++;
    return scan();
  };
  const heartbeat = new Heartbeat(url);
  const beat = heartbeat.beat.bind(heartbeat);
  let first: Promise<void> | undefined;
  heartbeat.beat = () => {
    const sent = beat();
    first ??= sent;
    return sent;
  };
  const schedule = new ScanSchedule(scanner, heartbeat);
  schedule.onApplicationBootstrap();
  await until(() => scans > 2 && requests.length > 0);
  const started = performance.now();
  await schedule.onModuleDestroy();
  // Shutdown ends the open request, and no second one was sent beside it.
  await first;
  assert.equal(requests.length, 1);
  assert.ok(performance.now() - started < 1000);
});

test('AT87 AT88 a refusal is logged once, and so is the return', async () => {
  const heartbeat = new Heartbeat(url, 100);
  for (const next of [500, 500, null, 302, 200, 200]) {
    answer = next;
    await heartbeat.beat();
  }
  assert.equal(requests.length, 6);
  assert.deepEqual(logs, [
    'The heartbeat did not arrive: http_500',
    'The heartbeat arrives again',
  ]);
  outside.closeAllConnections();
  await new Heartbeat('http://127.0.0.1:1/s3cret').beat();
  assert.equal(logs.at(-1), 'The heartbeat did not arrive: unreachable');
});

for (const detection of [true, false]) {
  test(`AT85 AT86 the app with detection ${detection ? 'on' : 'off'}`, async () => {
    const app = await createApp({
      port: 0,
      databaseUrl,
      detection,
      model: { mode: 'off', apiKey: '', perDay: 20 },
      notifyUrl: '',
      heartbeatUrl: url,
      telegram: null,
      keep: { events: 7, incidents: 30, audits: 90 },
    });
    await app.init();
    if (detection) await until(() => requests.length === 1);
    else await pause(1000);
    await app.close();
    assert.equal(requests.length, detection ? 1 : 0);
  });
}
