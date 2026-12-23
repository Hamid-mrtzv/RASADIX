import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, beforeEach, test } from 'node:test';
import { Logger } from '@nestjs/common';
import { createDatabase } from '../../src/database.js';
import type { Event } from '../../src/events/event.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { Incidents } from '../../src/incidents/incidents.js';
import { telegram, webhook } from '../../src/jobs/destination.js';
import { Notifier } from '../../src/jobs/notify.js';
import { Scanner } from '../../src/jobs/scan.js';
import { replayEvents, reset, storeEvents } from './support.js';

const logs: string[] = [];
let db: PrismaClient;
let now: Date;
let received: { key: string | undefined; body: string }[] = [];
let paths: string[] = [];
let answer: RequestListener;
let url: string;

/** The test destination: a real HTTP server on this machine. */
const receiver = createServer(async (request, response) => {
  let body = '';
  for await (const part of request) body += part;
  paths.push(request.url ?? '');
  received.push({ key: request.headers['idempotency-key'] as string, body });
  answer(request, response);
});
const status =
  (code: number): RequestListener =>
  (_, response) => {
    response.writeHead(code, { location: '/elsewhere' }).end('CANARY');
  };

const later = (seconds: number) => {
  now = new Date(now.getTime() + seconds * 1000);
};
const scan = (notifies = true) =>
  new Scanner(db, () => now, false, notifies).scan();
const notifier = (address = url, deadline?: number) =>
  new Notifier(
    db,
    () => now,
    address ? webhook(address) : null,
    fetch,
    deadline,
  );
const rows = () => db.notification.findMany({ orderBy: { id: 'asc' } });
const open = async (name = 'C01') => {
  await storeEvents(db, replayEvents(name, 'orders'));
  now = new Date('2026-12-01T10:45:30Z');
  await scan();
  return db.incident.findFirstOrThrow();
};

before(async () => {
  db = createDatabase(process.env.DATABASE_URL ?? '');
  const record = (...parts: unknown[]) => {
    logs.push(parts.map(String).join(' '));
  };
  Logger.overrideLogger({ log: record, warn: record, error: record });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  const { port } = receiver.address() as AddressInfo;
  url = `http://127.0.0.1:${port}/s3cret-path`;
});
after(async () => {
  receiver.closeAllConnections();
  receiver.close();
  await db?.$disconnect();
});
beforeEach(async () => {
  logs.length = 0;
  received = [];
  paths = [];
  answer = status(204);
  await reset(db);
});

test('AT32 a new incident is announced once, with names and codes only', async () => {
  const { id } = await open();
  await notifier().run();
  await notifier().run();
  assert.equal(received.length, 1);
  assert.equal(received[0]?.key, `${id}:1`);
  assert.deepEqual(JSON.parse(received[0]?.body ?? ''), {
    key: `${id}:1`,
    incident: id,
    env: 'stage',
    service: 'orders',
    severity: 'critical',
    rules: ['R1', 'R5'],
    windowEnd: '2026-12-01T10:45:00.000Z',
  });
  const [row] = await rows();
  assert.deepEqual([row?.state, row?.attempts], ['sent', 1]);
});

test('AT32 only a new or newly critical incident is announced', async () => {
  const disk = (time: string): Event => ({
    v: 1,
    id: `disk-${time}`,
    kind: 'disk',
    service: 'orders',
    env: 'stage',
    at: `2026-12-01T${time}:00Z`,
    data: { mount: 'canary-mount', freePct: 5 },
  });
  await storeEvents(db, ['10:32', '10:33', '10:34'].map(disk));
  now = new Date('2026-12-01T10:35:30Z');
  await scan();
  assert.equal((await rows()).length, 1);
  // The same problem again, then a second one that makes it critical.
  await storeEvents(db, ['10:35', '10:36'].map(disk));
  later(60);
  await scan();
  assert.equal((await rows()).length, 1);
  await storeEvents(db, replayEvents('C01', 'orders'));
  now = new Date('2026-12-01T10:45:30Z');
  await scan();
  assert.equal(await db.incident.count(), 1);
  await notifier().run();
  const severities = received.map(({ body }) => JSON.parse(body).severity);
  assert.deepEqual(severities, ['warning', 'critical']);
  assert.ok(!received.some(({ body }) => /canary|rel-v2/.test(body)));
});

