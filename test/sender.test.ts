import assert from 'node:assert/strict';
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import type { Input } from '../adapters/files.js';
import { readSettings, Sender } from '../adapters/sender.js';
import { type Event, isEvent } from '../src/events/event.js';

const orders = { service: 'orders', env: 'stage' };
let dir: string;
let now: number;
let answer: () => number;
let logs: string[];
let received: Record<string, unknown>[];

const at = (time: string) => Date.parse(`2026-12-01T${time}Z`);
const file = (name: string) => join(dir, name);
const add = (name: string, ...lines: object[]) =>
  appendFileSync(
    file(name),
    lines.map((line) => `${JSON.stringify(line)}\n`).join(''),
  );
const server = (async (_: string, init: RequestInit) => {
  const status = answer();
  if (!status) throw new TypeError('fetch failed');
  if (status < 300) received.push(JSON.parse(String(init.body)));
  return new Response(null, { status });
}) as unknown as typeof fetch;
const start = (inputs: Input[], maxBytes?: number) =>
  new Sender(
    { url: 'http://rasadix.test/v1/events', state: file('state'), inputs },
    's3cret-token',
    (line) => logs.push(line),
    () => now,
    server,
    maxBytes,
  );
const exits: Input = { type: 'exit', file: '', ...orders };
const exitInput = () => [{ ...exits, file: file('exits') }];
const exit = (time: string, workload = 'worker') => ({
  at: `2026-12-01T${time}Z`,
  workload,
  exitCode: 1,
  planned: false,
});
const request = (time: string, answered = true) => ({
  StartUTC: `2026-12-01T${time}.5Z`,
  RouterName: 'orders@docker',
  OriginStatus: answered ? 200 : 502,
  DownstreamStatus: answered ? 200 : 502,
  RequestPath: '/CANARY',
  ...(answered && { origin_Date: 'Tue, 01 Dec 2026 10:44:00 GMT' }),
});
const traefikInput = (): Input[] => [
  {
    type: 'traefik',
    file: file('access'),
    routers: { 'orders@docker': orders },
  },
];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'rasadix-sender-'));
  now = at('10:40:30');
  answer = () => 202;
  logs = [];
  received = [];
});
afterEach(() => rmSync(dir, { recursive: true }));

test('AT31 sends database, disk, exit and deploy lines without other fields', async () => {
  const minute = '2026-12-01T10:39:00Z';
  add('db', { at: minute, used: 95, capacity: 100, rejected: 2, q: 'CANARY' });
  add('disk', { at: minute, mount: 'root', freePct: 7.5, path: 'CANARY' });
  add('exits', { ...exit('10:39:12'), command: 'CANARY' });
  add('deploys', {
    type: 'build',
    status: 'success',
    projectName: 'shop',
    applicationName: 'orders',
    timestamp: '2026-12-01T10:38:05.123Z',
    buildLink: 'CANARY',
  });
  await start([
    { type: 'db', file: file('db'), ...orders },
    { type: 'disk', file: file('disk'), ...orders },
    ...exitInput(),
    { type: 'dokploy', file: file('deploys'), apps: { 'shop/orders': orders } },
  ]).run();
  assert.deepEqual(
    received.map(({ kind, data }) => [kind, data]),
    [
      ['db', { used: 95, capacity: 100, rejected: 2 }],
      ['disk', { mount: 'root', freePct: 7.5 }],
      ['exit', { workload: 'worker', exitCode: 1, planned: false }],
      ['deploy', { release: 'build-20261201T103805123Z', status: 'success' }],
    ],
  );
  assert.doesNotMatch(readFileSync(file('state'), 'utf8'), /CANARY|s3cret/);
});

test('AT31 a proxy minute is sent once, after it ended', async () => {
  add('access', request('10:40:10'));
  const sender = start(traefikInput());
  await sender.run();
  now = at('10:42:14');
  add('access', request('10:41:10'), request('10:41:59'), request('10:42:01'));
  await sender.run();
  assert.equal(received.length, 0);
  now = at('10:42:15');
  await sender.run();
  await sender.run();
  assert.deepEqual(
    received.map(({ at, data }) => [at, Object(data).total]),
    [['2026-12-01T10:41:00Z', 2]],
  );
});

test('AT31 a quiet minute is sent as zeros, a missing log is not', async () => {
  add('access', request('10:40:10'));
  const sender = start(traefikInput());
  await sender.run();
  now = at('10:42:20');
  await sender.run();
  assert.deepEqual(Object(received[0]?.data).total, 0);
  renameSync(file('access'), file('gone'));
  now = at('10:43:20');
  await sender.run();
  await sender.run();
  assert.equal(received.length, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0] ?? '', /ENOENT/);
});

