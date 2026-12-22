import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { createDatabase } from '../database.js';
import { addSource, disableSource, rotateToken } from './sources.js';

const USAGE = `Usage:
  add <id> --env <env> --service <name>... --kind <kind>...
  rotate <id>
  disable <id>
add and rotate print the token once. It cannot be shown again.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    env: { type: 'string', default: '' },
    service: { type: 'string', multiple: true, default: [] },
    kind: { type: 'string', multiple: true, default: [] },
  },
});
const [command, id] = positionals;

const db = createDatabase(loadConfig(process.env).databaseUrl);
try {
  if (command === 'add' && id) {
    const { env, service: services, kind: kinds } = values;
    console.log(await addSource(db, id, { env, services, kinds }));
  } else if (command === 'rotate' && id) {
    console.log(await rotateToken(db, id));
  } else if (command === 'disable' && id) {
    await disableSource(db, id);
  } else {
    throw new Error(USAGE);
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await db.$disconnect();
}
