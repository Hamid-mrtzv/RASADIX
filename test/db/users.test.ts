import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { createDatabase } from '../../src/database.js';
import { checkPassword } from '../../src/web/users.js';

const db = createDatabase(process.env.DATABASE_URL ?? '');
after(async () => {
  await db.user.deleteMany({ where: { login: { startsWith: 'cli-' } } });
  await db.$disconnect();
});

const cli = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['dist/src/web/cli.js', ...args],
    { encoding: 'utf8' },
  );
  return { status, stdout: stdout.trim(), stderr };
};

test('AT23 the CLI adds, resets and disables a user', async () => {
  const first = cli('add', 'cli-a', '--role', 'viewer').stdout;
  assert.equal((await checkPassword(db, 'cli-a', first))?.role, 'viewer');
  const second = cli('reset', 'cli-a').stdout;
  assert.equal(await checkPassword(db, 'cli-a', first), null);
  assert.ok(await checkPassword(db, 'cli-a', second));
  assert.equal(cli('disable', 'cli-a').status, 0);
  assert.equal(await checkPassword(db, 'cli-a', second), null);
  assert.equal(cli('reset', 'cli-a').status, 1);
});

test('the user CLI refuses input it would otherwise ignore', async () => {
  const password = cli('add', 'cli-b', '--role', 'operator').stdout;
  for (const args of [
    [],
    ['add', 'cli-c'],
    ['add', 'cli-c', '--role', 'admin'],
    ['add', 'cli-b', '--role', 'viewer'],
    ['add', 'system', '--role', 'operator'],
    ['add', 'a b', '--role', 'viewer'],
    ['reset', 'cli-b', '--role', 'viewer'],
    ['disable', 'cli-b', 'cli-a'],
    ['disable', 'missing'],
    ['remove', 'cli-b'],
  ]) {
    const { status, stdout, stderr } = cli(...args);
    assert.equal(status, 1, args.join(' '));
    assert.equal(stdout, '');
    assert.doesNotMatch(stderr, /\n\s+at /);
  }
  assert.ok(await checkPassword(db, 'cli-b', password));
});
