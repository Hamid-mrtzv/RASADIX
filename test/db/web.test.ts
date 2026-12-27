import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, test } from 'node:test';
import { type INestApplication, Logger } from '@nestjs/common';
import { createApp } from '../../src/app.js';
import type { Config } from '../../src/config.js';
import { createDatabase } from '../../src/database.js';
import type { Event } from '../../src/events/event.js';
import {
  Prisma,
  type PrismaClient,
} from '../../src/generated/prisma/client.js';
import { Scanner } from '../../src/jobs/scan.js';
import { addSource, enroll } from '../../src/sources/sources.js';
import { addUser, disableUser, resetPassword } from '../../src/web/users.js';
import { replayEvents, reset, storeEvents } from './support.js';

const COOKIE = '__Host-rasadix';
const logs: string[] = [];
let db: PrismaClient;
let app: INestApplication;
let url: string;
let now = new Date('2026-12-01T10:45:30Z');
let operator: Browser;
let viewer: Browser;
const passwords: Record<string, string> = {};

/** The words and the marks of a page without its looks. */
const plain = (text: string) =>
  text.replace(/ class="[^"]*"/g, '').replaceAll(' dateTime=', ' datetime=');

/** No script stands in the page itself, whatever somebody wrote into it. */
const noInlineScript = (text: string) => {
  const scripts = [...text.matchAll(/<script([^>]*)>(.*?)<\/script>/gis)];
  assert.equal(text.match(/<script/gi)?.length, scripts.length);
  for (const [, attributes = '', content] of scripts) {
    if (attributes.includes('type="application/json"')) {
      assert.doesNotThrow(() => JSON.parse(content ?? ''));
    } else {
      assert.match(attributes, /src="\/assets\/app\.js\?v=[0-9a-f]+"/);
      assert.equal(content, '');
    }
  }
};

/** Keeps the cookie and reads the form token, as a browser tab does. */
class Browser {
  cookie = '';
  csrf = '';

  async get(path: string, accept = 'text/html') {
    const response = await fetch(url + path, {
      headers: { accept, cookie: this.cookie },
      redirect: 'manual',
    });
    this.keepCookie(response);
    const text = plain(await response.text());
    this.csrf = /name="csrf" value="([^"]+)"/.exec(text)?.[1] ?? this.csrf;
    return { status: response.status, headers: response.headers, text };
  }
  async json(path: string) {
    const { status, text } = await this.get(path, 'application/json');
    return { status, body: JSON.parse(text) };
  }
  /** Sends a form. Pass `csrf: undefined` to leave the token out. */
  async submit(path: string, fields: Record<string, unknown>) {
    const all = { csrf: this.csrf, ...fields };
    const body = new URLSearchParams();
    for (const [name, value] of Object.entries(all)) {
      if (value !== undefined) body.set(name, String(value));
    }
    const response = await fetch(url + path, {
      method: 'POST',
      headers: { accept: 'text/html', cookie: this.cookie },
      body,
      redirect: 'manual',
    });
    this.keepCookie(response);
    return {
      status: response.status,
      location: response.headers.get('location'),
      text: await response.text(),
    };
  }
  async post(path: string, fields: object) {
    const response = await fetch(url + path, {
      method: 'POST',
      headers: { cookie: this.cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ csrf: this.csrf, ...fields }),
    });
    return { status: response.status, body: await response.json() };
  }
  async login(login: string, password = passwords[login]) {
    await this.get('/login');
    const result = await this.submit('/session', { login, password });
    if (result.status === 303) await this.get('/');
    return result;
  }
  private keepCookie(response: Response) {
    const [set] = response.headers.getSetCookie();
    if (set) this.cookie = set.split(';')[0] ?? '';
  }
}

const at = (time: string) => new Date(`2026-12-01T${time}Z`);

/** Replays one case at 10:45 and returns the incident it opens. */
async function replay(name: string, service = 'orders') {
  await storeEvents(db, replayEvents(name, service));
  now = at('10:45:30');
  await new Scanner(db, () => now).scan();
  return db.incident.findFirstOrThrow({ where: { service } });
}

const addIncident = (service: string, openedAt: Date, state = 'closed') =>
  db.incident.create({
    data: { env: 'stage', service, state, openedAt, seenAt: openedAt },
  });

before(async () => {
  db = createDatabase(process.env.DATABASE_URL ?? '');
  const record = (...parts: unknown[]) => {
    logs.push(parts.map(String).join(' '));
  };
  Logger.overrideLogger({ log: record, warn: record, error: record });
  await db.user.deleteMany();
  for (const [login, role] of [
    ['sara', 'operator'],
    ['ali', 'viewer'],
  ] as const) {
    passwords[login] = await addUser(db, login, role);
  }
  const databaseUrl = process.env.DATABASE_URL ?? '';
  app = await createApp(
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
    () => now,
  );
  await app.listen(0, '127.0.0.1');
  url = await app.getUrl();
});
after(async () => {
  await app?.close();
  await db?.user.deleteMany();
  await db?.$disconnect();
});
beforeEach(async () => {
  now = at('10:45:30');
  await reset(db);
  await db.session.deleteMany();
  operator = new Browser();
  viewer = new Browser();
  assert.equal((await operator.login('sara')).status, 303);
  assert.equal((await viewer.login('ali')).status, 303);
});

test('AT23 nothing but login and health is open to strangers', async () => {
  const { id } = await replay('C01');
  const stranger = new Browser();
  for (const path of ['/', '/sources', `/incidents/${id}`]) {
    const { status, headers } = await stranger.get(path);
    assert.deepEqual([status, headers.get('location')], [303, '/login'], path);
  }
  for (const path of ['', `/${id}`, `/${id}/evidence/1`]) {
    const { status, body } = await stranger.json(`/v1/incidents${path}`);
    assert.deepEqual([status, body.error], [401, 'unauthorized'], path);
  }
  for (const action of ['ack', 'close', 'feedback']) {
    const sent = await stranger.post(`/v1/incidents/${id}/${action}`, {
      version: 1,
    });
    assert.equal(sent.status, 401, action);
  }
  assert.equal((await stranger.get('/live')).status, 200);
});

test('AT23 a viewer reads everything and changes nothing', async () => {
  const { id } = await replay('C01');
  const page = await viewer.get(`/incidents/${id}`);
  assert.equal(page.status, 200);
  assert.doesNotMatch(page.text, /<form[^>]+\/v1\/incidents/);
  const bodies = {
    ack: { version: 1 },
    close: { version: 1, reason: 'fixed' },
    feedback: { version: 1, verdict: 'right' },
  };
  for (const [action, body] of Object.entries(bodies)) {
    const path = `/v1/incidents/${id}/${action}`;
    const { status, body: answer } = await viewer.post(path, body);
    assert.deepEqual([status, answer.error], [403, 'forbidden'], action);
    assert.equal((await viewer.submit(path, body)).status, 403, action);
  }
  const incident = await db.incident.findFirstOrThrow();
  assert.deepEqual([incident.state, incident.version], ['open', 1]);
  assert.equal(await db.audit.count(), 1);
});

test('AT23 a form needs the token of its own session', async () => {
  const { id } = await replay('C01');
  const path = `/v1/incidents/${id}/ack`;
  for (const csrf of [undefined, '', 'wrong', viewer.csrf]) {
    const { status } = await operator.submit(path, { version: 1, csrf });
    assert.equal(status, 403, String(csrf));
  }
  assert.equal((await db.incident.findFirstOrThrow()).state, 'open');
  assert.equal((await operator.submit(path, { version: 1 })).status, 303);

  const stranger = new Browser();
  await stranger.get('/login');
  const password = passwords.sara;
  const login = { login: 'sara', password, csrf: 'wrong' };
  assert.equal((await stranger.submit('/session', login)).status, 403);
  assert.equal((await operator.submit('/logout', { csrf: 'x' })).status, 403);
});

