import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { mapDokployBackup, mapDokployBuild } from '../adapters/dokploy.js';
import { summarizeTraefik } from '../adapters/traefik.js';
import { checkMeaning, isEvent } from '../src/events/event.js';

const now = new Date('2026-12-01T10:45:30Z');
const minute = '2026-12-01T10:44:00Z';
const log = readFileSync('fixtures/traefik-access.jsonl', 'utf8');
const orders = { service: 'orders', env: 'stage' };
const summarize = (routers: string[], text = log) =>
  summarizeTraefik(
    text,
    minute,
    Object.fromEntries(routers.map((router) => [router, orders])),
  );

test('keeps origin errors, gateway errors and requests apart', () => {
  // One 200, two 5xx from the app, five from Traefik because no origin answered.
  // The redirect and the unmatched requests never aimed at an origin.
  const [event, ...rest] = summarize([
    'ok@file',
    'app502@file',
    'app503@file',
    'dead@file',
    'nodns@file',
    'slow@file',
    'reset@file',
    'empty@file',
    'redir@file',
  ]);
  assert.equal(rest.length, 0);
  assert.deepEqual(event?.data, {
    total: 8,
    errors: 7,
    upstream5xx: 2,
    gatewayNoOrigin: 5,
  });
  assert.ok(isEvent(event));
  assert.equal(checkMeaning(event, now), null);
});

test('a real 502 from the app is not a gateway error', () => {
  assert.deepEqual(summarize(['app502@file'])[0]?.data, {
    total: 1,
    errors: 1,
    upstream5xx: 1,
    gatewayNoOrigin: 0,
  });
});

test('a service without traffic still reports zeros', () => {
  assert.deepEqual(summarize(['quiet@file'])[0]?.data, {
    total: 0,
    errors: 0,
    upstream5xx: 0,
    gatewayNoOrigin: 0,
  });
});

test('summarizing the same minute twice gives the same event', () => {
  assert.deepEqual(summarize(['ok@file']), summarize(['ok@file']));
});

const lines = log.trim().split('\n');
const without = (field: string, text = log) =>
  text.replaceAll(`"${field}"`, '"dropped"');

for (const [name, text, message] of [
  ['the Date header', without('origin_Date'), /Date=keep/],
  [
    'the Date header, when every request failed',
    without('origin_Date', lines.slice(2, 8).join('\n')),
    /Date=keep/,
  ],
  [
    'the Date header on one 503 from the app',
    [lines[0], without('origin_Date', lines[3])].join('\n'),
    /Date=keep/,
  ],
  ['OriginStatus', without('OriginStatus'), /line 1 .*OriginStatus/],
  ['DownstreamStatus', without('DownstreamStatus'), /DownstreamStatus/],
  ['StartUTC', without('StartUTC'), /line 1 .*StartUTC/],
  ['RouterName', without('RouterName'), /line 1 .*RouterName/],
  ['an object on the line', 'null', /line 1/],
] as const) {
  test(`refuses a log without ${name}`, () => {
    assert.throws(
      () => summarize(['ok@file', 'app502@file', 'app503@file'], text),
      message,
    );
  });
}

test('a WebSocket upgrade needs no Date header', () => {
  const upgrade = without('origin_Date', lines[0]).replace(
    /"(Origin|Downstream)Status": 200/g,
    '"$1Status": 101',
  );
  const [event] = summarize(['ok@file'], `${log}${upgrade}`);
  assert.deepEqual(event?.data, {
    total: 2,
    errors: 0,
    upstream5xx: 0,
    gatewayNoOrigin: 0,
  });
});

test('a broken log line is reported by number, without its content', () => {
  assert.throws(
    () => summarize(['ok@file'], 'TEST_CANARY_NEVER_STORE'),
    (error: Error) =>
      error.message.includes('line 1') && !error.message.includes('CANARY'),
  );
});

const builds = JSON.parse(
  readFileSync('fixtures/dokploy-notifications.json', 'utf8'),
);
const apps = { 'Shop/orders-api': orders };

test('links a Dokploy build to its service and release', () => {
  const event = mapDokployBuild(builds.success, apps);
  assert.ok(isEvent(event));
  assert.equal(checkMeaning(event, now), null);
  assert.equal(event.service, 'orders');
  assert.equal(event.env, 'stage');
  assert.equal(event.at, '2026-12-01T10:40:12Z');
  assert.deepEqual(event.data, {
    release: 'build-20261201T104012345Z',
    status: 'success',
  });
  assert.deepEqual(mapDokployBuild(builds.error, apps)?.data, {
    release: 'build-20261201T104012345Z',
    status: 'failed',
  });
});

test('ignores Dokploy apps and notifications nobody configured', () => {
  assert.equal(mapDokployBuild(builds.success, {}), null);
  assert.equal(mapDokployBuild(builds.success, { constructor: orders }), null);
  assert.equal(mapDokployBuild({ title: 'Test Notification' }, apps), null);
});

test('adapters drop paths, addresses, links and error text', () => {
  const output = JSON.stringify([
    summarize(['ok@file', 'dead@file']),
    mapDokployBuild(builds.success, apps),
    mapDokployBuild(builds.error, apps),
  ]);
  assert.doesNotMatch(output, /CANARY|192\.0\.2|invalid|token/);
});

test('AT77 a Dokploy backup is told with its end, and a build is none', () => {
  const backups = {
    'Shop/orders-db/orders': { ...orders, dueHours: 26 },
    'Shop/orders-api/orders_uploads': { ...orders, dueHours: 170 },
  };
  const of = (name: string) => mapDokployBackup(builds[name], backups);
  const event = of('databaseBackup');
  assert.ok(isEvent(event));
  assert.equal(checkMeaning(event, now), null);
  assert.deepEqual(
    [event.service, event.at, event.data],
    [
      'orders',
      '2026-12-01T10:40:12Z',
      { backup: 'orders', status: 'success', dueHours: 26 },
    ],
  );
  assert.deepEqual(of('databaseBackupError')?.data, {
    ...{ backup: 'orders', status: 'failed', dueHours: 26 },
  });
  assert.deepEqual(of('volumeBackup')?.data, {
    ...{ backup: 'orders_uploads', status: 'success', dueHours: 170 },
  });
  assert.equal(of('success'), null);
  assert.equal(mapDokployBackup(builds.databaseBackup, {}), null);
  assert.equal(mapDokployBuild(builds.databaseBackup, apps), null);
  const all = Object.keys(builds).map(of);
  assert.doesNotMatch(JSON.stringify(all), /CANARY/);
});