test('AT32 a failure is retried after 30, 120 and 600 seconds, then shown', async () => {
  const { id } = await open();
  answer = status(503);
  for (const [attempt, wait] of [30, 120, 600].entries()) {
    await notifier().run();
    assert.equal(received.length, attempt + 1);
    later(wait - 1);
    await notifier().run();
    assert.equal(received.length, attempt + 1);
    const [row] = await rows();
    assert.deepEqual([row?.state, row?.error], ['queued', 'http_503']);
    later(1);
  }
  await notifier().run();
  later(3600);
  await notifier().run();
  assert.equal(received.length, 4);
  // The receiver can drop repeats: the key and the content never change.
  assert.equal(new Set(received.map((it) => JSON.stringify(it))).size, 1);
  const [row] = await rows();
  assert.deepEqual([row?.state, row?.attempts], ['failed', 4]);
  assert.match(logs.join('\n'), new RegExp(`${id}: not notified`));
  assert.doesNotMatch(logs.join('\n'), /s3cret|CANARY/);
});

test('AT32 a retry succeeds when the destination is back', async () => {
  await open();
  await notifier('http://127.0.0.1:1/s3cret-path').run();
  assert.equal((await rows())[0]?.error, 'unreachable');
  later(30);
  await notifier().run();
  const [row] = await rows();
  assert.deepEqual([row?.state, row?.attempts, row?.error], ['sent', 2, null]);
});

test('AT32 a refusal or a redirect is final', async () => {
  for (const code of [400, 404, 302]) {
    await reset(db);
    received = [];
    await open();
    answer = status(code);
    await notifier().run();
    later(3600);
    await notifier().run();
    assert.equal(received.length, 1);
    const [row] = await rows();
    assert.deepEqual([row?.state, row?.error], ['failed', `http_${code}`]);
  }
});

test('AT32 a silent destination is given up at the deadline', async () => {
  await open();
  answer = () => {};
  await notifier(url, 100).run();
  assert.equal((await rows())[0]?.error, 'timeout');
});

test('AT32 an attempt whose process died is repeated with the same key', async () => {
  await open();
  await db.notification.updateMany({
    data: { state: 'running', attempts: 1, dueAt: new Date(+now + 60_000) },
  });
  await notifier().run();
  assert.equal(received.length, 0);
  later(60);
  await notifier().run();
  const [row] = await rows();
  assert.deepEqual([row?.state, row?.attempts], ['sent', 2]);
  await db.notification.updateMany({
    data: { state: 'running', attempts: 4, dueAt: now },
  });
  await notifier().run();
  assert.equal(received.length, 1);
  assert.equal((await rows())[0]?.error, 'interrupted');
});

test('AT32 several workers never send one message at the same time', async () => {
  for (const service of ['a', 'b', 'c', 'd']) {
    await storeEvents(db, replayEvents('C01', service));
  }
  now = new Date('2026-12-01T10:45:30Z');
  await scan();
  await Promise.all([notifier().run(), notifier().run(), notifier().run()]);
  assert.equal(received.length, 4);
  assert.equal(new Set(received.map(({ key }) => key)).size, 4);
});

test('AT32 a closed incident is not announced late', async () => {
  const { id } = await open();
  await new Incidents(db, () => now).close(id, 1, 'fixed', 'sara');
  await notifier().run();
  assert.equal(received.length, 0);
  assert.equal((await rows())[0]?.state, 'cancelled');
});

test('AT32 switched off, nothing is queued and what waits is cancelled', async () => {
  await open();
  await notifier('').run();
  assert.equal((await rows())[0]?.state, 'cancelled');
  await reset(db);
  await storeEvents(db, replayEvents('C01', 'orders'));
  await scan(false);
  assert.equal(await db.incident.count(), 1);
  assert.equal((await rows()).length, 0);
});

test('stopping the app ends an open delivery, and it is tried again', async () => {
  await open();
  const asked = Promise.withResolvers<void>();
  answer = () => asked.resolve();
  const worker = notifier();
  const running = worker.run();
  await asked.promise;
  worker.stop();
  await running;
  const [row] = await rows();
  assert.deepEqual([row?.state, row?.error], ['queued', 'interrupted']);
});

