import { createApp } from '../src/app.js';
import { createDatabase } from '../src/database.js';
import { addSource } from '../src/sources/sources.js';
import { addUser } from '../src/web/users.js';
import { replayEvents, storeEvents } from './db/support.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const port = Number(process.env.RASADIX_PORT ?? 3198);
const db = createDatabase(databaseUrl);

const source = 'demo';
await addSource(db, source, {
  env: 'stage',
  services: ['orders', 'billing', 'reports'],
  kinds: ['proxy', 'db', 'exit', 'disk', 'deploy'],
});
await db.source.update({
  where: { id: source },
  data: { lastSeenAt: new Date() },
});
// The cases end at a fixed minute. Move them to the last one a scan covers.
const end = Math.floor((Date.now() - 30_000) / 60_000) * 60_000;
for (const [name, service] of [
  ['C01', 'orders'],
  ['C23', 'billing'],
  ['C11', 'reports'],
] as const) {
  await storeEvents(db, replayEvents(name, service, end), { source });
}
const users = [
  ['operator', await addUser(db, 'operator', 'operator')],
  ['viewer', await addUser(db, 'viewer', 'viewer')],
];
await db.$disconnect();

const app = await createApp({ port, databaseUrl, detection: true });
app.enableShutdownHooks();
await app.listen(port, '127.0.0.1');
console.log(`\nOpen http://127.0.0.1:${port} and sign in as either user:`);
for (const [login, password] of users) console.log(`  ${login}  ${password}`);
console.log('Press Ctrl+C to stop. Everything is deleted.');