test('AT31 minutes around a log rotation are left out, not undercounted', async () => {
  for (const rotate of [
    () => renameSync(file('access'), file('access.1')),
    () => writeFileSync(file('access'), ''),
  ]) {
    received = [];
    rmSync(file('state'), { force: true });
    writeFileSync(file('access'), '');
    now = at('10:40:30');
    add('access', request('10:40:10'));
    const sender = start(traefikInput());
    await sender.run();
    add('access', request('10:41:10'));
    now = at('10:41:30');
    await sender.run();
    rotate();
    add('access', request('10:41:40'), request('10:41:41'));
    now = at('10:41:50');
    await sender.run();
    add('access', request('10:42:10'));
    now = at('10:44:20');
    await sender.run();
    assert.deepEqual(
      received.map(({ at }) => at),
      ['2026-12-01T10:42:00Z', '2026-12-01T10:43:00Z'],
    );
  }
});

test('AT31 a restart catches up without gaps or repeats', async () => {
  add('access', request('10:40:10'));
  add('exits', exit('10:40:10'));
  const inputs = [...traefikInput(), ...exitInput()];
  await start(inputs).run();
  add('access', request('10:41:10'), request('10:43:10'));
  add('exits', exit('10:43:10'));
  now = at('10:44:20');
  await start(inputs).run();
  const ids = received.map(({ id }) => id);
  assert.equal(new Set(ids).size, 5);
  assert.deepEqual(
    received.filter(({ kind }) => kind === 'proxy').map(({ at }) => at),
    [41, 42, 43].map((minute) => `2026-12-01T10:${minute}:00Z`),
  );
});

test('two equal exits in one second are two events', async () => {
  add('exits', exit('10:40:10'), exit('10:40:10'));
  await start(exitInput()).run();
  assert.equal(new Set(received.map(({ id }) => id)).size, 2);
});

test('a bad line is skipped without quoting it, a half line waits', async () => {
  appendFileSync(file('exits'), '{"CANARY"\n');
  add('exits', { ...exit('10:40:10'), exitCode: 'CANARY' }, exit('10:40:11'));
  appendFileSync(file('exits'), JSON.stringify(exit('10:40:12')));
  const sender = start(exitInput());
  await sender.run();
  assert.equal(received.length, 1);
  assert.equal(logs.length, 1);
  assert.match(logs[0] ?? '', /2 lines .* first at byte 0/);
  assert.doesNotMatch(logs[0] ?? '', /CANARY/);
  appendFileSync(file('exits'), '\n');
  await sender.run();
  assert.equal(received.length, 2);
});

test('AT35 nothing is lost while the server is away, also over a restart', async () => {
  answer = () => 0;
  const sender = start(exitInput());
  add('exits', exit('10:40:01'));
  await sender.run();
  add('exits', exit('10:40:02'));
  await sender.run();
  answer = () => 503;
  now += 61_000;
  await start(exitInput()).run();
  assert.equal(received.length, 0);
  answer = () => 202;
  now += 61_000;
  await start(exitInput()).run();
  assert.deepEqual(
    received.map(({ at }) => at),
    ['2026-12-01T10:40:01Z', '2026-12-01T10:40:02Z'],
  );
});

test('AT77 a backup is still reported after a longer outage', async () => {
  answer = () => 0;
  const event = (kind: string, data: object) =>
    ({
      ...{ v: 1, id: kind, kind, ...orders, at: '2026-12-01T10:40:20Z', data },
    }) as Event;
  const run = { backup: 'dump', status: 'failed', dueHours: 26 };
  const sender = start(exitInput());
  sender.push([
    event('disk', { mount: 'main', freePct: 50 }),
    event('backup', run),
  ]);
  await sender.run();
  now += 40 * 60_000;
  answer = () => 202;
  await sender.run();
  const [{ id, ...sent } = {}, ...rest] = received;
  assert.deepEqual([rest, sender.state.dropped], [[], 1]);
  assert.notEqual(id, 'backup');
  assert.deepEqual(sent, {
    ...{ v: 1, kind: 'backup', ...orders, at: '2026-12-01T11:20:30Z' },
    // When it really ended.
    data: { ...run, endedAt: '2026-12-01T10:40:20Z' },
  });
  assert.ok(isEvent(received[0]));
});

