import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { type INestApplication, Logger } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/database.js';
import { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  addSource,
  disableSource,
  rotateToken,
} from '../../src/sources/sources.js';

const CANARY = 'TEST_CANARY_NEVER_STORE';
const databaseUrl = process.env.DATABASE_URL ?? '';
const logs: string[] = [];
let now: Date;
let db: PrismaClient;
let app: INestApplication;
let url: string;
let token: string;

const proxy = {
  v: 1,
  id: 'px-1044',
  kind: 'proxy',
  service: 'orders',
  env: 'stage',
  at: '2026-12-01T10:44:00Z',
  data: { total: 100, errors: 22, upstream5xx: 18, gatewayNoOrigin: 4 },
};
const samples = [
  proxy,
  {
    ...proxy,
    id: 'b',
    kind: 'db',
    data: { used: 9, capacity: 10, rejected: 0 },
  },
  { ...proxy, id: 'c', kind: 'disk', data: { mount: 'root', freePct: 7.5 } },
  {
    ...proxy,
    id: 'd',
    kind: 'exit',
    data: { workload: 'api', exitCode: 137, planned: null },
  },
  {
    ...proxy,
    id: 'f',
    kind: 'route',
    data: {
      ...{ route: 'a.example.com', tls: true, status: 502, failure: 'none' },
      ...{ backend: 'refused', port: 3000 },
    },
  },
  {
    ...proxy,
    id: 'e',
    kind: 'deploy',
    data: { release: 'r-1', status: 'success' },
  },
];
const allKinds = {
  env: 'stage',
  services: ['orders'],
  kinds: ['proxy', 'db', 'exit', 'disk', 'deploy', 'route'],
};