test('stopping the app never uses up the last attempt', async () => {
  await open();
  await db.notification.updateMany({ data: { attempts: 3 } });
  const asked = Promise.withResolvers<void>();
  answer = () => asked.resolve();
  const worker = notifier();
  const running = worker.run();
  await asked.promise;
  worker.stop();
  await running;
  assert.equal((await rows())[0]?.state, 'queued');
  answer = status(204);
  await notifier().run();
  assert.equal((await rows())[0]?.state, 'sent');
});

const TOKEN = '123456:made-up_canary';
const HOST = 'https://api.telegram.org';
/** Telegram itself is never called: the double gets what would have left. */
const bot = (reach = true) =>
  new Notifier(
    db,
    () => now,
    telegram({ token: TOKEN, chat: '-10042' }),
    (address, init) => {
      const asked = String(address);
      assert.ok(asked.startsWith(`${HOST}/`), 'another host was asked');
      const there = reach ? new URL(url).origin : 'http://127.0.0.1:1';
      return fetch(asked.replace(HOST, there), init);
    },
  );
/** The shape the Bot API documents for errors. */
const refusal =
  (code: number, parameters = {}): RequestListener =>
  (_, response) => {
    const description = `CANARY ${TOKEN}`;
    response.writeHead(code, { 'content-type': 'application/json' }).end(
      JSON.stringify({
        ok: false,
        error_code: code,
        description,
        parameters,
      }),
    );
  };

test('AT59 a new incident reaches the Telegram chat as readable text', async () => {
  await open();
  await bot().run();
  await bot().run();
  assert.deepEqual(paths, [`/bot${TOKEN}/sendMessage`]);
  const { chat_id, text, ...others } = JSON.parse(received[0]?.body ?? '');
  assert.equal(chat_id, '-10042');
  // Without a parse mode, a name can never become markup.
  assert.deepEqual(others, {});
  assert.match(text, /^بحرانی: .*orders.*stage/);
  assert.ok(text.includes('فشار ظرفیت اتصال بانک'));
  assert.ok(text.includes('افزایش خطا پس از انتشار'));
  assert.doesNotMatch(text, /R1|rel-v2|undefined/);
  assert.equal((await rows())[0]?.state, 'sent');
});

test('AT59 after a 429 nothing is sent until the time Telegram asked for', async () => {
  await storeEvents(db, replayEvents('C01', 'billing'));
  await open();
  assert.equal((await rows()).length, 2);
  const worker = bot();
  answer = refusal(429, { retry_after: 300 });
  await worker.run();
  // The other message waits as well: the limit is on the bot, not on the text.
  assert.equal(received.length, 1);
  later(299);
  await worker.run();
  assert.equal(received.length, 1);
  // The refused message remembers it, even if the app starts again.
  assert.deepEqual(
    (await rows()).map(({ dueAt }) => dueAt.getTime() - now.getTime()),
    [1000, -299_000],
  );
  answer = status(200);
  later(1);
  await worker.run();
  assert.equal(received.length, 3);
  assert.ok((await rows()).every(({ state }) => state === 'sent'));
});

test('AT59 a short or missing waiting time never shortens the usual one', async () => {
  for (const parameters of [
    { retry_after: 3 },
    {},
    { retry_after: 'CANARY' },
  ]) {
    await reset(db);
    received = [];
    await open();
    const worker = bot();
    answer = refusal(429, parameters);
    await worker.run();
    later(29);
    await worker.run();
    assert.equal(received.length, 1);
    later(1);
    await worker.run();
    assert.equal(received.length, 2);
  }
});

test('AT59 the token is in no log, row or error, whatever goes wrong', async () => {
  for (const [name, given, reach] of [
    ['http_401', refusal(401), true],
    ['http_400', refusal(400), true],
    ['http_500', refusal(500), true],
    ['http_429', refusal(429, { retry_after: 1 }), true],
    ['http_302', status(302), true],
    ['unreachable', status(200), false],
  ] as const) {
    await reset(db);
    await open();
    answer = given;
    for (let attempt = 0; attempt < 4; attempt++) {
      await bot(reach).run();
      later(3600);
    }
    const [row] = await rows();
    assert.deepEqual([row?.state, row?.error], ['failed', name]);
    const kept = JSON.stringify(row, (_, value) =>
      typeof value === 'bigint' ? String(value) : value,
    );
    assert.doesNotMatch(kept + logs.join(), /made-up|CANARY/);
  }
  assert.match(logs.join(), /not notified/);
});
