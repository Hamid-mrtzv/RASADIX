import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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

test('AT54 enroll keeps a working token and replaces a lost one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rasadix-enroll-'));
  after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, 'token');
  const enroll = (env = 'stage') =>
    cli('enroll', 'cli-e', '--env', env, '--token-file', file);
  const token = () => readFileSync(file, 'utf8');

  const { status, stdout, stderr } = enroll();
  assert.equal(status, 0, stderr);
  const first = token();
  assert.ok(!stdout.includes(first));
  assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.deepEqual((await findSource(db, first))?.scope, {
    env: 'stage',
    services: ['*'],
    kinds: ['state', 'exit', 'disk', 'route', 'storage', 'backup', 'log', 'db'],
  });
  // The scope of a collector from before domains were checked.
  await db.source.update({
    where: { id: 'cli-e' },
    data: {
      scopes: {
        env: 'stage',
        services: ['*'],
        kinds: ['state', 'exit', 'disk'],
      },
    },
  });
  enroll();
  assert.equal(token(), first);
  assert.ok((await findSource(db, first))?.scope.kinds.includes('route'));
  // A collector in Kubernetes names the kinds it can send.
  const some = (kind: string) =>
    cli(
      ...['enroll', 'cli-e', '--env', 'stage', '--token-file', file],
      ...['--kind', kind],
    );
  assert.equal(some('state').status, 0);
  assert.deepEqual((await findSource(db, first))?.scope.kinds, ['state']);
  assert.equal(some('proxy').status, 1);
  assert.equal(enroll('prod').status, 0);
  assert.equal(token(), first);
  assert.equal((await findSource(db, first))?.scope.env, 'prod');

  rmSync(file);
  assert.equal(enroll('prod').status, 0);
  assert.equal(await findSource(db, first), null);
  assert.ok(await findSource(db, token()));

  cli('disable', 'cli-e');
  assert.equal(enroll('prod').status, 1);
  assert.equal(await findSource(db, token()), null);
});

test('AT81 two collectors never share an environment', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rasadix-enroll-'));
  after(() => rmSync(dir, { recursive: true }));
  const enroll = (id: string, env: string) =>
    cli('enroll', id, '--env', env, '--token-file', join(dir, id));
  const all = ['--service', '*', '--kind', 'state'];
  assert.equal(enroll('web-1', 'live-1').status, 0);

  const second = cli('add', 'web-2', '--env', 'live-1', ...all);
  assert.equal(second.status, 1);
  assert.match(second.stderr, /web-1 already watches live-1/);
  assert.equal(enroll('web-3', 'live-1').status, 1);
  assert.equal(cli('add', 'web-2', '--env', 'live-2', ...all).status, 0);
  assert.equal(enroll('web-1', 'live-2').status, 1);

  // It stays possible to report one service, and to start again after a restart.
  const one = ['--service', 'orders', '--kind', 'deploy'];
  assert.equal(cli('add', 'ci', '--env', 'live-1', ...one).status, 0);
  assert.equal(enroll('web-1', 'live-1').status, 0);
  cli('disable', 'web-1');
  assert.equal(enroll('web-4', 'live-1').status, 0);

  // An older version let two share one. Both go on, and the log says it.
  assert.doesNotMatch(enroll('web-4', 'live-1').stderr, /mixed/);
  await db.source.update({
    where: { id: 'web-1' },
    data: { disabledAt: null },
  });
  const both = enroll('web-4', 'live-1');
  assert.equal(both.status, 0);
  assert.match(both.stderr, /web-1 watches live-1 too/);
});

test('AT54 enroll does not widen a source that names its services', async () => {
  const token = add('cli-f').stdout;
  const file = join(tmpdir(), 'rasadix-never-written');
  const args = ['enroll', 'cli-f', '--env', 'stage', '--token-file', file];
  assert.equal(cli(...args).status, 1);
  assert.deepEqual((await findSource(db, token))?.scope.services, ['orders']);
});
