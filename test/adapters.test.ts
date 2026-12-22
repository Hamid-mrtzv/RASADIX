import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { mapDokployBuild } from '../adapters/dokploy.js';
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

test('refuses a log that cannot show whether the origin answered', () => {
  const withoutHeader = log.replaceAll('"origin_Date"', '"other"');
  assert.throws(() => summarize(['ok@file'], withoutHeader), /Date=keep/);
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
