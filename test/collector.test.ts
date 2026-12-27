import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import {
  Collector,
  findDisks,
  freeSpace,
  type Platform,
  type Settings,
} from '../adapters/collector.js';
import type { Snapshot } from '../adapters/docker.js';
import type { Domains } from '../adapters/routes.js';
import { Sender } from '../adapters/sender.js';
import { type Event, isEvent } from '../src/events/event.js';

let dir: string;
let now: number;
let logs: string[];
let received: Event[];
let read: () => Promise<Snapshot>;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rasadix-collector-'));
  now = Date.parse('2026-12-01T10:44:20Z');
  logs = [];
  received = [];
  read = async () => ({
    services: [service('shop-api')],
    exits: [],
    owners: new Map(),
  });
});
afterEach(() => rmSync(dir, { recursive: true }));

const service = (name: string): Snapshot['services'][number] => ({
  service: name,
  state: { desired: 1, running: 1, ready: 1, reason: 'none', app: 'other' },
});
const start = (
  disks: Settings['disks'] = {},
  domains?: Pick<Domains, 'samples'>,
  platform: Partial<Platform> = {},
) => {
  const accept = (async (_: string, init: RequestInit) => {
    received.push(JSON.parse(String(init.body)));
    return new Response(null, { status: 202 });
  }) as unknown as typeof fetch;
  const sender = new Sender(
    { url: 'http://rasadix.test', state: join(dir, 'state'), inputs: [] },
    's3cret-token',
    (line) => logs.push(line),
    () => now,
    accept,
  );
  return new Collector(
    { env: 'stage', host: 'host', disks },
    { read: () => read(), ...platform },
    sender,
    () => now,
    domains,
  );
};

test('AT52 sends one sample a minute, also after a restart', async () => {
  const collector = start();
  await collector.run();
  await collector.run();
  now += 20_000;
  await start().run();
  assert.equal(received.length, 1);
  assert.ok(received.every((event) => isEvent(event)));
  assert.equal(received[0]?.at, '2026-12-01T10:44:00Z');
  now += 40_000;
  await collector.run();
  assert.equal(received.length, 2);
});

test('AT62 a start in the middle of a minute is not a sample of its own', async () => {
  // Everything started at once, and the app answers after 80 seconds. With a sample at
  // 10:44:55 they would hold three, as if it had been down for three minutes.
  now = Date.parse('2026-12-01T10:44:55Z');
  const ready = now + 80_000;
  const seen: boolean[] = [];
  const collector = start(undefined, {
    samples: async () => {
      seen.push(now >= ready);
      return [];
    },
  });
  for (let second = 0; second < 130; second++) {
    await collector.run();
    now += 1000;
  }
  assert.deepEqual(seen, [false, false, true]);
});

test('AT50 a failed reading sends nothing, and is tried again', async () => {
  now -= 10_000;
  const good = read;
  read = async () => {
    throw new Error('Docker returned no list');
  };
  const collector = start({ docker: dir });
  await collector.run();
  await collector.run();
  assert.deepEqual(received, []);
  assert.deepEqual(logs, ['platform: Docker returned no list']);
  read = good;
  now += 15_000;
  await collector.run();
  assert.equal(received.length, 2);
  assert.equal(logs.at(-1), 'platform: works again');
});