test('the wait between attempts grows to a minute', async () => {
  let attempts = 0;
  answer = () => {
    attempts += 1;
    return 503;
  };
  add('exits', exit('10:40:01'));
  const sender = start(exitInput());
  const waits: number[] = [];
  let last = now;
  for (const end = now + 10 * 60_000; now < end; now += 500) {
    const before = attempts;
    await sender.run();
    if (attempts === before) continue;
    waits.push(now - last);
    last = now;
  }
  assert.ok(attempts > 10 && attempts < 40, `${attempts} attempts`);
  assert.ok((waits[1] ?? 0) <= 1000);
  assert.ok(Math.max(...waits) >= 30_000 && Math.max(...waits) <= 60_500);
  assert.equal(logs.length, 1);
});

test('a refused event does not block the next one, a wrong token does', async () => {
  const answers = [422, 202, 401];
  answer = () => answers.shift() ?? 202;
  add('exits', exit('10:40:01'), exit('10:40:02'), exit('10:40:03'));
  const sender = start(exitInput());
  await sender.run();
  assert.equal(received.length, 1);
  assert.equal(sender.state.refused, 1);
  now += 1000;
  await sender.run();
  assert.equal(received.length, 2);
  assert.doesNotMatch(logs.join('\n'), /s3cret/);
});

test('a full queue drops the oldest events and counts them', async () => {
  answer = () => 0;
  const lines = Array.from({ length: 9 }, (_, i) => exit(`10:40:0${i}`));
  add('exits', ...lines);
  const sender = start(exitInput(), 1000);
  await sender.run();
  const { queue, dropped } = sender.state;
  assert.ok(queue.length > 0 && queue.length < 9);
  assert.equal(queue.length + dropped, 9);
  assert.equal(queue.at(-1)?.at, '2026-12-01T10:40:08Z');
  assert.match(logs.join('\n'), new RegExp(`Dropped ${dropped} old events`));
  now += 31 * 60_000;
  await sender.run();
  assert.equal(sender.state.dropped, 9);
});

test('settings are checked before anything is read', () => {
  const settings = (change: object) =>
    JSON.stringify({
      url: 'https://rasadix.test/v1/events',
      state: '/tmp/state',
      inputs: exitInput(),
      ...change,
    });
  assert.equal(readSettings(settings({})).inputs.length, 1);
  for (const [change, message] of [
    [{ url: 'file:///etc/passwd' }, /url/],
    [{ state: undefined }, /state/],
    [{ inputs: [] }, /inputs/],
    [{ inputs: [{ type: 'exit', ...orders }] }, /file/],
    [{ inputs: [{ type: 'shell', file: 'x', ...orders }] }, /unknown type/],
    [{ inputs: [{ type: 'db', file: 'x' }] }, /no service/],
    [{ inputs: [{ type: 'traefik', file: 'x' }] }, /no service/],
    [{ inputs: [...exitInput(), ...exitInput()] }, /twice/],
  ] as const) {
    assert.throws(() => readSettings(settings(change)), message);
  }
});

test('a state file that cannot be written does not stop the evidence', async () => {
  add('exits', exit('10:40:01'), exit('10:40:02'));
  const sender = new Sender(
    {
      url: 'http://rasadix.test/v1/events',
      state: file('missing/state'),
      inputs: exitInput(),
    },
    'token',
    (line) => logs.push(line),
    () => now,
    server,
  );
  await sender.run();
  await sender.run();
  assert.equal(received.length, 2);
  assert.equal(logs.length, 1);
  assert.match(logs[0] ?? '', /state.*ENOENT/);
});

test('a damaged proxy line costs its own minute only', async () => {
  add('access', request('10:40:10'));
  const sender = start(traefikInput());
  await sender.run();
  add('access', request('10:41:10'), request('10:42:10'));
  appendFileSync(file('access'), '{"StartUTC":"CANARY\n');
  add('access', request('10:42:50'), request('10:43:10'));
  now = at('10:44:20');
  await sender.run();
  add('access', request('10:44:30'));
  now = at('10:45:20');
  await sender.run();
  assert.deepEqual(
    received.map(({ at }) => at),
    [41, 43, 44].map((minute) => `2026-12-01T10:${minute}:00Z`),
  );
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0] ?? '', /CANARY/);
});

test('a very large batch keeps the newest events and counts the rest', async () => {
  const old = `${JSON.stringify(exit('09:00:00'))}\n`;
  writeFileSync(file('exits'), old.repeat(130_000));
  add('exits', exit('10:40:01'));
  const sender = start(exitInput());
  await sender.run();
  assert.equal(received.length, 1);
  assert.equal(sender.state.dropped, 130_000);
});

test('a replaced file is mentioned, because lines may be missing', async () => {
  add('exits', exit('10:40:01'));
  const sender = start(exitInput());
  await sender.run();
  writeFileSync(file('exits'), '');
  add('exits', exit('10:40:09'));
  await sender.run();
  assert.equal(received.length, 2);
  assert.match(logs.join('\n'), /exits: The file was replaced/);
});
