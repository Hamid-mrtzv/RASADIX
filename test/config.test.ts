import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';

const DATABASE_URL = 'postgresql://app:s3cret-canary@db:5432/rasadix';

test('reads the port and database URL', () => {
  assert.deepEqual(loadConfig({ PORT: '8080', DATABASE_URL }), {
    port: 8080,
    databaseUrl: DATABASE_URL,
    detection: true,
  });
});

test('detection is on unless it is switched off', () => {
  const detection = (value: string) =>
    loadConfig({ DETECTION: value, DATABASE_URL }).detection;
  assert.equal(detection('on'), true);
  assert.equal(detection('off'), false);
  for (const typo of ['', 'false', 'OFF']) {
    assert.throws(() => detection(typo), /DETECTION/);
  }
});

test('listens on 3100 when no port is set', () => {
  assert.equal(loadConfig({ DATABASE_URL }).port, 3100);
});

for (const [name, url] of [
  ['missing', undefined],
  ['empty', ''],
  ['not a URL', 's3cret-canary'],
  ['for another database', 'mysql://app:s3cret-canary@db/rasadix'],
  ['without a password', 'postgresql://app@db/rasadix'],
  ['badly escaped', 'postgresql://app:%ZZs3cret-canary@db/rasadix'],
  ['without a database name', 'postgresql://app:s3cret-canary@db:5432'],
] as const) {
  test(`rejects a database URL that is ${name}, without printing it`, () => {
    assert.throws(
      () => loadConfig({ DATABASE_URL: url }),
      (error: Error) =>
        /DATABASE_URL/.test(error.message) && !/s3cret/.test(error.message),
    );
  });
}

for (const port of ['', '0', '65536', '31.5', 'abc']) {
  test(`rejects port "${port}"`, () => {
    assert.throws(() => loadConfig({ PORT: port, DATABASE_URL }), /PORT/);
  });
}
