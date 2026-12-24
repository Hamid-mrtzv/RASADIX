import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { createDatabase } from '../database.js';
import {
  addSource,
  disableSource,
  enroll,
  neighbour,
  rotateToken,
} from './sources.js';

const USAGE = `Usage:
  add <id> --env <env> --service <name>... --kind <kind>...
  rotate <id>
  disable <id>
  enroll <id> --env <env> --token-file <path> [--kind <kind>...]
add and rotate print the token once. It cannot be shown again.
enroll keeps the token in the file, for a collector that finds the services itself.
With --service '*', add makes such a source for a collector on another host.`;

async function run(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      env: { type: 'string' },
      service: { type: 'string', multiple: true },
      kind: { type: 'string', multiple: true },
      'token-file': { type: 'string' },
    },
  });
  const [command, id, ...extra] = positionals;
  const hasScope = Object.keys(values).length > 0;
  // Ignoring input could leave a token active that someone meant to revoke.
  if (
    !id ||
    extra.length ||
    (hasScope && !['add', 'enroll'].includes(command ?? ''))
  ) {
    throw new Error(USAGE);
  }

  const db = createDatabase(loadConfig(process.env).databaseUrl);
  try {
    const { env = '', service: services, kind: kinds } = values;
    const file = values['token-file'];
    if (command === 'enroll' && file && !services) {
      const old = existsSync(file) ? readFileSync(file, 'utf8') : '';
      const token = await enroll(db, id, env, old, kinds);
      if (token !== old) writeFileSync(file, token, { mode: 0o600 });
      console.log(`Source ${id} is ready`);
      const other = await neighbour(db, id, env);
      if (other) {
        console.warn(
          `${other.id} watches ${env} too, and services of one name are mixed. Give one of them another MONITORED_ENV`,
        );
      }
    } else if (command === 'add' && !file) {
      console.log(
        await addSource(db, id, {
          env,
          services: services ?? [],
          kinds: kinds ?? [],
        }),
      );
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
