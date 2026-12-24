import assert from 'node:assert/strict';
import { once } from 'node:events';
import { type AddressInfo, createServer } from 'node:net';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { createApp } from '../src/app.js';

// Accepts connections and never answers, like a frozen database.
const silentDatabase = createServer(() => {});
let app: INestApplication;
let baseUrl: string;

before(async () => {
  silentDatabase.listen(0, '127.0.0.1');
  await once(silentDatabase, 'listening');
  const { port } = silentDatabase.address() as AddressInfo;
  app = await createApp({
    port: 0,
    detection: true,
    model: { mode: 'off', apiKey: '', perDay: 20 },
    notifyUrl: '',
    heartbeatUrl: '',
    telegram: null,
    keep: { events: 7, incidents: 30, audits: 90 },
    databaseUrl: `postgresql://app:s3cret-canary@127.0.0.1:${port}/rasadix`,
  });
  await app.listen(0, '127.0.0.1');
  baseUrl = await app.getUrl();
});

after(async () => {
  await app?.close();
  silentDatabase.close();
});

test('is live while the database does not answer', async () => {
  const response = await fetch(`${baseUrl}/live`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('reports not ready within 5 seconds, without details', async () => {
  const response = await fetch(`${baseUrl}/ready`, {
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { status: 'unavailable' });
});

test('accepts no event while the database does not answer', async () => {
  const response = await fetch(`${baseUrl}/v1/events`, {
    method: 'POST',
    headers: { authorization: 'Bearer any' },
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).error, 'unavailable');
});
