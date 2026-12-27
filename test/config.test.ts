import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { loadConfig } from '../src/config.js';
import { createModel } from '../src/explanation/model.js';

const DATABASE_URL = 'postgresql://app:s3cret-canary@db:5432/rasadix';

test('reads the port and database URL', () => {
  assert.deepEqual(loadConfig({ PORT: '8080', DATABASE_URL }), {
    port: 8080,
    databaseUrl: DATABASE_URL,
    detection: true,
    model: {
      mode: 'off',
      apiKey: '',
      perDay: 20,
      ollamaUrl: '',
      ollamaModel: 'qwen2.5:1.5b',
    },
    notifyUrl: '',
    heartbeatUrl: '',
    telegram: null,
    keep: { events: 7, incidents: 30, audits: 90 },
  });
});

test('the model is off unless it is switched on', () => {
  const model = (env: NodeJS.ProcessEnv) =>
    loadConfig({ DATABASE_URL, ...env }).model;
  // A key alone does not switch it on.
  assert.equal(model({ ANTHROPIC_API_KEY: 'k' }).mode, 'off');
  assert.equal(createModel(model({ ANTHROPIC_API_KEY: 'k' })), null);
  assert.equal(createModel(model({ MODEL_MODE: 'fake' }))?.name, 'fake');
  const claude = { MODEL_MODE: 'claude', ANTHROPIC_API_KEY: 'k' };
  assert.equal(createModel(model(claude))?.name, 'claude-opus-5-6');
  for (const typo of ['', 'on', 'CLAUDE']) {
    assert.throws(() => model({ MODEL_MODE: typo }), /MODEL_MODE/);
  }
  for (const count of ['', '0', '-1', '2.5', 'many', '1001']) {
    assert.throws(
      () => model({ MODEL_CALLS_PER_DAY: count }),
      /MODEL_CALLS_PER_DAY/,
    );
  }
});

test('AT25 an empty key keeps the model off and the app running', () => {
  for (const key of [undefined, '']) {
    const env = { DATABASE_URL, MODEL_MODE: 'claude', ANTHROPIC_API_KEY: key };
    assert.equal(createModel(loadConfig(env).model), null);
  }
});

test('a malformed key is refused without printing it', () => {
  assert.throws(
    () => loadConfig({ DATABASE_URL, ANTHROPIC_API_KEY: 's3cret\ncanary' }),
    (error: Error) =>
      /ANTHROPIC_API_KEY/.test(error.message) && !/s3cret/.test(error.message),
  );
});

test('a line added to the example settings does not join the last one', () => {
  assert.match(readFileSync('.env.example', 'utf8'), /\n$/);
});

test('ollama stays off without an address and uses the default 1.5B model', () => {
  const model = (env: NodeJS.ProcessEnv) =>
    loadConfig({ DATABASE_URL, ...env }).model;
  assert.equal(createModel(model({ MODEL_MODE: 'ollama' })), null);
  assert.equal(
    createModel(model({ MODEL_MODE: 'ollama', OLLAMA_URL: '' })),
    null,
  );
  // An address alone does not switch it on.
  assert.equal(
    createModel(model({ OLLAMA_URL: 'http://127.0.0.1:11434' })),
    null,
  );
  assert.equal(
    createModel(
      model({ MODEL_MODE: 'ollama', OLLAMA_URL: 'http://127.0.0.1:11434' }),
    )?.name,
    'qwen2.5:1.5b',
  );
  assert.equal(
    createModel(
      model({
        MODEL_MODE: 'ollama',
        OLLAMA_URL: 'http://127.0.0.1:11434',
        OLLAMA_MODEL: 'llama3.2:1b',
      }),
    )?.name,
    'llama3.2:1b',
  );
});

test('malformed ollama settings are refused without printing them', () => {
  for (const wrong of [
    's3cret-canary',
    'ftp://s3cret.test:11434',
    'http://s3cret@127.0.0.1:11434',
  ]) {
    assert.throws(
      () => loadConfig({ DATABASE_URL, OLLAMA_URL: wrong }),
      (error: Error) =>
        /OLLAMA_URL/.test(error.message) && !/s3cret/.test(error.message),
    );
  }
  for (const wrong of ['s3cret canary', 's3cret\ncanary']) {
    assert.throws(
      () => loadConfig({ DATABASE_URL, OLLAMA_MODEL: wrong }),
      (error: Error) =>
        /OLLAMA_MODEL/.test(error.message) && !/s3cret/.test(error.message),
    );
  }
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

for (const [name, key] of [
  ['NOTIFY_URL', 'notifyUrl'],
  ['HEARTBEAT_URL', 'heartbeatUrl'],
] as const) {
  test(`AT88 ${name} is checked without printing it`, () => {
    const url = (value: string) =>
      loadConfig({ DATABASE_URL, [name]: value })[key];
    assert.equal(url(''), '');
    assert.equal(url('https://hooks.test/s3cret'), 'https://hooks.test/s3cret');
    for (const wrong of [
      's3cret-canary',
      'ftp://hooks.test/s3cret',
      'https://s3cret@hooks.test/',
    ]) {
      assert.throws(
        () => url(wrong),
        ({ message }: Error) =>
          message.includes(name) && !message.includes('s3cret'),
      );
    }
  });
}

test('records are kept for a whole number of days', () => {
  const keep = (env: NodeJS.ProcessEnv) =>
    loadConfig({ DATABASE_URL, ...env }).keep;
  assert.equal(keep({ EVENT_TTL_DAYS: '3' }).events, 3);
  for (const name of [
    'EVENT_TTL_DAYS',
    'INCIDENT_TTL_DAYS',
    'AUDIT_TTL_DAYS',
  ]) {
    for (const wrong of ['', '0', '-1', '1.5', 'week']) {
      assert.throws(() => keep({ [name]: wrong }), new RegExp(name));
    }
  }
});

test('AT59 Telegram needs a token and a chat, and is the only destination', () => {
  const token = '123456:made-up_canary';
  const load = (env: NodeJS.ProcessEnv) => loadConfig({ DATABASE_URL, ...env });
  const both = { TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: '-10042' };
  assert.deepEqual(load(both).telegram, { token, chat: '-10042' });
  // Emptying the token is the switch, so a chat that is left must not stop the app.
  assert.equal(load({ ...both, TELEGRAM_BOT_TOKEN: '' }).telegram, null);
  for (const [wrong, name] of [
    [{ TELEGRAM_BOT_TOKEN: token }, /TELEGRAM_CHAT_ID/],
    // Either would change the address the request goes to.
    [{ ...both, TELEGRAM_BOT_TOKEN: `${token}/x` }, /TELEGRAM_BOT_TOKEN/],
    [{ ...both, TELEGRAM_BOT_TOKEN: `${token}\n` }, /TELEGRAM_BOT_TOKEN/],
    [{ ...both, TELEGRAM_CHAT_ID: 'my canary' }, /TELEGRAM_CHAT_ID/],
    [{ ...both, NOTIFY_URL: 'https://hooks.test/' }, /NOTIFY_URL/],
  ] as [NodeJS.ProcessEnv, RegExp][]) {
    assert.throws(
      () => load(wrong),
      (error: Error) =>
        name.test(error.message) && !/canary/.test(error.message),
    );
  }
});
