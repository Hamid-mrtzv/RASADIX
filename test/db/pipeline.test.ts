import assert from 'node:assert/strict';
import { once } from 'node:events';
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Logger } from '@nestjs/common';
import type { Input } from '../../adapters/files.js';
import { Sender } from '../../adapters/sender.js';
import { createApp } from '../../src/app.js';
import { createDatabase } from '../../src/database.js';
import type { Kind } from '../../src/events/event.js';
import { webhook } from '../../src/jobs/destination.js';
import { Notifier } from '../../src/jobs/notify.js';
import { Scanner } from '../../src/jobs/scan.js';
import { addSource } from '../../src/sources/sources.js';
import { reset } from './support.js';

const databaseUrl = process.env.DATABASE_URL ?? '';
const db = createDatabase(databaseUrl);
const dir = mkdtempSync(join(tmpdir(), 'rasadix-pipeline-'));
after(async () => {
  rmSync(dir, { recursive: true });
  await db.$disconnect();
});

test('AT31 AT32 files from proxy, host and database become one announced incident', async (t) => {
  Logger.overrideLogger(false);
  await reset(db);
  let now = new Date('2026-12-01T10:39:30Z');
  const clock = () => now;
  const messages: string[] = [];
  const receiver = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    messages.push(body);
    response.end();
  });
  receiver.listen(0, '127.0.0.1');
  await once(receiver, 'listening');
  t.after(() => {
    receiver.closeAllConnections();
    receiver.close();
  });
  const { port } = receiver.address() as AddressInfo;

  const app = await createApp(
    {
      port: 0,
      databaseUrl,
      detection: false,
      model: { mode: 'off', apiKey: '', perDay: 20 },
      notifyUrl: '',
      heartbeatUrl: '',
      telegram: null,
      keep: { events: 7, incidents: 30, audits: 90 },
    },
    clock,
  );
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const url = `${await app.getUrl()}/v1/events`;

  // Three independent sources, each with its own token and its own files.
  const target = { service: 'orders', env: 'stage' };
  const logs: string[] = [];
  const sender = async (id: string, kinds: Kind[], inputs: Input[]) =>
    new Sender(
      { url, state: join(dir, `${id}.state`), inputs },
      await addSource(db, id, { env: 'stage', services: ['orders'], kinds }),
      (line) => logs.push(line),
      () => now.getTime(),
    );
  const file = (name: string) => join(dir, name);
  const add = (name: string, line: object) =>
    appendFileSync(file(name), `${JSON.stringify(line)}\n`);
  const proxied = (at: string, status: number, answered: boolean) =>
    add('access', {
      StartUTC: at,
      RouterName: 'orders@docker',
      OriginStatus: status,
      DownstreamStatus: status,
      RequestPath: '/CANARY',
      request_Cookie: 'CANARY',
      ...(answered && { origin_Date: 'now' }),
    });
  proxied('2026-12-01T10:39:01Z', 200, true);
  const senders = [
    await sender(
      'proxy',
      ['proxy'],
      [
        {
          type: 'traefik',
          file: file('access'),
          routers: { 'orders@docker': target },
        },
      ],
    ),
    await sender(
      'host',
      ['disk'],
      [{ type: 'disk', file: file('disk'), ...target }],
    ),
    await sender('bank', ['db'], [{ type: 'db', file: file('db'), ...target }]),
  ];
  add('disk', { at: 'CANARY' });
  add('db', { at: 'CANARY' });
  for (const each of senders) await each.run();

  for (const minute of [40, 41, 42, 43, 44]) {
    const at = `2026-12-01T10:${minute}:00Z`;
    for (let i = 0; i < 30; i++) proxied(at, i < 9 ? 502 : 200, i >= 9);
    add('disk', { at, mount: 'root', freePct: 5, note: 'CANARY' });
    add('db', { at, used: 95, capacity: 100, rejected: 1, query: 'CANARY' });
    now = new Date(Date.parse(at) + 80_000);
    for (const each of senders) await each.run();
  }
  now = new Date('2026-12-01T10:45:30Z');
  await new Scanner(db, clock, false, true).scan();
  await new Notifier(db, clock, webhook(`http://127.0.0.1:${port}/`)).run();

  const kinds = await db.event.groupBy({ by: ['kind'], _count: true });
  assert.deepEqual(kinds.map(({ kind, _count }) => [kind, _count]).sort(), [
    ['db', 5],
    ['disk', 5],
    ['proxy', 5],
  ]);
  const [incident, ...others] = await db.incident.findMany({
    include: { findings: { include: { evidence: true } } },
  });
  assert.equal(others.length, 0);
  assert.deepEqual(
    [...new Set(incident?.findings.map(({ rule }) => rule))].sort(),
    ['R1', 'R2', 'R4'],
  );
  assert.ok(incident?.findings.every(({ evidence }) => evidence.length > 0));
  // The disk opened it as a warning, and the refused connections made it worse.
  assert.deepEqual(
    messages.map((message) => JSON.parse(message).severity),
    ['warning', 'critical'],
  );

  const stored = JSON.stringify(
    [incident, await db.event.findMany()],
    (_, v) => (typeof v === 'bigint' ? `${v}` : v),
  );
  assert.doesNotMatch(stored + messages + logs, /CANARY/);
});
