import { createApp } from '../src/app.js';
import { createDatabase } from '../src/database.js';
import type { Event } from '../src/events/event.js';
import { addSource, DISCOVERED } from '../src/sources/sources.js';
import { addUser } from '../src/web/users.js';
import { replayEvents, storeEvents } from './db/support.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const port = Number(process.env.RASADIX_PORT ?? 3198);
const db = createDatabase(databaseUrl);

// The cases end at a fixed minute. Move them to the last one a scan covers.
const end = Math.floor((Date.now() - 30_000) / 60_000) * 60_000;
for (const [name, service] of [
  ['C01', 'orders'],
  ['C23', 'billing'],
  ['C11', 'reports'],
] as const) {
  const events = replayEvents(name, service, end);
  const source = `${service}-demo`;
  const kinds = [...new Set(events.map(({ kind }) => kind))];
  await addSource(db, source, { env: 'stage', services: [service], kinds });
  await storeEvents(db, events, { source });
}
// What a collector finds: broken, not ready, off on purpose, unknown and healthy.
await addSource(db, 'collector-demo', {
  ...{ env: 'stage', services: ['*'], kinds: DISCOVERED },
});
for (const [name, service] of [
  ['C29', 'web'],
  ['C35', 'search'],
  ['C30', 'nightly-import'],
  ['C32', 'old-worker'],
  ['C40', 'mail'],
  ['C46', 'storefront'],
] as const) {
  const events = replayEvents(name, service, end);
  await storeEvents(db, events, { source: 'collector-demo' });
}
const running = replayEvents('C40', 'shop', end);
await storeEvents(
  db,
  running.filter(({ kind }) => kind === 'state'),
  { source: 'collector-demo' },
);
// What will become a problem, and what changed before one.
const minutesAgo = (count: number) => new Date(end - count * 60_000);
let next = 0;
const event = (kind: string, service: string, at: Date, data: object) =>
  ({
    ...{ v: 1, id: `demo-${next++}`, kind, service, env: 'stage' },
    ...{ at: `${at.toISOString().slice(0, 19)}Z`, data },
  }) as Event;
const DAY = 24 * 60;
const good = running.find(({ kind }) => kind === 'state')?.data;
const version = (tag: string) => ({
  ...{ ...good, tag, image: tag.replace(/\D/g, '').padEnd(12, 'a') },
});
await storeEvents(
  db,
  [
    ...Array.from({ length: 90 }, (_, index) =>
      event('disk', 'host', minutesAgo(446 - index * 5), {
        ...{ mount: 'docker', freePct: Math.round(4000 - index * 20) / 100 },
      }),
    ),
    // What the charts show before the last minutes.
    ...Array.from({ length: 160 }, (_, index) => {
      const wave = Math.round(
        9 * Math.sin(index / 9) + 5 * Math.sin(index / 3),
      );
      return ['orders', 'billing'].map((service) =>
        event('db', service, minutesAgo(165 - index), {
          ...{ used: 38 + wave + Math.round(index / 5), capacity: 100 },
          rejected: 0,
        }),
      );
    }).flat(),
    ...Array.from({ length: 60 }, (_, index) =>
      event('proxy', 'billing', minutesAgo(65 - index), {
        ...{ total: 240, errors: index % 7, upstream5xx: index % 7 },
        gatewayNoOrigin: 0,
      }),
    ),
    ...Array.from({ length: 100 }, (_, index) =>
      event('disk', 'billing', minutesAgo(506 - index * 5), {
        ...{ mount: 'main', freePct: Math.round(160 - index / 2) / 10 },
      }),
    ),
    event('storage', 'host', minutesAgo(20), {
      ...{ images: 50_305_776_094, containers: 2_290_868_224 },
      ...{ volumes: 8_849_837_098, buildCache: 76_308_923_634 },
    }),
    event('backup', 'orders', minutesAgo(3 * DAY), {
      ...{ backup: 'orders-db', status: 'success', dueHours: 26 },
    }),
    event('backup', 'shop', minutesAgo(300), {
      ...{ backup: 'shop-uploads', status: 'success', dueHours: 26 },
    }),
    ...[3, 2, 1].map((ago) =>
      event('route', 'shop', minutesAgo(ago), {
        ...{ route: 'shop.example.com', tls: true, status: 200 },
        ...{ failure: 'none', backend: 'open', port: 3000, cert: 'valid' },
        certFrom: '2026-01-01T00:00:00Z',
        certTo: `${minutesAgo(-9 * DAY)
          .toISOString()
          .slice(0, 19)}Z`,
      }),
    ),
    event('state', 'web', minutesAgo(30), version('1.4')),
    event('state', 'web', minutesAgo(25), version('1.5')),
    event('log', 'web', minutesAgo(2), { code: 'module_missing', count: 6 }),
  ],
  { source: 'collector-demo' },
);
for (const [ago, count] of [2, 0, 1, 3, 1, 0, 0, 2, 4, 1, 2, 0, 1].entries()) {
  const at = minutesAgo((ago + 1) * DAY);
  for (let opened = 0; opened < count; opened++) {
    await db.incident.create({
      data: {
        ...{ env: 'stage', service: 'search', state: 'closed' },
        ...{ openedAt: at, seenAt: at, closedAt: at, closeReason: 'demo' },
        findings: {
          create: {
            ...{ rule: 'R7', resource: 'search', windowEnd: at },
            ...{ ruleVersion: 1, verdict: 'strong', severity: 'warning' },
            checkId: 'HEALTH_CHECK',
            facts: {
              observed: { desired: 1, ready: [0, 0, 0], reason: 'unhealthy' },
              limits: { samples: 3 },
            },
          },
        },
      },
    });
  }
}
await db.source.updateMany({ data: { lastSeenAt: new Date() } });
const users = [
  ['operator', await addUser(db, 'operator', 'operator')],
  ['viewer', await addUser(db, 'viewer', 'viewer')],
];

const app = await createApp({
  port,
  databaseUrl,
  detection: true,
  model: { mode: 'fake', apiKey: '', perDay: 20 },
  notifyUrl: '',
  heartbeatUrl: '',
  telegram: null,
  keep: { events: 7, incidents: 30, audits: 90 },
});
app.enableShutdownHooks();
await app.listen(port, '127.0.0.1');
console.log(`\nOpen http://127.0.0.1:${port} and sign in as either user:`);
for (const [login, password] of users) console.log(`  ${login}  ${password}`);
console.log('Press Ctrl+C to stop. Everything is deleted.');

// The last minute goes on, or everything would be unknown soon.
const lasting = await db.event.findMany({
  where: {
    kind: { in: ['db', 'disk', 'proxy', 'route', 'state'] },
    at: { gte: new Date(end - 60_000), lt: new Date(end) },
  },
});
for (let minute = 1; ; minute++) {
  const at = new Date(end + (minute - 1) * 60_000);
  const wait = Math.max(0, at.getTime() + 60_000 - Date.now());
  await new Promise((resolve) => setTimeout(resolve, wait));
  for (const { sourceId, externalId, ...row } of lasting) {
    const next = {
      ...{ v: 1, id: `${externalId}-${minute}`, kind: row.kind },
      ...{ service: row.service, env: row.env, data: row.payload },
      at: `${at.toISOString().slice(0, 19)}Z`,
    } as Event;
    await storeEvents(db, [next], { source: sourceId, received: new Date() });
  }
  await db.source.updateMany({ data: { lastSeenAt: new Date() } });
}
