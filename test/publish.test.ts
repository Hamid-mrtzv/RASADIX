import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';

const dir = mkdtempSync(join(tmpdir(), 'rasadix-publish-'));
const repo = join(dir, 'repo');
const calls = join(dir, 'calls');
const git = (...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: repo,
  });
after(() => rmSync(dir, { recursive: true }));

mkdirSync(join(repo, 'ops'), { recursive: true });
cpSync('ops/publish.sh', join(repo, 'ops/publish.sh'));
cpSync('ops/dokploy', join(repo, 'ops/dokploy'), { recursive: true });
git('init', '-q');
git('add', '.');
git('commit', '-q', '-m', 'one', '--no-gpg-sign');

/** What the registry says about an image, in the words of the real one. */
let registry: string;
beforeEach(() => {
  registry = 'echo "ERROR: $4: not found" >&2; exit 1';
  rmSync(calls, { force: true });
  rmSync(join(repo, 'left'), { force: true });
});
const publish = (...args: string[]) => {
  writeFileSync(
    join(dir, 'docker'),
    `#!/bin/sh\ncase $1 in buildx) ${registry} ;; esac\necho "$*" >>"${calls}"\n`,
  );
  chmodSync(join(dir, 'docker'), 0o755);
  return spawnSync('sh', ['ops/publish.sh', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
  });
};

test('AT89 one command pushes both images and prints the template for them', () => {
  const { status, stdout } = publish('ghcr.io/sara/rasadix', '13.1');
  assert.equal(status, 0);
  const builds = readFileSync(calls, 'utf8').trim().split('\n');
  assert.deepEqual(
    builds.map((line) => line.match(/-t (\S+) --push/)?.[1]),
    ['ghcr.io/sara/rasadix-migrate:13.1', 'ghcr.io/sara/rasadix-app:13.1'],
  );
  const { compose, config } = JSON.parse(atob(stdout));
  assert.equal(compose, readFileSync('ops/dokploy/docker-compose.yml', 'utf8'));
  assert.match(config, /"RASADIX_IMAGE=ghcr\.io\/sara\/rasadix"/);
  assert.match(config, /"RASADIX_VERSION=13\.1"/);
  assert.doesNotMatch(config, /registry\.example/);
});

test('AT89 nothing is pushed for a wrong name, a wrong version or a dirty tree', () => {
  const name = 'ghcr.io/sara/rasadix';
  for (const [args, reason] of [
    [[], /usage/],
    [['rasadix', '1'], /usage/],
    [[name], /version/],
    [[name, 'latest'], /version/],
    [[name, '1; rm'], /small letters/],
    [[name, 'latest\n13'], /small letters/],
    [['Ghcr.io/Sara/rasadix', '1'], /small letters/],
  ] as const) {
    const { status, stderr } = publish(...args);
    assert.equal(status, 1);
    assert.match(stderr, reason);
  }
  writeFileSync(join(repo, 'left'), '');
  assert.match(publish(name, '1').stderr, /Commit first/);
  rmSync(join(repo, 'left'));
  renameSync(join(repo, '.git'), join(dir, 'away'));
  const { status } = publish(name, '1');
  renameSync(join(dir, 'away'), join(repo, '.git'));
  assert.notEqual(status, 0);
  assert.equal(existsSync(calls), false);
});

test('AT89 a version that was left halfway can be repeated', () => {
  registry = `case $4 in
    *-migrate:*) exit 0 ;;
    *) echo "ERROR: $4: not found" >&2; exit 1 ;;
  esac`;
  assert.equal(publish('ghcr.io/sara/rasadix', '1').status, 0);
});

test('AT89 a version that exists, or cannot be asked about, is not overwritten', () => {
  registry = 'exit 0';
  assert.match(publish('ghcr.io/sara/rasadix', '1').stderr, /exists/);
  registry = 'echo "ERROR: 403 Forbidden" >&2; exit 1';
  const refused = publish('ghcr.io/sara/rasadix', '1');
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /403/);
  assert.equal(existsSync(calls), false);
});
