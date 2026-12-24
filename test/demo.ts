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
      event('disk', 'host', minutesAgo(451 - index * 5), {
        ...{ mount: 'docker', freePct: Math.round(4000 - index * 20) / 100 },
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
await db.source.updateMany({ data: { lastSeenAt: new Date() } });
const users = [
  ['operator', await addUser(db, 'operator', 'operator')],
  ['viewer', await addUser(db, 'viewer', 'viewer')],
];
await db.$disconnect();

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