// On macOS, volumes share their free space and df counts only one of them.
const linux = { skip: process.platform !== 'linux' };
test('AT53 free space is what df reports', linux, () => {
  const line = execFileSync('df', ['-Pk', dir], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .at(-1);
  const [, used = 0, available = 0] =
    (line ?? '')
      .match(/\s(\d+)\s+(\d+)\s+(\d+)\s/)
      ?.slice(1)
      .map(Number) ?? [];
  const expected = (100 * available) / (used + available);
  assert.ok(Math.abs(freeSpace(dir) - expected) < 0.5, `${expected}`);
});

test('AT53 a missing folder is unknown', async () => {
  await start({ docker: dir, gone: join(dir, 'gone') }).run();
  const disks = received.filter(({ kind }) => kind === 'disk');
  assert.deepEqual(
    disks.map(({ service, data }) => [service, Object(data).mount]),
    [['host', 'docker']],
  );
  assert.deepEqual(logs, ['disk gone: ENOENT']);
});

test('AT53 finds every partition that was mounted', () => {
  assert.deepEqual(findDisks('/state', join(dir, 'none')), {
    docker: '/state',
  });
  mkdirSync(join(dir, 'disks', 'backup'), { recursive: true });
  assert.deepEqual(findDisks('/state', join(dir, 'disks')), {
    docker: '/state',
    backup: join(dir, 'disks', 'backup'),
  });
});

test('AT51 sends at most the services the server takes, and says so', async () => {
  read = async () => ({
    services: Array.from({ length: 250 }, (_, i) => service(`s${1000 + i}`)),
    exits: [],
    owners: new Map(),
  });
  await start().run();
  const { queue } = JSON.parse(readFileSync(join(dir, 'state'), 'utf8'));
  assert.equal(received.length + queue.length, 199);
  assert.deepEqual(logs, ['services: only the first 199 of 250 are sent']);
});

const ended = (name: string, exitCode = 1): Snapshot['exits'][number] => ({
  service: name,
  workload: name,
  id: [name, '1'],
  time: now / 1000 - 5,
  exitCode,
  planned: false,
  oom: false,
});

test('AT51 the limit counts services that only ended, too', async () => {
  read = async () => ({
    services: Array.from({ length: 210 }, (_, i) => service(`s${1000 + i}`)),
    exits: [ended('s1205'), ended('s1000')],
    owners: new Map(),
  });
  await start({ docker: dir }).run();
  const { queue } = JSON.parse(readFileSync(join(dir, 'state'), 'utf8'));
  const names = [...received, ...queue].map((event) => event.service);
  assert.equal(new Set(names).size, 200);
  assert.ok(names.includes('host') && !names.includes('s1205'));
});

test('AT50 one value outside the contract does not lose the rest', async () => {
  read = async () => ({
    services: [],
    exits: [ended('bad', -1), ended('good')],
    owners: new Map(),
  });
  await start().run();
  assert.deepEqual(
    received.map((event) => event.service),
    ['good'],
  );
  assert.equal(logs.length, 1);
});

const answer = (route: string, name = 'shop-api') => ({
  service: name,
  data: {
    ...{ route, tls: true, status: 200, failure: 'none' as const },
    ...{ backend: 'open' as const, port: 80 },
  },
});

test('AT62 sends one sample for each domain, without waiting for a slow one', async () => {
  let done = () => {};
  const slow = new Promise<void>((resolve) => {
    done = resolve;
  });
  let rounds = 0;
  const collector = start(undefined, {
    samples: async () => {
      rounds += 1;
      await slow;
      return [
        answer('a.example.com'),
        answer('b.example.com'),
        answer('Not a domain'),
        answer('c.example.com', 'nobody-knows'),
      ];
    },
  });
  await collector.run();
  assert.deepEqual(
    received.map(({ kind }) => kind),
    ['state'],
  );
  // Still busy a minute later: no second round beside the first.
  now += 60_000;
  await collector.run();
  assert.equal(rounds, 1);
  done();
  await new Promise(setImmediate);
  await collector.run();
  const routes = received.filter((event) => event.kind === 'route');
  assert.deepEqual(
    routes.map(({ service, at, data }) => [service, at, data.route]),
    [
      ['shop-api', '2026-12-01T10:44:00Z', 'a.example.com'],
      ['shop-api', '2026-12-01T10:44:00Z', 'b.example.com'],
    ],
  );
  assert.equal(new Set(routes.map(({ id }) => id)).size, 2);
  assert.deepEqual(logs, [
    'domain services: 1 domains name a service that is not here',
    'domains left out: 1 had a value outside the contract',
  ]);
});

test('AT62 a domain check that fails does not stop the rest', async () => {
  const collector = start(undefined, {
    samples: async () => {
      throw new Error('broken');
    },
  });
  await collector.run();
  now += 60_000;
  await collector.run();
  assert.equal(received.length, 2);
  assert.deepEqual(logs, ['domain checks: broken']);
});

const idle = () => new Promise(setImmediate);

test('AT74 asks once an hour what fills the disk, and sooner after a failure', async () => {
  const usage = { images: 5, containers: 4, volumes: 3, buildCache: 2 };
  const asked: number[] = [];
  let broken = true;
  const platform = {
    storage: async () => {
      asked.push(now);
      if (broken) throw { code: 'answered 403' };
      return usage;
    },
  };
  const minutes = async (count: number) => {
    const from = asked.length;
    for (let i = 0; i < count; i++) {
      await start(undefined, undefined, platform).run();
      await idle();
      now += 60_000;
    }
    return asked.length - from;
  };
  assert.equal(await minutes(10), 1);
  assert.ok(logs.includes('disk usage: answered 403'));
  broken = false;
  assert.equal(await minutes(60), 1);
  assert.equal(await minutes(1), 1);
  await start(undefined, undefined, platform).run();
  const samples = received.filter(({ kind }) => kind === 'storage');
  assert.equal(samples.length, 2);
  assert.deepEqual([samples[0]?.service, samples[0]?.data], ['host', usage]);
});

test('AT78 reads the log only of what has a problem, and sends no text', async () => {
  const sick = service('sick');
  sick.state.ready = 0;
  read = async () => ({
    services: [service('fine'), sick, service('site')],
    exits: [ended('crash')],
    owners: new Map(),
    logs: new Map(
      ['fine', 'sick', 'site', 'crash'].map((name) => [
        name,
        [1, 2, 3, 4].map((i) => `/${name}/${i}`),
      ]),
    ),
  });
  const asked: string[] = [];
  const text = '2026-12-01T10:43:07Z canary-text ECONNREFUSED canary-text';
  const collector = start(
    undefined,
    {
      samples: async () => [
        {
          ...answer('a.example.com', 'site'),
          data: { ...answer('a.example.com').data, status: 503 },
        },
      ],
    },
    {
      log: async (path, from, to) => {
        assert.deepEqual(
          [from, to].map((it) => new Date(it).toISOString().slice(14, 19)),
          [`${now === base ? 43 : 44}:00`, `${now === base ? 44 : 45}:00`],
        );
        asked.push(path);
        if (path === '/sick/2') throw { code: 'answered 409' };
        return text;
      },
    },
  );
  const base = now;
  await collector.run();
  await idle();
  assert.deepEqual(asked.sort(), [
    ...['/crash/1', '/crash/2', '/crash/3'],
    ...['/sick/1', '/sick/2', '/sick/3'],
  ]);
  asked.length = 0;
  now += 60_000;
  await collector.run();
  await idle();
  await collector.run();
  // The domain failed in the check of the minute before.
  assert.ok(asked.includes('/site/1') && !asked.includes('/fine/1'));
  assert.deepEqual(
    received
      .filter(({ kind }) => kind === 'log')
      .map(({ service, at, data }) => [service, at, data])
      .sort(),
    [
      ...[
        [
          'crash',
          '2026-12-01T10:43:00Z',
          { code: 'connection_refused', count: 3 },
        ],
        [
          'sick',
          '2026-12-01T10:43:00Z',
          { code: 'connection_refused', count: 2 },
        ],
      ],
    ],
  );
  const state = readFileSync(join(dir, 'state'), 'utf8');
  assert.doesNotMatch(JSON.stringify(received) + state + logs, /canary-text/);
  assert.ok(logs.includes('logs: answered 409'));
});

test('AT78 without the setting no log is asked for', async () => {
  read = async () => ({
    ...{ services: [], exits: [ended('crash')], owners: new Map() },
    logs: new Map([['crash', ['/crash/1']]]),
  });
  await start().run();
  await idle();
  assert.deepEqual(logs, []);
});

test('AT77 news about a backup is sent at once, with its own time', async () => {
  read = async () => ({
    services: [],
    exits: [],
    owners: new Map(),
    backups: [
      {
        service: 'shop-dump',
        id: ['uid', '1'],
        data: {
          ...{ backup: 'dump', status: 'success', dueHours: 26 },
          endedAt: '2026-12-01T02:00:09Z',
        },
      },
    ],
  });
  await start().run();
  assert.ok(isEvent(received[0]));
  assert.deepEqual(
    [received[0]?.service, received[0]?.at],
    ['shop-dump', '2026-12-01T10:44:20Z'],
  );
});

test('AT80 reports the connections of a database beside its service', async () => {
  const asked: string[] = [];
  const collector = start({}, undefined, {
    databases: ['orders-db', 'managed'],
    database: async (name) => {
      asked.push(name);
      if (name === 'managed') throw new Error('no answer');
      return { used: 41, capacity: 97, rejected: null };
    },
  });
  await collector.run();
  await idle();
  await collector.run();
  assert.deepEqual(asked, ['orders-db', 'managed']);
  assert.ok(received.every((event) => isEvent(event)));
  assert.deepEqual(
    received
      .filter(({ kind }) => kind === 'db')
      .map(({ service, at, data }) => [service, at, data]),
    [
      [
        'orders-db',
        '2026-12-01T10:44:00Z',
        { used: 41, capacity: 97, rejected: null },
      ],
    ],
  );
  assert.deepEqual(logs, ['database managed: no answer']);
});
