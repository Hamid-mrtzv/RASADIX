import { createApp } from '../src/app.js';
import { createDatabase } from '../src/database.js';
import { addSource } from '../src/sources/sources.js';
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
  ...{ env: 'stage', services: ['*'], kinds: ['state', 'exit', 'route'] },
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
  telegram: null,
  keep: { events: 7, incidents: 30, audits: 90 },
});
app.enableShutdownHooks();
await app.listen(port, '127.0.0.1');
console.log(`\nOpen http://127.0.0.1:${port} and sign in as either user:`);
for (const [login, password] of users) console.log(`  ${login}  ${password}`);
console.log('Press Ctrl+C to stop. Everything is deleted.');