test('AT23 the session cookie is private, new at login and stored as a hash', async () => {
  const browser = new Browser();
  await browser.get('/login');
  const before = browser.cookie;
  const response = await fetch(`${url}/session`, {
    method: 'POST',
    headers: { cookie: before },
    body: new URLSearchParams({
      csrf: browser.csrf,
      login: 'sara',
      password: passwords.sara ?? '',
    }),
    redirect: 'manual',
  });
  const [cookie = ''] = response.headers.getSetCookie();
  for (const flag of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/']) {
    assert.ok(cookie.includes(flag), flag);
  }
  const token = cookie.split(';')[0]?.slice(COOKIE.length + 1) ?? '';
  assert.ok(token.length >= 43);
  assert.ok(!before.includes(token));
  const stored = JSON.stringify([
    await db.session.findMany(),
    await db.user.findMany(),
  ]);
  for (const secret of [token, passwords.sara ?? '']) {
    assert.ok(!stored.includes(secret));
    assert.ok(!logs.join('\n').includes(secret));
  }
});

test('AT23 a wrong password, unknown name or disabled user gets one answer', async () => {
  passwords.gone = await addUser(db, 'gone', 'operator');
  const gone = new Browser();
  await gone.login('gone');
  assert.equal((await gone.get('/')).status, 200);
  await disableUser(db, 'gone');
  assert.equal((await gone.get('/')).status, 303);

  const answers = [];
  for (const [login, password] of [
    ['sara', 'wrong'],
    ['nobody', 'wrong'],
    ['gone', passwords.gone],
  ] as const) {
    const { status, text } = await new Browser().login(login, password);
    answers.push(status, text.replace(/"csrf"( value=|:)"[^"]+"/g, ''));
  }
  assert.equal(answers[0], 401);
  assert.deepEqual(answers.slice(2, 4), answers.slice(0, 2));
  assert.deepEqual(answers.slice(4, 6), answers.slice(0, 2));
});

test('AT23 logout, a new password and 12 hours each end a session', async () => {
  const cookie = operator.cookie;
  assert.equal((await operator.submit('/logout', {})).location, '/login');
  operator.cookie = cookie;
  assert.equal((await operator.get('/')).status, 303);

  await operator.login('sara');
  const old = passwords.sara;
  passwords.sara = await resetPassword(db, 'sara');
  assert.equal((await operator.get('/')).status, 303);
  assert.equal((await operator.login('sara', old)).status, 401);
  assert.equal((await operator.login('sara')).status, 303);

  now = at('22:45:29');
  assert.equal((await operator.get('/')).status, 200);
  now = at('22:45:31');
  assert.equal((await operator.get('/')).status, 303);
});

test('AT19 pages repeat and lose nothing while incidents arrive', async () => {
  // Many share one opening time, so the ID has to break the tie.
  for (let index = 0; index < 23; index++) {
    await addIncident(`s-${index}`, at(index < 15 ? '09:00:00' : '09:01:00'));
  }
  const seen: string[] = [];
  let next: string | null = '';
  while (next !== null) {
    const cursor: string = next && `&cursor=${encodeURIComponent(next)}`;
    const { body } = await viewer.json(`/v1/incidents?limit=5${cursor}`);
    seen.push(...body.items.map(({ service }: { service: string }) => service));
    next = body.next;
    if (seen.length === 5) await addIncident('newcomer', at('09:30:00'));
  }
  assert.equal(seen.length, 23);
  assert.equal(new Set(seen).size, 23);
  const { body } = await viewer.json('/v1/incidents?limit=1');
  assert.equal(body.items[0].service, 'newcomer');

  // The page follows the same cursor.
  const first = await viewer.get('/');
  const link = /href="(\/\?[^"]*cursor=[^"]+)"/.exec(first.text)?.[1];
  assert.equal(link, undefined);
  await addIncident('one', at('08:00:00'));
  await addIncident('two', at('08:00:00'));
  const { text } = await viewer.get('/');
  const more = /href="(\/\?[^"]*cursor=[^"]+)"/.exec(text)?.[1];
  assert.ok(more);
  const second = await viewer.get(more.replaceAll('&amp;', '&'));
  assert.equal(second.text.match(/href="\/incidents\//g)?.length, 1);
});

test('AT19 the list filters by state and service and refuses bad input', async () => {
  await addIncident('orders', at('09:00:00'));
  await addIncident('orders', at('09:10:00'), 'open');
  await addIncident('billing', at('09:20:00'), 'acknowledged');
  const services = async (query: string) => {
    const { body } = await viewer.json(`/v1/incidents?${query}`);
    return body.items.map(
      (item: { service: string; state: string }) =>
        `${item.service}:${item.state}`,
    );
  };
  assert.deepEqual(await services('state=open'), ['orders:open']);
  assert.deepEqual(await services('service=orders'), [
    'orders:open',
    'orders:closed',
  ]);
  assert.deepEqual(await services('service=orders&state=closed'), [
    'orders:closed',
  ]);
  // An empty choice in the form means no filter.
  assert.equal((await services('service=&state=')).length, 3);
  for (const query of [
    'state=none',
    'limit=0',
    'limit=101',
    'limit=x',
    'cursor=x',
    'state=open&state=closed',
  ]) {
    const { status, body } = await viewer.json(`/v1/incidents?${query}`);
    assert.deepEqual([status, body.error], [400, 'invalid_query'], query);
  }
});

test('AT19 the list shows severity, first and last evidence and repeats', async () => {
  await replay('C01');
  const { body } = await viewer.json('/v1/incidents');
  const [{ id, ...item }] = body.items;
  assert.ok(id);
  assert.deepEqual(item, {
    service: 'orders',
    env: 'stage',
    state: 'open',
    version: 1,
    severity: 'critical',
    openedAt: '2026-12-01T10:45:00.000Z',
    firstEvidenceAt: '2026-12-01T10:30:00.000Z',
    lastEvidenceAt: '2026-12-01T10:44:00.000Z',
    rules: ['R1', 'R5'],
    windows: 1,
    staleSource: false,
  });
});

test('AT20 event time, source and delay are shown apart, in order across midnight', async () => {
  // Midnight in Tehran is 20:30 UTC.
  const events = ['20:28', '20:29', '20:30', '20:31'].map(
    (time, index) =>
      ({
        v: 1,
        id: `n-${index}`,
        kind: 'db',
        service: 'orders',
        env: 'stage',
        at: `2026-12-01T${time}:00Z`,
        data: { used: 95, capacity: 100, rejected: 1 },
      }) as Event,
  );
  await storeEvents(db, events.slice(0, 2));
  await storeEvents(db, events.slice(2), { received: at('20:32:40') });
  now = at('20:32:50');
  await new Scanner(db, () => now).scan();
  const { id } = await db.incident.findFirstOrThrow();
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  assert.deepEqual(
    body.findings[0].evidence.map(
      ({ id: _, ...item }: Record<string, unknown>) => item,
    ),
    [
      {
        source: 'test',
        kind: 'db',
        at: '2026-12-01T20:30:00.000Z',
        receivedAt: '2026-12-01T20:32:40.000Z',
        delaySeconds: 100,
        data: { used: 95, capacity: 100, rejected: 1 },
      },
      {
        source: 'test',
        kind: 'db',
        at: '2026-12-01T20:31:00.000Z',
        receivedAt: '2026-12-01T20:32:40.000Z',
        delaySeconds: 40,
        data: { used: 95, capacity: 100, rejected: 1 },
      },
    ],
  );
  const { text } = await viewer.get(`/incidents/${id}`);
  assert.match(
    text,
    /<time datetime="2026-12-01T20:30:00.000Z"[^>]*>[^<]*۱۴۰۵\/۹\/۱۱[^<]*۰۰:۰۰/,
  );
});

test('AT20 a sample that arrives before its minute ends has no delay', async () => {
  const { id } = await replay('C01');
  const evidence = async () =>
    (await viewer.json(`/v1/incidents/${id}`)).body.findings[0].evidence[0];
  const { snapshot } = await db.evidence.findFirstOrThrow();
  const early = { ...Object(snapshot), receivedAt: Object(snapshot).at };
  await db.evidence.updateMany({ data: { snapshot: early } });
  assert.equal((await evidence()).delaySeconds, 0);
});

test('AT21 evidence is only reachable through its own incident', async () => {
  const orders = await replay('C01');
  const billing = await replay('C11', 'billing');
  const { body } = await viewer.json(`/v1/incidents/${orders.id}`);
  assert.deepEqual(
    body.findings.map(
      (item: { rule: string; windowEnd: string; evidence: unknown[] }) => [
        item.rule,
        item.windowEnd,
        item.evidence.length,
      ],
    ),
    [
      ['R1', '2026-12-01T10:45:00.000Z', 2],
      ['R5', '2026-12-01T10:45:00.000Z', 16],
    ],
  );
  const eid = body.findings[0].evidence[0].id;
  const own = await viewer.json(`/v1/incidents/${orders.id}/evidence/${eid}`);
  assert.deepEqual(own.body, {
    ...body.findings[0].evidence[0],
    rule: 'R1',
    resource: 'orders',
    windowEnd: '2026-12-01T10:45:00.000Z',
  });
  for (const path of [
    `${billing.id}/evidence/${eid}`,
    `${orders.id}/evidence/999999999`,
    `${orders.id}/evidence/x`,
    `${orders.id}/evidence/99999999999999999999999`,
    crypto.randomUUID(),
    'x',
  ]) {
    const { status, body } = await viewer.json(`/v1/incidents/${path}`);
    assert.deepEqual([status, body.error], [404, 'not_found'], path);
  }
});

test('AT22 the report explains C01 without a model', async () => {
  const { id } = await replay('C01');
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  assert.equal(body.report.mode, 'rules');
  assert.deepEqual(
    body.report.items.map(({ rule }: { rule: string }) => rule),
    ['R1', 'R5'],
  );
  const { text } = await viewer.get(`/incidents/${id}`);
  for (const part of [
    '۷ اتصال رد شده است',
    'از ۵۰۰ درخواست، ۱۱۰ مورد',
    'ثابت نشده است',
    'سقف استخر',
  ]) {
    assert.ok(text.includes(part), part);
  }
  // Self-contained: nothing is loaded from another host.
  assert.doesNotMatch(text, /(src|href|action)="(https?:)?\/\//);
});

test('AT64 AT66 a broken domain shows its cause and commands to paste', async () => {
  const { id } = await replay('C46', 'shop-web');
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  assert.equal(body.severity, 'critical');
  const [item] = body.report.items;
  assert.deepEqual([item.rule, item.resource], ['R9', 'shop.example.com']);
  assert.equal(body.findings[0].evidence[0].delaySeconds, 5);
  const { text } = await viewer.get(`/incidents/${id}`);
  for (const part of [
    'روی پورت ۳۰۰۰',
    'https://shop.example.com/',
    'name=^shop-web(',
    'RASADIX آن‌ها را اجرا نمی‌کند',
    'مقصد: <bdi>اتصال رد شد',
  ]) {
    assert.ok(text.includes(part), part);
  }
});

test('AT69 a service of a cluster shows its sign and kubectl commands', async () => {
  const { id } = await replay('C65', 'shop-web');
  const { count } = await db.event.updateMany({
    where: { service: 'shop-web', at: at('10:44:00') },
    data: {
      payload: {
        ...{ desired: 2, running: 0, ready: 0, reason: 'image_pull' },
        ...{ app: 'other', object: 'shop/deployment/web' },
      },
    },
  });
  assert.equal(count, 1);
  const { text } = await viewer.get(`/incidents/${id}`);
  for (const part of [
    'چون image آن دریافت نمی‌شود',
    'kubectl -n shop get pods -o wide',
    'kubectl -n shop logs deployment/web',
  ]) {
    assert.ok(text.includes(part), part);
  }
  assert.ok(!text.includes('docker '));
  // The incident is kept longer than the samples, and its evidence with it.
  await db.$executeRaw`UPDATE evidence SET snapshot_json = jsonb_set(
    snapshot_json, '{data,object}', '"shop/deployment/web"')`;
  await db.event.deleteMany();
  const later = await viewer.get(`/incidents/${id}`);
  assert.ok(later.text.includes('kubectl -n shop get pods'));
  await db.$executeRaw`UPDATE evidence SET snapshot_json = snapshot_json #- '{data,object}'`;
  const unsure = await viewer.get(`/incidents/${id}`);
  assert.doesNotMatch(unsure.text, /kubectl|docker (ps|service)/);
});

test('AT22 missing data is named on the page', async () => {
  const { id } = await replay('C01');
  await db.event.deleteMany({ where: { at: at('10:33:00') } });
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  // One baseline minute is gone, so the release can no longer be judged.
  assert.deepEqual(body.report.unknown, [
    {
      rule: 'R5',
      resource: 'orders',
      title: 'افزایش خطا پس از انتشار',
      text: '۱ نمونهٔ دقیقه‌ای پراکسی نرسیده است و منبع فعالی برای آن ثبت نشده است.',
      next: 'برای این داده یک منبع ثبت کنید.',
    },
  ]);
  const { text } = await viewer.get(`/incidents/${id}`);
  assert.ok(text.includes('برای این داده یک منبع ثبت کنید.'));
});

test('AT24 acknowledge, feedback and close are recorded with who and when', async () => {
  const { id } = await replay('C01');
  const findings = await db.finding.findMany();
  const path = `/v1/incidents/${id}`;
  assert.deepEqual((await operator.post(`${path}/ack`, { version: 1 })).body, {
    id,
    state: 'acknowledged',
    version: 2,
  });
  now = at('10:46:00');
  const feedback = { version: 2, verdict: 'wrong', note: ' نقشه اشتباه بود ' };
  assert.deepEqual((await operator.post(`${path}/feedback`, feedback)).body, {
    id,
    state: 'acknowledged',
    version: 2,
  });
  now = at('10:47:00');
  const sent = await operator.submit(`${path}/close`, {
    version: 2,
    reason: 'fixed',
  });
  assert.deepEqual([sent.status, sent.location], [303, `/incidents/${id}`]);

  const { body } = await viewer.json(path);
  assert.deepEqual([body.state, body.version], ['closed', 3]);
  assert.deepEqual(body.history.slice(1), [
    {
      at: '2026-12-01T10:45:30.000Z',
      actor: 'sara',
      action: 'acknowledged',
      detail: { version: 2 },
    },
    {
      at: '2026-12-01T10:46:00.000Z',
      actor: 'sara',
      action: 'feedback',
      detail: {
        version: 2,
        about: 'rules',
        verdict: 'wrong',
        note: 'نقشه اشتباه بود',
      },
    },
    {
      at: '2026-12-01T10:47:00.000Z',
      actor: 'sara',
      action: 'closed',
      detail: { version: 3, reason: 'fixed' },
    },
  ]);
  assert.deepEqual(await db.finding.findMany(), findings);
});

test('AT24 a stale tab gets a conflict and a way back', async () => {
  const { id } = await replay('C01');
  const path = `/v1/incidents/${id}`;
  await operator.post(`${path}/ack`, { version: 1 });
  const close = { version: 1, reason: 'fixed' };
  const stale = await operator.submit(`${path}/close`, close);
  assert.equal(stale.status, 409);
  assert.ok(stale.text.includes(`href="/incidents/${id}"`));
  const feedback = { version: 1, verdict: 'right' };
  const answer = await operator.post(`${path}/feedback`, feedback);
  assert.deepEqual([answer.status, answer.body.error], [409, 'stale_version']);
  assert.equal((await db.incident.findFirstOrThrow()).state, 'acknowledged');
  assert.equal(await db.audit.count(), 2);
});

test('AT24 malformed actions are refused', async () => {
  const { id } = await replay('C01');
  for (const [action, body, status, error] of [
    ['ack', {}, 400, 'invalid_version'],
    ['ack', { version: '1.5' }, 400, 'invalid_version'],
    ['ack', { version: 1e20 }, 400, 'invalid_version'],
    ['close', { version: 1 }, 422, 'reason_required'],
    ['close', { version: 1, reason: { a: 1 } }, 422, 'reason_required'],
    ['close', { version: 1, reason: 'x'.repeat(501) }, 422, 'text_too_long'],
    ['feedback', { version: 1, verdict: 'maybe' }, 422, 'invalid_verdict'],
    [
      'feedback',
      { version: 1, verdict: 'right', note: 'x'.repeat(501) },
      422,
      'text_too_long',
    ],
  ] as const) {
    const sent = await operator.post(`/v1/incidents/${id}/${action}`, body);
    assert.deepEqual([sent.status, sent.body.error], [status, error]);
  }
  const missing = `/v1/incidents/${crypto.randomUUID()}`;
  for (const [action, body] of [
    ['ack', { version: 1 }],
    ['feedback', { version: 1, verdict: 'right' }],
  ] as const) {
    assert.equal(
      (await operator.post(`${missing}/${action}`, body)).status,
      404,
    );
  }
});

test('text from people is escaped and never logged', async () => {
  const { id } = await replay('C01');
  const attack = `<script>alert("CANARY")</script>'"&`;
  const path = `/v1/incidents/${id}`;
  await operator.submit(`${path}/feedback`, {
    version: 1,
    verdict: 'unsure',
    note: attack,
  });
  await operator.submit(`${path}/close`, { version: 1, reason: attack });
  const { text, headers } = await viewer.get(`/incidents/${id}`);
  noInlineScript(text);
  assert.equal(text.match(/&lt;script&gt;alert\(&quot;CANARY/g)?.length, 3);
  assert.match(
    headers.get('content-security-policy') ?? '',
    /default-src 'none'; script-src 'self';/,
  );
  assert.equal(headers.get('cache-control'), 'no-store');
  assert.equal(headers.get('x-content-type-options'), 'nosniff');
  const login = await new Browser().login(attack, attack);
  noInlineScript(login.text);
  const search = await viewer.get(`/?state=${encodeURIComponent(attack)}`);
  assert.equal(search.status, 400);
  assert.doesNotMatch(search.text, /CANARY/);
  assert.ok(!logs.join('\n').includes('CANARY'));
});

test('sources show when they last reported and which are stale', async () => {
  await replay('C01');
  await db.source.updateMany({ data: { disabledAt: now } });
  /** `seen` says when the last event of each kind arrived. */
  const source = async (
    id: string,
    kinds: Event['kind'][],
    seen: Partial<Record<Event['kind'], string>>,
    disabled = false,
  ) => {
    await db.source.create({
      data: {
        id,
        tokenHash: `hash-${id}`,
        scopes: { env: 'stage', services: [id], kinds },
        lastSeenAt: at('10:45:29'),
        disabledAt: disabled ? at('09:00:00') : null,
      },
    });
    for (const [kind, time] of Object.entries(seen)) {
      const event = { id: `${id}-${kind}`, kind, service: id, env: 'stage' };
      await storeEvents(
        db,
        [{ v: 1, ...event, at: '2026-12-01T10:30:00Z', data: {} } as Event],
        { source: id, received: at(time) },
      );
    }
  };
  await source('fresh', ['proxy', 'exit'], { proxy: '10:42:30' });
  await source('deploys', ['deploy', 'exit'], {});
  await source('off', ['proxy'], {}, true);
  await source('old', ['db'], { db: '10:42:29' });
  await source('never', ['disk'], {});
  // Neither an exit nor another sample speaks for the silent proxy.
  await source('half', ['proxy', 'disk', 'exit'], {
    disk: '10:45:20',
    exit: '10:45:20',
  });

  const { text } = await viewer.get('/sources');
  const states = Object.fromEntries(
    [...text.matchAll(/data-source="([^"]+)" data-state="([^"]+)"/g)].map(
      ([, id, state]) => [id, state],
    ),
  );
  assert.deepEqual(states, {
    deploys: 'irregular',
    fresh: 'fresh',
    half: 'stale',
    never: 'stale',
    off: 'disabled',
    old: 'stale',
    test: 'disabled',
  });
  assert.match(text, /data-missing="half\/proxy"/);
  assert.doesNotMatch(text, /data-missing="half\/disk"/);
  assert.doesNotMatch(text, /hash-/);
});

test('the page keeps the severity the list shows', async () => {
  const { id } = await replay('C01');
  now = at('10:46:30');
  await new Scanner(db, () => now).scan();
  const [item] = (await viewer.json('/v1/incidents')).body.items;
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  assert.deepEqual([item.severity, body.severity], ['critical', 'critical']);
  // The latest finding alone is milder, because a proxy minute is missing.
  assert.equal(body.findings[0].severity, 'warning');
  assert.match((await viewer.get(`/incidents/${id}`)).text, /بحرانی/);
});

test('AT20 the page shows the last release and when it went out', async () => {
  const { id } = await replay('C01');
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  const deploy = await db.event.findFirstOrThrow({ where: { kind: 'deploy' } });
  assert.deepEqual(body.lastRelease, {
    release: 'rel-v2',
    at: deploy.at.toISOString(),
  });
  assert.match((await viewer.get(`/incidents/${id}`)).text, /آخرین انتشار/);
});

test('input the database cannot store is refused, not a server error', async () => {
  const { id } = await replay('C01');
  const cursor = (text: string) => Buffer.from(text).toString('base64url');
  for (const [path, status] of [
    ['/v1/incidents?service=%00', 400],
    [`/v1/incidents?cursor=${cursor(`2026-12-01T10:45:00.000Z|\0`)}`, 400],
    [
      `/v1/incidents?cursor=${cursor(`-005000-01-01T00:00:00.000Z|${id}`)}`,
      400,
    ],
    ['/v1/incidents/%00', 404],
    ['/v1/incidents/%00/evidence/1', 404],
  ] as const) {
    assert.equal((await viewer.json(path)).status, status, path);
  }
  const ack = await operator.post('/v1/incidents/%00/ack', { version: 1 });
  assert.equal(ack.status, 404);
  for (const text of ['a\0', '\ud800']) {
    const path = `/v1/incidents/${id}`;
    const note = { version: 1, verdict: 'right', note: text };
    assert.equal((await operator.post(`${path}/feedback`, note)).status, 422);
    const reason = { version: 1, reason: text };
    assert.equal((await operator.post(`${path}/close`, reason)).status, 422);
  }
  // Looks empty, so it is not a reason.
  const blank = { version: 1, reason: '\u200b' };
  const closed = await operator.post(`/v1/incidents/${id}/close`, blank);
  assert.equal(closed.body.error, 'reason_required');
  assert.equal((await new Browser().login('a\0', 'x')).status, 401);
});

test('a note may have as many characters as the form allows', async () => {
  const { id } = await replay('C01');
  const note = `${'x'.repeat(480)}${'\r\n'.repeat(10)}${'x'.repeat(10)}`;
  const sent = await operator.submit(`/v1/incidents/${id}/feedback`, {
    version: 1,
    verdict: 'right',
    note,
  });
  assert.equal(sent.status, 303);
});

test('AT24 feedback waits for a change in progress and then loses', async () => {
  const { id } = await replay('C01');
  let answer: Promise<{ status: number }> | undefined;
  await db.$transaction(async (tx) => {
    await tx.incident.update({ where: { id }, data: { version: 2 } });
    const body = { version: 1, verdict: 'right' };
    answer = operator.post(`/v1/incidents/${id}/feedback`, body);
    await new Promise((resolve) => setTimeout(resolve, 300));
  });
  assert.equal((await answer)?.status, 409);
  assert.equal(await db.audit.count({ where: { action: 'feedback' } }), 0);
});

test('logging in again ends the session it replaces', async () => {
  const old = operator.cookie;
  await operator.login('sara');
  assert.notEqual(operator.cookie, old);
  operator.cookie = old;
  assert.equal((await operator.get('/')).status, 303);
});

test('a database failure after the session check is a 503', async () => {
  const { id } = await replay('C01');
  await db.$transaction(
    async (tx) => {
      await tx.$executeRaw`LOCK TABLE finding, incident`;
      const answers = Promise.all([
        viewer.get(`/incidents/${id}`),
        operator.post(`/v1/incidents/${id}/ack`, { version: 1 }),
      ]);
      // Idle transactions are ended after two seconds, so keep this one busy.
      for (let index = 0; index < 8; index++) {
        await tx.$executeRaw`SELECT pg_sleep(0.4)`;
      }
      const [page, ack] = await answers;
      assert.deepEqual([page.status, ack.status], [503, 503]);
    },
    { timeout: 15_000 },
  );
});

test('a service that went silent is marked even if its source still reports', async () => {
  await db.source.create({
    data: {
      id: 'shared',
      tokenHash: 'shared',
      scopes: { env: 'stage', services: ['orders', 'billing'], kinds: ['db'] },
      lastSeenAt: at('10:52:00'),
    },
  });
  await replay('C01');
  const stale = async () =>
    (await viewer.json('/v1/incidents')).body.items[0].staleSource;
  assert.equal(await stale(), false);
  now = at('10:52:30');
  assert.equal(await stale(), true);
});

test('AT51 a discovering source is judged by all it reports', async () => {
  await replay('C01');
  await db.source.create({
    data: {
      id: 'collector',
      tokenHash: 'collector',
      // Counting connections is optional, so nobody waits for it.
      scopes: {
        ...{ env: 'stage', services: ['*'], kinds: ['state', 'disk', 'db'] },
      },
    },
  });
  const report = (kind: string, service: string) =>
    storeEvents(
      db,
      [
        {
          ...{ v: 1, id: kind, kind, service, env: 'stage' },
          ...{ at: '2026-12-01T10:44:00Z', data: {} },
        } as Event,
      ],
      { source: 'collector', received: at('10:45:10') },
    );
  const seen = async () => {
    const { text } = await viewer.get('/sources');
    const { body } = await viewer.json('/v1/incidents');
    return [
      /data-source="collector" data-state="([^"]+)"/.exec(text)?.[1],
      [...text.matchAll(/data-missing="([^"]+)"/g)].map(([, it]) => it),
      body.items[0].staleSource,
    ];
  };
  await report('state', 'shop-api');
  assert.deepEqual(await seen(), ['stale', ['*/disk'], true]);
  await report('disk', 'host');
  assert.deepEqual(await seen(), ['fresh', [], false]);
});

test('a collector in Kubernetes is not stale for want of a disk', async () => {
  await replay('C01');
  const manifest = readFileSync('ops/kubernetes/enroll.yaml', 'utf8');
  const kinds = [...manifest.matchAll(/--kind=(\w+)/g)].map(
    ([, it = '']) => it,
  );
  // An older version enrolled it with every kind.
  const token = await enroll(db, 'collector', 'stage', '');
  assert.equal(await enroll(db, 'collector', 'stage', token, kinds), token);
  const report = (minute: string) =>
    storeEvents(
      db,
      [
        {
          ...{ v: 1, id: minute, kind: 'state', service: 'shop-api' },
          ...{ env: 'stage', at: `2026-12-01T${minute}:00Z`, data: {} },
        } as Event,
      ],
      { source: 'collector', received: at(`${minute}:10`) },
    );
  const seen = async () => {
    const { text } = await viewer.get('/sources');
    const { body } = await viewer.json('/v1/incidents');
    return [
      /data-source="collector" data-state="([^"]+)"/.exec(text)?.[1],
      [...text.matchAll(/data-missing="([^"]+)"/g)].map(([, it]) => it),
      body.items[0].staleSource,
    ];
  };
  await report('10:45');
  assert.deepEqual(await seen(), ['fresh', [], false]);
  now = at('10:48:30');
  assert.deepEqual(await seen(), ['stale', ['*/state'], true]);
});

test('empty lists and corrected incidents say what they are', async () => {
  await addIncident('orders', at('09:00:00'));
  const { text } = await viewer.get('/?state=open');
  assert.match(text, /با این فیلتر/);
  assert.doesNotMatch(text, /رخدادی ثبت نشده/);

  const { id } = await replay('C15');
  await db.finding.updateMany({ data: { supersededAt: now } });
  const { body } = await viewer.json('/v1/incidents?state=open');
  assert.equal(body.items[0].severity, null);
  assert.match((await viewer.get(`/incidents/${id}`)).text, /دیگر برقرار نیست/);
});

test('pages do not reload by themselves', async () => {
  for (const path of ['/', '/status', '/sources']) {
    assert.doesNotMatch((await viewer.get(path)).text, /http-equiv="refresh"/);
  }
});

test('AT22 missing data names the source that should have sent it', async () => {
  const { id } = await replay('C01');
  await db.event.deleteMany({ where: { at: at('10:33:00') } });
  const scopes = { env: 'stage', services: ['orders'], kinds: ['proxy'] };
  await db.source.createMany({
    data: [
      { id: 'web-proxy', tokenHash: 'a', scopes },
      { id: 'retired', tokenHash: 'b', scopes, disabledAt: now },
    ],
  });
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  assert.equal(
    body.report.unknown[0].text,
    '۱ نمونهٔ دقیقه‌ای پراکسی از منبع web-proxy نرسیده است.',
  );
});

/** Runs `work` against an app of its own with another model setting. */
async function withModel(
  model: Config['model'],
  work: () => Promise<void>,
  detection = false,
) {
  const databaseUrl = process.env.DATABASE_URL ?? '';
  const other = await createApp(
    {
      port: 0,
      databaseUrl,
      detection,
      model,
      notifyUrl: '',
      heartbeatUrl: '',
      telegram: null,
      keep: { events: 7, incidents: 30, audits: 90 },
    },
    () => now,
  );
  await other.listen(0, '127.0.0.1');
  const usual = url;
  url = await other.getUrl();
  try {
    await work();
  } finally {
    url = usual;
    await other.close();
  }
}
const FAKE: Config['model'] = { mode: 'fake', apiKey: '', perDay: 20 };
const settled = async () => {
  for (let tries = 0; tries < 100; tries++) {
    const row = await db.explanation.findFirst({
      where: { finishedAt: { not: null } },
    });
    if (row) return row;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return assert.fail('the question was never settled');
};
/** An incident whose first revision still waits for the model. */
const waiting = async (name = 'C01') => {
  const { id } = await replay(name);
  await db.explanation.create({
    data: { incidentId: id, revision: 1, createdAt: now },
  });
  return id;
};
const SUGGESTED = 'ترتیب پیشنهادی بررسی';

test('AT25 an accepted order is shown beside the same facts', async () => {
  const id = await waiting();
  const path = `/v1/incidents/${id}`;
  const before = (await viewer.json(path)).body.report;
  assert.deepEqual([before.mode, before.explanation], ['rules', null]);
  await withModel(FAKE, async () => {
    await settled();
    const { report } = (await viewer.json(path)).body;
    assert.deepEqual(report.items, before.items);
    assert.deepEqual(report.unknown, before.unknown);
    assert.equal(report.mode, 'model');
    assert.deepEqual(
      report.explanation.items.map(
        ({ rule, check }: { rule: string; check: string }) => [rule, check],
      ),
      [
        ['R1', 'POOL_BUDGET'],
        ['R5', 'TRAFFIC_SHIFT'],
      ],
    );
    for (const { evidence } of report.explanation.items) {
      for (const eid of evidence) {
        assert.equal(
          (await viewer.json(`${path}/evidence/${eid}`)).status,
          200,
        );
      }
    }
    const { text } = await viewer.get(`/incidents/${id}`);
    assert.ok(text.includes(SUGGESTED));
    assert.ok(text.includes('تغییر حجم و نوع ترافیک'));
  });
  // Switched off again, the stored order disappears at once.
  assert.deepEqual((await viewer.json(path)).body.report, before);
  const { text } = await viewer.get(`/incidents/${id}`);
  assert.ok(!text.includes(SUGGESTED));
});

test('AT28 the page is complete while the model waits and after it failed', async () => {
  const id = await waiting();
  await withModel({ ...FAKE, perDay: 1 }, async () => {
    await settled();
    // Later than the first look for work, so this one stays in its state.
    await db.explanation.updateMany({
      data: { state: 'running', items: Prisma.DbNull, reservedAt: now },
    });
    const early = await viewer.get(`/incidents/${id}`);
    assert.ok(early.text.includes('مدل هنوز ترتیبی پیشنهاد نداده است'));
    await db.explanation.updateMany({
      data: { state: 'fallback', reason: 'timeout' },
    });
    const late = await viewer.get(`/incidents/${id}`);
    assert.ok(late.text.includes('مدل به‌موقع پاسخ نداد'));
    for (const { text } of [early, late]) {
      assert.ok(text.includes('فشار ظرفیت اتصال بانک'));
      assert.ok(text.includes('افزایش خطا پس از انتشار'));
      assert.ok(!text.includes(SUGGESTED));
    }
  });
});

test('AT25 without a key the app runs, says so and cancels what waits', async () => {
  const id = await waiting();
  logs.length = 0;
  await withModel({ ...FAKE, mode: 'claude' }, async () => {
    assert.equal((await settled()).reason, 'model_off');
    const page = await viewer.get(`/incidents/${id}`);
    assert.equal(page.status, 200);
    assert.ok(page.text.includes('فشار ظرفیت اتصال بانک'));
    const { text } = await viewer.get('/sources');
    assert.match(text, /data-model="off"/);
    assert.ok(text.includes('کلید آن تنظیم نشده است'));
  });
  assert.match(logs.join('\n'), /ANTHROPIC_API_KEY is empty/);
});

test('without an address ollama is off, and the log names that setting', async () => {
  logs.length = 0;
  await withModel({ ...FAKE, mode: 'ollama' }, async () => {
    const { text } = await viewer.get('/sources');
    assert.match(text, /data-model="off"/);
    assert.ok(text.includes('نشانی آن تنظیم نشده است'));
  });
  assert.match(logs.join('\n'), /OLLAMA_URL is empty/);
  assert.doesNotMatch(logs.join('\n'), /ANTHROPIC_API_KEY/);
});

test('the sources page shows the model, the queue and the calls of today', async () => {
  const off = await viewer.get('/sources');
  assert.match(off.text, /data-model="off"/);
  await waiting();
  await withModel(FAKE, async () => {
    await settled();
    const { text } = await viewer.get('/sources');
    assert.match(text, /data-model="fake"/);
    assert.ok(text.includes('۱ از ۲۰'));
    assert.ok(text.includes('پذیرفته شد'));
  });
});

test('a scan in the running app queues a question only when the model is on', async () => {
  const run = (model: Config['model']) =>
    withModel(
      model,
      async () => {
        for (let tries = 0; tries < 100; tries++) {
          if (await db.incident.count()) return;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
      },
      true,
    );
  await storeEvents(db, replayEvents('C01', 'orders'));
  await run({ ...FAKE, mode: 'off' });
  assert.deepEqual(
    [await db.incident.count(), await db.explanation.count()],
    [1, 0],
  );
  await reset(db);
  await storeEvents(db, replayEvents('C01', 'orders'));
  await run(FAKE);
  assert.deepEqual(
    [await db.incident.count(), await db.explanation.count()],
    [1, 1],
  );
});

test('the model is judged apart from the rules', async () => {
  const id = await waiting();
  const path = `/v1/incidents/${id}/feedback`;
  const opinion = { version: 1, about: 'model', verdict: 'wrong' };
  const early = await operator.post(path, opinion);
  assert.deepEqual([early.status, early.body.error], [422, 'no_explanation']);
  const other = await operator.post(path, { ...opinion, about: 'canary' });
  assert.deepEqual([other.status, other.body.error], [422, 'invalid_subject']);
  await withModel(FAKE, async () => {
    await settled();
    const { text } = await operator.get(`/incidents/${id}`);
    assert.match(text, /name="about" value="rules"/);
    assert.match(text, /name="about" value="model"/);
    assert.equal((await operator.submit(path, opinion)).status, 303);
    const after = await operator.get(`/incidents/${id}`);
    assert.ok(after.text.includes('ترتیب پیشنهادی مدل: نادرست'));
  });
  const { detail } = await db.audit.findFirstOrThrow({
    where: { action: 'feedback' },
  });
  assert.deepEqual(detail, {
    version: 1,
    about: 'model',
    revision: 1,
    verdict: 'wrong',
  });
  // Without the model there is nothing to judge on the page.
  const { text } = await operator.get(`/incidents/${id}`);
  assert.doesNotMatch(text, /value="model"/);
});

test('AT33 refused events are counted by source and reason, without content', async () => {
  const token = await addSource(db, 'counted', {
    env: 'stage',
    services: ['orders'],
    kinds: ['exit'],
  });
  const send = async (body: string, bearer = token) =>
    (
      await fetch(`${url}/v1/events`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${bearer}`,
          'content-type': 'application/json',
        },
        body,
      })
    ).status;
  const exit = {
    v: 1,
    id: 'e-1',
    kind: 'exit',
    service: 'orders',
    env: 'stage',
    at: '2026-12-01T10:45:00Z',
    data: { workload: 'w', exitCode: 1, planned: true },
  };
  const counts = async () => {
    const { items } = (await viewer.json('/v1/status')).body.rejected;
    return Object.fromEntries(
      items.map((item: { source: string; code: string; count: number }) => [
        `${item.source}/${item.code}`,
        item.count,
      ]),
    );
  };
  const before = await counts();
  assert.equal(await send(JSON.stringify(exit)), 202);
  assert.equal(await send('{"CANARY'), 400);
  assert.equal(await send(JSON.stringify(exit), 'CANARY'), 401);
  const other = JSON.stringify({ ...exit, service: 'CANARY' });
  assert.equal(await send(other), 403);
  assert.equal(await send(other), 403);
  const after = await counts();
  const rise = (key: string) => (after[key] ?? 0) - (before[key] ?? 0);
  assert.equal(rise('null/invalid_json'), 1);
  assert.equal(rise('null/unauthorized'), 1);
  assert.equal(rise('counted/out_of_scope'), 2);
  const { text } = await viewer.get('/sources');
  assert.match(text, /data-rejected="out_of_scope"/);
  assert.ok(text.includes('خارج از دامنهٔ منبع'));
  assert.ok(!text.includes('CANARY'));
});

test('AT33 the sources page shows waiting work and failed notifications', async () => {
  const { id } = await replay('C01');
  const row = (revision: number, state: string, error: string | null) =>
    db.notification.create({
      data: {
        incidentId: id,
        revision,
        payload: {},
        state,
        error,
        attempts: 4,
        createdAt: at('10:40:00'),
        dueAt: now,
      },
    });
  await row(1, 'queued', null);
  await row(2, 'failed', 'http_500');
  await row(3, 'sent', null);
  const { notifications } = (await viewer.json('/v1/status')).body;
  assert.deepEqual(notifications, {
    on: false,
    waiting: 1,
    oldest: '2026-12-01T10:40:00.000Z',
    failed: 1,
    problems: [
      { incidentId: id, state: 'failed', attempts: 4, error: 'http_500' },
    ],
  });
  const { text } = await viewer.get('/sources');
  assert.match(text, /data-notification="failed"/);
  assert.ok(text.includes('http_500'));
});

test('AT60 the sources page shows when a collector was silent', async () => {
  const silence = (from: string, to: string | null, error?: string) =>
    db.silence.create({
      data: {
        sourceId: 'test',
        startedAt: at(from),
        endedAt: to && at(to),
        notification: {
          create: {
            payload: {},
            state: error ? 'failed' : 'sent',
            error: error ?? null,
            createdAt: now,
            dueAt: now,
          },
        },
      },
    });
  const empty = await viewer.get('/sources');
  assert.doesNotMatch(empty.text, /data-silence/);
  await silence('08:00:00', '08:20:00');
  await silence('10:20:00', null, 'http_500');
  const { silences } = (await viewer.json('/v1/status')).body;
  assert.deepEqual(silences, [
    {
      sourceId: 'test',
      startedAt: '2026-12-01T10:20:00.000Z',
      endedAt: null,
    },
    {
      sourceId: 'test',
      startedAt: '2026-12-01T08:00:00.000Z',
      endedAt: '2026-12-01T08:20:00.000Z',
    },
  ]);
  const { text } = await viewer.get('/sources');
  assert.match(text, /data-silence="open"[\s\S]*data-silence="over"/);
  // Its failed message has no incident to link to.
  assert.match(text, /data-notification="failed"/);
  assert.doesNotMatch(text, /incidents\/null/);
});

test('AT33 the status needs a session', async () => {
  const response = await fetch(`${url}/v1/status`);
  assert.equal(response.status, 401);
});

/** One state sample a minute from 10:40, as a collector sends them. */
const watch = (
  service: string,
  [desired, running, ready]: [number | null, number, number],
  count = 5,
) =>
  storeEvents(
    db,
    Array.from({ length: count }, (_, index) => ({
      ...{ v: 1, id: `${service}-${index}`, kind: 'state', service },
      ...{ env: 'stage', at: `2026-12-01T10:${40 + index}:00Z` },
      data: { desired, running, ready, reason: 'none', app: 'other' },
    })) as Event[],
    { source: 'collector' },
  );
const collector = (lastSeenAt: Date | null) =>
  db.source.create({
    data: {
      id: 'collector',
      tokenHash: 'collector',
      scopes: { env: 'stage', services: ['*'], kinds: ['state'] },
      lastSeenAt,
    },
  });
const rows = (text: string) =>
  [...text.matchAll(/data-service="([^"]+)" data-state="([^"]+)"/g)].map(
    ([, service, state]) => `${service} ${state}`,
  );

test('AT55 the status page says what is broken, unknown, off and healthy', async () => {
  await collector(at('10:45:20'));
  await watch('api', [2, 0, 0]);
  await watch('job', [null, 0, 0]);
  await watch('old', [0, 0, 0]);
  await watch('web', [2, 2, 2]);
  await new Scanner(db, () => now).scan();
  const { id } = await db.incident.findFirstOrThrow();
  const { status, text } = await viewer.get('/status');
  assert.equal(status, 200);
  assert.deepEqual(rows(text), [
    'api broken',
    'job unknown',
    'old off',
    'web healthy',
  ]);
  assert.ok(text.includes(`href="/incidents/${id}"`));
  assert.ok(text.includes('خاموش بودن سرویس'));
  assert.ok(text.includes('معلوم نیست باید در حال اجرا باشد یا نه'));
  // Healthy is only as good as what was looked at, so the page says what that is.
  assert.match(text, /چه چیزی بررسی می‌شود/);
  assert.match(text, /دامنه‌ای که جمع‌کننده نمی‌شناسد بررسی نمی‌شود/);
  assert.doesNotMatch(text, /role="alert"/);

  const { body } = await viewer.json('/v1/status/services');
  assert.deepEqual(
    body.services.map(({ state }: { state: string }) => state),
    ['broken', 'unknown', 'off', 'healthy'],
  );
});

test('AT55 AT60 the status page announces a silent collector and calls nothing healthy', async () => {
  await collector(at('10:45:05'));
  await watch('web', [1, 1, 1]);
  assert.deepEqual(rows((await viewer.get('/status')).text), ['web healthy']);
  now = at('10:48:04');
  assert.doesNotMatch((await viewer.get('/status')).text, /role="alert"/);
  now = at('10:48:30');
  const { text } = await viewer.get('/status');
  assert.match(text, /role="alert".*collector.*2026-12-01T10:45:05/);
  assert.deepEqual(rows(text), ['web unknown']);
});

test('AT55 an empty status page does not claim health', async () => {
  const { text } = await viewer.get('/status');
  assert.match(text, /به معنی سالم بودن نیست/);
  await collector(null);
  assert.match((await viewer.get('/status')).text, /هنوز چیزی نفرستاده/);
});

test('AT55 the status needs a session', async () => {
  const stranger = new Browser();
  assert.equal((await stranger.get('/status')).status, 303);
  assert.equal((await fetch(`${url}/v1/status/services`)).status, 401);
});

test('AT55 the names on the status page are escaped', async () => {
  await collector(now);
  // Intake refuses such a name, so it is written past it.
  await watch('<b>x</b>', [1, 1, 1]);
  const { text } = await viewer.get('/status');
  assert.doesNotMatch(text, /<b>x/);
  assert.match(text, /&lt;b&gt;x/);
});

const say = (kind: string, clock: string, data: object, service = 'orders') =>
  ({
    ...{ v: 1, id: `say-${kind}-${clock}-${JSON.stringify(data).length}` },
    ...{ kind, service, env: 'stage', at: `2026-12-01T${clock}Z`, data },
  }) as Event;

test('AT73 an incident shows what changed around it, and calls nothing the cause', async () => {
  const state = (
    clock: string,
    desired: number | null,
    image: string,
    tag: string,
  ) =>
    say('state', clock, {
      ...{ desired, running: 2, ready: 2, reason: 'none' },
      ...{ app: 'other', image: image.repeat(12), tag },
    });
  const stop = (clock: string) =>
    say('exit', clock, { workload: 'orders-1', exitCode: 1, planned: false });
  await storeEvents(db, [
    state('09:30:00', 1, 'a', '1.3'),
    // Long before the incident, and so of no interest.
    state('09:31:00', 1, 'b', '1.4'),
    state('10:20:00', 1, 'b', '1.4'),
    state('10:21:00', 2, 'b', '1.4'),
    state('10:22:00', 2, 'c', '1.4'),
    state('10:23:00', 2, 'd', '<b>1.5'),
    // Nothing was sent for a while, and then the number is not known.
    state('10:35:00', null, 'e', '1.6'),
    stop('10:41:05'),
    stop('10:42:05'),
    stop('10:43:05'),
  ]);
  now = at('10:45:30');
  await new Scanner(db, () => now).scan();
  const { id } = await db.incident.findFirstOrThrow();
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  assert.deepEqual(
    body.changes.items.map(({ type, at }: { type: string; at: string }) => [
      type,
      at.slice(11, 16),
    ]),
    [
      ['count', '10:21'],
      ['image', '10:22'],
      ['image', '10:23'],
      ['image', '10:35'],
      ['stops', '10:41'],
    ],
  );
  assert.equal(body.changes.items[4].count, 3);
  const { text } = await viewer.get(`/incidents/${id}`);
  for (const part of [
    'نزدیکی زمانی نشان نمی‌دهد که یکی از این‌ها علت بوده است',
    'تعداد نمونهٔ لازم از ۱ به ۲ رسید',
    // One name for two builds: only the image tells them apart.
    '<bdi>1.4 (bbbbbbbbbbbb)</bdi> به <bdi>1.4 (cccccccccccc)</bdi>',
    '<bdi>1.4</bdi> به <bdi>&lt;b&gt;1.5</bdi>',
    '۳ بار تا',
    'بین <time datetime="2026-12-01T10:23:00.000Z"',
    'نسخه از <time datetime="2026-12-01T10:20:00.000Z"',
    'تعداد نمونهٔ لازم از <time datetime="2026-12-01T10:20:00.000Z"',
  ]) {
    assert.ok(text.includes(part), part);
  }

  // The samples are deleted long before the incident is.
  await db.event.deleteMany();
  const later = await viewer.get(`/incidents/${id}`);
  assert.match(later.text, /data-changes="0"/);
  assert.match(
    later.text,
    /نسخه و تعداد نمونهٔ این سرویس در این بازه معلوم نیست/,
  );
});

test('AT78 known errors of the log stand on the incident as code and count', async () => {
  await storeEvents(db, [
    say('log', '10:43:00', { code: 'dns', count: 2 }),
    say('log', '10:44:00', { code: 'dns', count: 3 }),
    say('log', '10:44:00', { code: 'timeout', count: 1 }),
  ]);
  const { id } = await replay('C01');
  const { body } = await viewer.json(`/v1/incidents/${id}`);
  assert.deepEqual(
    body.logCodes.map(({ code, count }: Record<string, unknown>) => [
      code,
      count,
    ]),
    [
      ['dns', 5],
      ['timeout', 1],
    ],
  );
  const { text } = await viewer.get(`/incidents/${id}`);
  assert.match(text, /data-log="dns">نام مقصد پیدا نشد: ۵ بار/);
  assert.match(text, /نه متن لاگ/);
});

test('AT77 an incident about a backup shows its dates and no changes', async () => {
  const run = (day: string, status: string): Event => ({
    ...say('backup', '02:00:00', { backup: 'dump', status, dueHours: 26 }),
    ...{ id: day, at: `${day}T02:00:00Z` },
  });
  await storeEvents(db, [
    run('2026-11-29', 'success'),
    run('2026-11-30', 'failed'),
  ]);
  now = at('10:45:30');
  await new Scanner(db, () => now).scan();
  const { id } = await db.incident.findFirstOrThrow();
  const { text } = await viewer.get(`/incidents/${id}`);
  assert.match(text, /آخرین بکاپ موفق dump/);
  assert.match(text, /آخرین اجرا هم شکست خورده است/);
  assert.doesNotMatch(text, /چه چیزی عوض شده/);
});

test('AT74 AT76 AT77 the status page shows disks, backups and certificates', async () => {
  const empty = await viewer.get('/status');
  for (const part of ['دادهٔ دیسک نرسیده است', 'هیچ بکاپی خبر خود را']) {
    assert.ok(empty.text.includes(part), part);
  }
  const domain = {
    ...{ route: 'shop.example.com', tls: true, status: 200, failure: 'none' },
    ...{ backend: 'open', port: 3000, cert: 'valid' },
    certFrom: '2026-09-10T00:00:00Z',
    certTo: '2026-12-09T00:00:00Z',
  };
  const up = {
    ...{ desired: 1, running: 1, ready: 1, reason: 'none', app: 'other' },
  };
  await storeEvents(db, [
    ...['10:42:00', '10:43:00', '10:44:00'].flatMap((clock) => [
      say('route', clock, domain, 'web'),
      say('state', clock, up, 'web'),
    ]),
    say('disk', '10:44:00', { mount: 'docker', freePct: 60 }, 'host'),
    say(
      'storage',
      '10:44:00',
      {
        ...{ images: 50305776094, containers: 2290868224 },
        ...{ volumes: 8849837098, buildCache: 76308923634 },
      },
      'host',
    ),
    say('backup', '02:00:00', {
      backup: 'pg',
      status: 'success',
      dueHours: 26,
    }),
    say('db', '10:44:00', { used: 41, capacity: 97, rejected: null }, 'pg'),
  ]);
  const { text } = await viewer.get('/status');
  // Servers have a "host" each, so every row says which one it is about.
  for (const row of text.matchAll(/<(tr|section)[^>]* data-.*?<\/\1>/gs)) {
    assert.match(row[0], /<bdi>stage<\/bdi>/);
  }
  for (const part of [
    'data-service="web" data-state="healthy"',
    'data-disk="docker" data-full="unknown"',
    'هنوز شش ساعت دادهٔ پیوسته نیست',
    '۵۰٫۳۱ گیگابایت',
    '۷۶٫۳۱ گیگابایت',
    'لاگ کانتینرها در هیچ‌کدام نیست',
    'data-backup="pg" data-state="succeeded"',
    'data-cert="valid"',
    'data-database="pg"',
    '۴۱ از ۹۷',
    'معلوم نیست',
  ]) {
    assert.ok(text.includes(part), part);
  }
});

/** What a person reads, without the names of things and the switch to Persian. */
const readable = (text: string) =>
  text
    .replace(/<script.*?<\/script>/gs, '')
    .replace(/<button[^>]* lang="fa".*?<\/button>/gs, '');
const PERSIAN = /[\u0600-\u06ff]/;

test('AT93 every page comes in both languages, each in its own direction', async () => {
  const { id } = await replay('C01');
  const { status } = await operator.post(`/v1/incidents/${id}/feedback`, {
    ...{ version: 1, verdict: 'right' },
  });
  assert.equal(status, 200);
  await replay('C46', 'shop-web');
  const paths = [
    ...['/', '/?state=closed', '/status', '/sources', '/login'],
    ...[`/incidents/${id}`, '/incidents/x', '/nowhere', '/?state=wrong'],
  ];
  const cookie = operator.cookie;
  for (const path of paths) {
    operator.cookie = cookie;
    const fa = await operator.get(path);
    operator.cookie = `${cookie}; lang=en`;
    const en = await operator.get(path);
    assert.equal(en.status, fa.status, path);
    assert.match(fa.text, /<html lang="fa" dir="rtl">/, path);
    assert.match(en.text, /<html lang="en" dir="ltr">/, path);
    assert.match(fa.text, PERSIAN, path);
    const words = readable(en.text);
    const at = words.search(PERSIAN);
    assert.equal(at, -1, `${path}: ${words.slice(at - 80, at + 40)}`);
    noInlineScript(en.text);
    // Without the script nothing may stay out of reach.
    assert.doesNotMatch(readable(en.text), / (inert|hidden)="/, path);
  }
  operator.cookie = `${cookie}; lang=xx; theme=pink`;
  assert.match((await operator.get('/')).text, /<html lang="fa" dir="rtl">/);
});

test('AT95 the language and the theme last, and lead back only to a page of ours', async () => {
  const prefer = async (cookie: string, fields: Record<string, string>) => {
    const response = await fetch(`${url}/preferences`, {
      ...{ method: 'POST', redirect: 'manual', headers: { cookie } },
      body: new URLSearchParams(fields),
    });
    assert.equal(response.status, 303);
    const set = response.headers.getSetCookie();
    return { set, location: response.headers.get('location') };
  };
  // Before login, and for a viewer, who changes nothing else.
  for (const cookie of ['', viewer.cookie]) {
    const { set, location } = await prefer(cookie, {
      ...{ lang: 'en', theme: 'dark', back: '/sources?a=1' },
    });
    assert.equal(location, '/sources?a=1');
    assert.equal(set.length, 2);
    for (const it of set) assert.match(it, /Path=\/; Max-Age=31536000/);
    const chosen = set.map((it) => it.split(';')[0]).join('; ');
    const page = await fetch(`${url}/login`, { headers: { cookie: chosen } });
    assert.match(await page.text(), /<html lang="en" dir="ltr" class="dark">/);
  }
  assert.deepEqual((await prefer('', { lang: 'xx', theme: 'x' })).set, []);
  for (const back of [
    ...['https://example.com/', '//example.com/x', '/\\example.com', ''],
    ...['javascript:alert(1)', '\t//example.com', 'http:example.com'],
    ...['/.//example.com', '/x/..//example.com', '/%2e//example.com'],
  ]) {
    const { location } = await prefer('', { theme: 'dark', back });
    const target = new URL(location ?? '', url);
    assert.equal(target.origin, new URL(url).origin, back);
  }
});

test('AT96 the script and the fonts come from here, and only from here', async () => {
  const { text, headers } = await viewer.get('/');
  const policy = headers.get('content-security-policy') ?? '';
  assert.match(policy, /script-src 'self';/);
  assert.doesNotMatch(policy, /https?:|script-src[^;]*unsafe/);
  const assets = [...text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)];
  assert.ok(assets.length >= 4);
  for (const [, path = ''] of assets) {
    const response = await fetch(url + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('cache-control') ?? '', /max-age/);
    if (!path.includes('.css')) continue;
    const css = await response.text();
    const files = [...css.matchAll(/url\(["']?([^"')]+)/g)];
    assert.ok(files.length >= 4);
    for (const [, file = ''] of files) {
      assert.match(file, /^\/assets\//);
      assert.equal((await fetch(url + file)).status, 200, file);
    }
  }
  assert.equal((await fetch(`${url}/assets/../main.js`)).status, 404);
  assert.equal((await fetch(`${url}/assets/%2e%2e/render.js`)).status, 404);
  // The page data holds what the page shows, not what the session is.
  assert.ok(!text.includes(viewer.cookie.split('=')[1] ?? '-'));
  assert.doesNotMatch(text, /password|tokenHash/i);
});

const pageData = (text: string) =>
  JSON.parse(
    /<script[^>]*id="data"[^>]*>(.*?)<\/script>/s.exec(text)?.[1] ?? 'null',
  );

test('AT97 a chart shows the worst of what was measured, and a gap where nothing was', async () => {
  const { id } = await replay('C01', 'chart-db');
  const { trends } = pageData(
    (await viewer.get(`/incidents/${id}`)).text,
  ).props;
  assert.deepEqual(
    trends.map(({ kind, limit }: { kind: string; limit: number }) => [
      kind,
      limit,
    ]),
    [
      ['db', 90],
      ['proxy', null],
    ],
  );
  const [{ points, to }] = trends;
  assert.equal(
    Math.max(...points.map((it: { value: number }) => it.value)),
    96,
  );

  const start = Date.parse(to) - 60 * 60_000;
  const sample = (minute: number, used: number) => ({
    ...{ v: 1, id: `chart-${minute}`, kind: 'db', service: 'chart-db' },
    ...{ env: 'stage', at: new Date(start + minute * 60_000).toISOString() },
    data: { used, capacity: 200, rejected: null },
  });
  await storeEvents(db, [
    sample(0, 20),
    sample(1, 30),
    sample(9, 0),
  ] as Event[]);
  const after = pageData((await viewer.get(`/incidents/${id}`)).text).props;
  assert.deepEqual(
    after.trends[0].points
      .slice(0, 4)
      .map(({ value }: { value: number | null }) => value),
    [10, 15, null, 0],
  );
});

test('AT98 the days start with the first incident, never with a zero before it', async () => {
  const { props } = pageData((await viewer.get('/?service=nobody')).text);
  assert.deepEqual(props.days, []);
  for (const date of ['2026-11-26', '2026-11-29', '2026-11-29']) {
    // Still the evening before in UTC, and already that day in Tehran.
    const evening = new Date(Date.parse(date) - 3 * 3_600_000);
    await addIncident('chart-days', evening);
  }
  const { days } = pageData(
    (await viewer.get('/?service=chart-days')).text,
  ).props;
  assert.deepEqual(
    days.map(({ count }: { count: number }) => count),
    [1, 0, 0, 2, 0, 0],
  );
});