const sendRaw = (body: string, bearer = token) =>
  fetch(`${url}/v1/events`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${bearer}`,
    },
    body,
  });
async function send(body: unknown, bearer = token) {
  const response = await sendRaw(JSON.stringify(body), bearer);
  const { status, headers } = response;
  return { status, headers, body: await response.json() };
}
async function expectError(
  sent: ReturnType<typeof send>,
  status: number,
  error: string,
) {
  const result = await sent;
  assert.deepEqual([result.status, result.body.error], [status, error]);
  assert.match(result.body.requestId, /^[0-9a-f-]{36}$/);
  return result;
}

before(async () => {
  db = createDatabase(databaseUrl);
  const record = (...parts: unknown[]) => {
    logs.push(parts.map(String).join(' '));
  };
  Logger.overrideLogger({
    log: record,
    warn: record,
    error: record,
    fatal: record,
  });
  app = await createApp(
    {
      port: 0,
      databaseUrl,
      detection: false,
      model: { mode: 'off', apiKey: '', perDay: 20 },
      notifyUrl: '',
      heartbeatUrl: '',
      telegram: null,
      keep: { events: 7, incidents: 30, audits: 90 },
    },
    () => now,
  );
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});
after(async () => {
  await app?.close();
  await db?.$disconnect();
});
beforeEach(async () => {
  // A minute later than the sample, and a fresh source with a full rate limit.
  now = new Date('2026-12-01T10:45:10Z');
  await db.event.deleteMany();
  await db.source.deleteMany();
  token = await addSource(db, `s-${crypto.randomUUID()}`, allKinds);
});

test('AT07 a token only works for its own services, environment and kinds', async () => {
  const other = await addSource(db, 'billing-proxy', {
    env: 'stage',
    services: ['billing'],
    kinds: ['proxy'],
  });
  await expectError(send(proxy, other), 403, 'out_of_scope');
  const billing = { ...proxy, service: 'billing' };
  await expectError(
    send({ ...billing, env: 'prod' }, other),
    403,
    'out_of_scope',
  );
  await expectError(
    send({ ...samples[1], service: 'billing' }, other),
    403,
    'out_of_scope',
  );
  assert.equal((await send(billing, other)).status, 202);
  assert.equal(await db.event.count(), 1);
});

const running = { desired: 1, running: 1, ready: 1, reason: 'none' };
const state = {
  ...{ v: 1, id: 'st-1', kind: 'state', service: 'shop-api', env: 'stage' },
  at: '2026-12-01T10:44:00Z',
  data: { ...running, app: 'other' },
};
const everything = {
  env: 'stage',
  services: ['*'],
  kinds: ['state', 'exit', 'disk'],
};

test('AT51 a discovering source needs no names, and stays in its scope', async () => {
  const collector = await addSource(db, 'collector', everything);
  assert.equal((await send(state, collector)).status, 202);
  for (const change of [{ env: 'prod' }, samples[0], samples[4]]) {
    const outside = { ...state, ...change, id: 'x' };
    await expectError(send(outside, collector), 403, 'out_of_scope');
  }
  for (const wrong of [
    { ...everything, kinds: ['state', 'proxy'] },
    { ...everything, services: ['*', 'orders'] },
  ]) {
    await assert.rejects(addSource(db, 'wrong', wrong));
  }
});

test('AT51 the 201st service is refused, and the known ones go on', async () => {
  const collector = await addSource(db, 'collector-many', everything);
  const report = async (service: string, minute = 44) => {
    now = new Date(now.getTime() + 100);
    const at = `2026-12-01T10:${minute}:00Z`;
    const id = `${service}-${minute}`;
    return send({ ...state, id, service, at }, collector);
  };
  for (let i = 0; i < 200; i++) {
    assert.equal((await report(`s${i}`)).status, 202);
  }
  await expectError(report('s200'), 403, 'too_many_services');
  assert.equal((await report('s0', 45)).status, 202);
  assert.equal(await db.event.count(), 201);
});

test('AT07 unknown, rotated and disabled tokens are refused', async () => {
  await expectError(send(proxy, 'wrong'), 401, 'unauthorized');
  const anonymous = await fetch(`${url}/v1/events`, { method: 'POST' });
  assert.equal(anonymous.status, 401);

  const old = await addSource(db, 'rotating', allKinds);
  const fresh = await rotateToken(db, 'rotating');
  await expectError(send(proxy, old), 401, 'unauthorized');
  assert.equal((await send(proxy, fresh)).status, 202);
  await disableSource(db, 'rotating');
  await expectError(send(proxy, fresh), 401, 'unauthorized');
});

test('AT08 every kind of event is stored and the source is marked as seen', async () => {
  for (const sample of samples) {
    const { status, body } = await send(sample);
    assert.deepEqual(
      [status, body],
      [202, { id: sample.id, status: 'accepted' }],
    );
  }
  const rows = await db.event.findMany({ orderBy: { pk: 'asc' } });
  assert.deepEqual(
    rows.map((row) => row.payload),
    samples.map((sample) => sample.data),
  );
  assert.deepEqual(rows[0]?.at, new Date(proxy.at));
  const [source] = await db.source.findMany();
  assert.deepEqual(source?.lastSeenAt, now);
});

test('AT08 the negative samples get their documented status', async () => {
  const negative = JSON.parse(readFileSync('fixtures/negative.json', 'utf8'));
  for (const { expected, payload } of negative) {
    await expectError(
      send(payload),
      expected,
      expected === 422 ? 'inconsistent_counts' : 'invalid_event',
    );
  }
  await expectError(
    send({ ...proxy, data: { ...proxy.data, total: '100' } }),
    400,
    'invalid_event',
  );
  await expectError(
    send({ ...proxy, at: '2026-12-01T10:59:00Z' }),
    422,
    'time_range',
  );
  assert.equal(await db.event.count(), 0);
});

test('AT08 bodies above 16 KB are refused', async () => {
  await expectError(
    send({ ...proxy, extra: 'x'.repeat(16 * 1024) }),
    413,
    'too_large',
  );
});

test('AT09 ten simultaneous copies make one row', async () => {
  const results = await Promise.all(
    Array.from({ length: 10 }, () => send(proxy)),
  );
  assert.deepEqual(results.map(({ status }) => status).sort(), [
    ...Array(9).fill(200),
    202,
  ]);
  assert.ok(results.every(({ body }) => body.id === proxy.id));
  assert.equal(await db.event.count(), 1);
});

test('AT09 the same content in another key order is a duplicate', async () => {
  await send(proxy);
  const data = Object.fromEntries(Object.entries(proxy.data).reverse());
  const { status, body } = await send({ ...proxy, data });
  assert.deepEqual(
    [status, body],
    [200, { id: proxy.id, status: 'duplicate' }],
  );
});

test('AT09 reusing an ID for other content is a conflict', async () => {
  await send(proxy);
  const changed = { ...proxy, data: { ...proxy.data, total: 101 } };
  await expectError(send(changed), 409, 'id_conflict');
  assert.deepEqual((await db.event.findFirst())?.payload, proxy.data);
});

test('AT62 each domain has its own sample of a minute', async () => {
  const route = samples.find(({ kind }) => kind === 'route');
  const about = (id: string, change: object) => ({
    ...route,
    id,
    data: { ...route?.data, ...change },
  });
  assert.equal((await send(about('a', {}))).status, 202);
  assert.equal(
    (await send(about('b', { route: 'b.example.com' }))).status,
    202,
  );
  await expectError(send(about('c', { status: 200 })), 409, 'slot_conflict');
  const silent = { route: 'c.example.com', failure: 'dns' };
  await expectError(send(about('d', silent)), 422, 'inconsistent_counts');
  assert.equal(
    (await send(about('e', { ...silent, status: null }))).status,
    202,
  );
});

test('AT09 one minute cannot be counted twice, even by another source', async () => {
  const other = await addSource(db, 'second-proxy', allKinds);
  await send(proxy);
  await expectError(send({ ...proxy, id: 'again' }), 409, 'slot_conflict');
  await expectError(send(proxy, other), 409, 'slot_conflict');
  // Another mount is another slot, and exits have none.
  for (const sample of [samples[2], samples[3]]) {
    assert.equal((await send(sample)).status, 202);
  }
  const varLib = { mount: 'var', freePct: 50 };
  assert.equal(
    (await send({ ...samples[2], id: 'c2', data: varLib })).status,
    202,
  );
  assert.equal((await send(samples[3], other)).status, 202);
});

test('allows 10 events per second for each key', async () => {
  for (let sent = 0; sent < 10; sent++) {
    assert.notEqual((await send(proxy)).status, 429);
  }
  const limited = await expectError(send(proxy), 429, 'rate_limited');
  assert.equal(limited.headers.get('retry-after'), '1');
  const other = await addSource(db, 'unhurried', allKinds);
  assert.notEqual((await send(proxy, other)).status, 429);
  now = new Date(now.getTime() + 1000);
  assert.equal((await send(proxy)).status, 200);
});

test('a write that times out leaves no transaction open', async () => {
  const locker = new PrismaClient({
    adapter: new PrismaPg({ connectionString: databaseUrl }),
  });
  const { promise: held, resolve: release } = Promise.withResolvers<void>();
  const { promise: locked, resolve: onLocked } = Promise.withResolvers<void>();
  const lock = locker.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE event IN ACCESS EXCLUSIVE MODE`;
      onLocked();
      await held;
    },
    { timeout: 20_000 },
  );
  await locked;
  try {
    await Promise.all(
      samples
        .slice(0, 3)
        .map((sample) => expectError(send(sample), 503, 'unavailable')),
    );
  } finally {
    release();
    await lock;
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
  const open = await locker.$queryRaw`
    SELECT pid FROM pg_stat_activity WHERE state LIKE 'idle in transaction%'`;
  await locker.$disconnect();
  assert.deepEqual(open, []);
  assert.ok((await send(proxy)).status < 300);
});

test('AT10 the canary and tokens reach no response, log or row', async () => {
  const bodies = [
    // The JSON parser quotes a few characters around the mistake.
    '{"a":CANARY}',
    `{"id": "${CANARY}`,
    JSON.stringify({ ...proxy, extra: CANARY }),
    JSON.stringify({ ...proxy, [CANARY]: 1 }),
    JSON.stringify({ ...proxy, data: { ...proxy.data, note: CANARY } }),
    JSON.stringify({ ...proxy, service: CANARY }),
    JSON.stringify({ ...proxy, extra: CANARY.repeat(1000) }),
  ];
  for (const body of bodies) {
    const response = await sendRaw(body);
    assert.ok(response.status >= 400, String(response.status));
    assert.doesNotMatch(await response.text(), /CANARY/);
  }
  await send(proxy, CANARY);
  const stored = JSON.stringify(
    [await db.event.findMany(), await db.source.findMany()],
    (_, value) => (typeof value === 'bigint' ? String(value) : value),
  );
  assert.ok(logs.length > 0);
  for (const secret of ['CANARY', token]) {
    assert.ok(!logs.join('\n').includes(secret));
    assert.ok(!stored.includes(secret));
  }
});
