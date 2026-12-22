import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { after, test } from 'node:test';
import { createDatabase } from '../../src/database.js';
import { findSource } from '../../src/sources/sources.js';

const db = createDatabase(process.env.DATABASE_URL ?? '');
after(() => db.$disconnect());

const cli = (...args: string[]) => {
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    ['dist/src/sources/cli.js', ...args],
    { encoding: 'utf8' },
  );
  return { status, stdout: stdout.trim(), stderr };
};
const add = (id: string) =>
  cli('add', id, '--env', 'stage', '--service', 'orders', '--kind', 'proxy');

test('AT07 adds, rotates and disables a source', async () => {
  const first = add('cli-a').stdout;
  assert.deepEqual((await findSource(db, first))?.scope, {
    env: 'stage',
    services: ['orders'],
    kinds: ['proxy'],
  });
  const second = cli('rotate', 'cli-a').stdout;
  assert.equal(await findSource(db, first), null);
  assert.ok(await findSource(db, second));
  assert.equal(cli('disable', 'cli-a').status, 0);
  assert.equal(await findSource(db, second), null);
  assert.equal(cli('rotate', 'cli-a').status, 1);
});

test('refuses input it would otherwise ignore, and changes nothing', async () => {
  const token = add('cli-b').stdout;
  for (const args of [
    ['disable', 'cli-b', 'cli-c'],
    ['rotate', 'cli-b', '--service', 'billing'],
    ['disable', 'cli-b', '--unknown'],
    ['disable', 'missing'],
    ['add', 'cli-b', '--env', 'stage', '--service', 'x', '--kind', 'proxy'],
    ['add', 'cli-d', '--env', 'stage', '--service', 'x', '--kind', 'nope'],
    ['add', 'cli-d', '--env', 'stage'],
  ]) {
    const { status, stdout, stderr } = cli(...args);
    assert.equal(status, 1, args.join(' '));
    assert.equal(stdout, '');
    assert.doesNotMatch(stderr, /\n\s+at /);
  }
  assert.ok(await findSource(db, token));
});
