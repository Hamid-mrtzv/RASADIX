import { parseArgs } from 'node:util';
import { loadConfig } from '../config.js';
import { createDatabase } from '../database.js';
import { addUser, disableUser, resetPassword } from './users.js';

const USAGE = `Usage:
  add <login> --role viewer|operator
  reset <login>
  disable <login>
add and reset print the password once. It cannot be shown again.`;

async function run(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: { role: { type: 'string' } },
  });
  const [command, login, ...extra] = positionals;
  if (!login || extra.length || (command === 'add') !== Boolean(values.role)) {
    throw new Error(USAGE);
  }

  const db = createDatabase(loadConfig(process.env).databaseUrl);
  try {
    if (command === 'add') {
      console.log(await addUser(db, login, values.role ?? ''));
    } else if (command === 'reset') {
      console.log(await resetPassword(db, login));
    } else if (command === 'disable') {
      await disableUser(db, login);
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
