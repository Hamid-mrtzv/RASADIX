import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { createDatabase } from '../database.js';
import { addSource, disableSource, rotateToken } from './sources.js';

const USAGE = `Usage:
  add <id> --env <env> --service <name>... --kind <kind>...
  rotate <id>
  disable <id>
add and rotate print the token once. It cannot be shown again.`;

async function run(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      env: { type: 'string' },
      service: { type: 'string', multiple: true },
      kind: { type: 'string', multiple: true },
    },
  });
  const [command, id, ...extra] = positionals;
  const hasScope = Object.keys(values).length > 0;
  // Ignoring input could leave a token active that someone meant to revoke.
  if (!id || extra.length || (hasScope && command !== 'add')) {
    throw new Error(USAGE);
  }

  const db = createDatabase(loadConfig(process.env).databaseUrl);
  try {
    if (command === 'add') {
      const { env = '', service: services = [], kind: kinds = [] } = values;
      console.log(await addSource(db, id, { env, services, kinds }));
    } else if (command === 'rotate') {
      console.log(await rotateToken(db, id));
    } else if (command === 'disable') {
      await disableSource(db, id);
    } else {
      throw new Error(USAGE);
    }
  } finally {
    await db.$disconnect();
  }
}

try {
  await run(process.argv.slice(2));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
}
