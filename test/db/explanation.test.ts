import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { Logger } from '@nestjs/common';
import { createDatabase } from '../../src/database.js';
import type { Event } from '../../src/events/event.js';
import { fake, type Model } from '../../src/explanation/model.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { Incidents } from '../../src/incidents/incidents.js';
import { IncidentReader } from '../../src/incidents/read.js';
import { Explainer } from '../../src/jobs/explain.js';
import { Scanner } from '../../src/jobs/scan.js';
import { replayEvents, reset, storeEvents } from './support.js';

const logs: string[] = [];
let db: PrismaClient;
let now: Date;
let scanner: Scanner;

const scanAt = async (minute: string) => {
  now = new Date(`2026-12-01T${minute}:30Z`);
  await scanner.scan();
};
let next = 0;
const make = (kind: string, time: string, data: object, service = 'orders') =>
  ({
    v: 1,
    id: `x-${next++}`,
    kind,
    service,
    env: 'stage',
    at: `2026-12-01T${time}:00Z`,
    data,
  }) as Event;
const full = (time: string, service?: string) =>
  make('db', time, { used: 95, capacity: 100, rejected: 1 }, service);
const disk = (time: string) =>
  make('disk', time, { mount: '/canary-mount', freePct: 5 });

/** A model under test control that counts how often it was asked. */
const counting = (
  answer: Model['ask'] = fake.ask,
): Model & { asked: string[] } => {
  const asked: string[] = [];
  return {
    name: 'counting',
    asked,
    ask(question, signal) {
      asked.push(question.input);
      return answer(question, signal);
    },
  };
};
const explainer = (model: Model | null, perDay = 20, deadline?: number) =>
  new Explainer(db, () => now, model, perDay, deadline);
const rows = () => db.explanation.findMany({ orderBy: { id: 'asc' } });
const ends = async () =>
  (await rows()).map(({ state, reason }) => reason ?? state);

/** One incident with one new problem, waiting for the model. */
const openOne = async (service?: string) => {
  await storeEvents(db, [full('10:43', service), full('10:44', service)]);
  await scanAt('10:45');
};

before(() => {
  db = createDatabase(process.env.DATABASE_URL ?? '');
  const record = (...parts: unknown[]) => {
    logs.push(parts.map(String).join(' '));
  };
  Logger.overrideLogger({ log: record, warn: record, error: record });
  scanner = new Scanner(db, () => now, true);
});
after(() => db?.$disconnect());
beforeEach(async () => {
  logs.length = 0;
  await reset(db);
});

test('AT29 a new problem is asked about once, a repeated one never', async () => {
  const model = counting();
  await openOne();
  await explainer(model).run();
  // The same problem goes on for two more minutes.
  await storeEvents(db, [full('10:45'), full('10:46')]);
  await scanAt('10:47');
  await explainer(model).run();
  await explainer(model).run();
  assert.equal(model.asked.length, 1);
  assert.equal((await db.incident.findFirstOrThrow()).revision, 1);
  const [row, ...others] = await rows();
  assert.equal(others.length, 0);
  assert.deepEqual(
    [row?.state, row?.model, row?.promptVersion, row?.reason],
    ['accepted', 'counting', 1, null],
  );
});

test('AT29 another problem is a new revision with its own question', async () => {
  const model = counting();
  await openOne();
  await explainer(model).run();
  await storeEvents(db, ['10:43', '10:44', '10:45'].map(disk));
  await scanAt('10:46');
  await explainer(model).run();
  assert.equal(model.asked.length, 2);
  assert.deepEqual(
    (await rows()).map(({ revision, state }) => [revision, state]),
    [
      [1, 'accepted'],
      [2, 'accepted'],
    ],
  );
  assert.doesNotMatch(model.asked.join(), /canary|orders|stage/);
});

test('AT27 the stored order names real evidence and holds no facts', async () => {
  await openOne();
  await explainer(fake).run();
  const evidence = await db.evidence.findMany({ orderBy: { id: 'asc' } });
  const [row] = await rows();
  assert.deepEqual(row?.items, [
    {
      rule: 'R1',
      check: 'POOL_BUDGET',
      evidence: evidence.map(({ id }) => String(id)),
    },
  ]);
});

test('AT28 every failure leaves the finding and one reason, with no second try', async () => {
  const failures: [string, Model['ask']][] = [
    ['timeout', () => new Promise(() => {})],
    ['service_error', () => Promise.reject(new Error('canary-provider-text'))],
    ['invalid_json', async () => ({ text: 'canary-answer' })],
    ['invalid_schema', async () => ({ text: '{"items":[]}' })],
  ];
  for (const [reason, answer] of failures) {
    await reset(db);
    await openOne();
    const model = counting(answer);
    await explainer(model, 20, 50).run();
    await explainer(model, 20, 50).run();
    assert.equal(model.asked.length, 1, reason);
    assert.deepEqual(await ends(), [reason]);
    assert.equal((await rows())[0]?.items, null);
    assert.equal(await db.finding.count(), 1);
  }
  assert.doesNotMatch(logs.join('\n'), /canary/);
});

test('AT29 the daily limit holds when several workers race for it', async () => {
  for (const name of ['a', 'b', 'c', 'd', 'e', 'f']) {
    await storeEvents(db, [full('10:43', name), full('10:44', name)]);
  }
  await scanAt('10:45');
  const model = counting();
  await Promise.all([1, 2, 3, 4].map(() => explainer(model, 2).run()));
  assert.equal(model.asked.length, 2);
  assert.deepEqual((await ends()).sort(), [
    'accepted',
    'accepted',
    'quota',
    'quota',
    'quota',
    'quota',
  ]);
});

test('AT29 failed calls count too, and the limit starts again at midnight UTC', async () => {
  const model = counting(() => Promise.reject(new Error('down')));
  await openOne('a');
  await explainer(model, 1).run();
  await openOne('b');
  await explainer(model, 1).run();
  assert.deepEqual(await ends(), ['service_error', 'quota']);
  await openOne('c');
  now = new Date('2026-12-02T00:00:00Z');
  await explainer(model, 1).run();
  assert.equal(model.asked.length, 2);
});

test('AT29 one revision cannot be queued twice', async () => {
  await openOne();
  const [row] = await rows();
  assert.ok(row);
  const { incidentId, revision } = row;
  await assert.rejects(
    db.explanation.create({ data: { incidentId, revision, createdAt: now } }),
    { code: 'P2002' },
  );
});

test('AT27 an answer to an older revision is discarded', async () => {
  await openOne();
  const model = counting(async (question, signal) => {
    // While the model thinks, a scan finds another problem.
    await storeEvents(db, ['10:43', '10:44', '10:45'].map(disk));
    await scanAt('10:46');
    return fake.ask(question, signal);
  });
  const worker = explainer(model, 1);
  await worker.run();
  assert.deepEqual(await ends(), ['stale', 'quota']);
  assert.equal((await rows())[0]?.items, null);
});

test('AT27 an acknowledgement does not make an answer old, closing does', async () => {
  const incidents = new Incidents(db, () => now);
  const during = (act: (id: string) => Promise<unknown>) =>
    counting(async (question, signal) => {
      const { id } = await db.incident.findFirstOrThrow({
        where: { state: { not: 'closed' } },
      });
      await act(id);
      return fake.ask(question, signal);
    });
  await openOne('a');
  await explainer(during((id) => incidents.acknowledge(id, 1, 'sara'))).run();
  assert.deepEqual(await ends(), ['accepted']);
  await reset(db);
  await openOne('b');
  await explainer(
    during((id) => incidents.close(id, 1, 'fixed', 'sara')),
  ).run();
  assert.deepEqual(await ends(), ['closed']);
});

test('AT29 a question that waited too long is dropped without a call', async () => {
  await openOne();
  await storeEvents(db, ['10:43', '10:44', '10:45'].map(disk));
  await scanAt('10:46');
  const model = counting();
  await explainer(model).run();
  assert.equal(model.asked.length, 1);
  assert.deepEqual(await ends(), ['stale', 'accepted']);
});

test('AT29 a request whose process died is not sent again', async () => {
  await openOne();
  await db.explanation.updateMany({
    data: { state: 'running', reservedAt: now },
  });
  const model = counting();
  now = new Date(now.getTime() + 60_000);
  await explainer(model).run();
  assert.deepEqual(await ends(), ['running']);
  now = new Date(now.getTime() + 1);
  await explainer(model).run();
  assert.deepEqual(await ends(), ['interrupted']);
  assert.equal(model.asked.length, 0);
});

test('AT29 an answer after its lease ran out changes nothing', async () => {
  await openOne();
  const model = counting(async (question, signal) => {
    now = new Date(now.getTime() + 61_000);
    await explainer(null).run();
    return fake.ask(question, signal);
  });
  await explainer(model).run();
  assert.deepEqual(await ends(), ['interrupted']);
  assert.equal((await rows())[0]?.items, null);
});

test('stopping the app ends an open request at once', async () => {
  await openOne();
  let running = Promise.resolve();
  let worker = explainer(null);
  await new Promise<void>((asked, failed) => {
    worker = explainer(
      counting(() => {
        asked();
        return new Promise(() => {});
      }),
    );
    running = worker.run();
    running.catch(failed);
  });
  const started = Date.now();
  worker.stop();
  await running;
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(await ends(), ['interrupted']);
});

test('AT25 switched off, nothing is queued and what waits is cancelled', async () => {
  await openOne('a');
  await explainer(null).run();
  assert.deepEqual(await ends(), ['model_off']);
  const model = counting();
  await explainer(model).run();
  assert.equal(model.asked.length, 0);

  await reset(db);
  scanner = new Scanner(db, () => now);
  await openOne();
  scanner = new Scanner(db, () => now, true);
  assert.equal(await db.incident.count(), 1);
  assert.equal(await db.explanation.count(), 0);
});

const readerOf = (name: string | null, database = db) =>
  new IncidentReader(database, () => now, {
    mode: name ? 'fake' : 'off',
    name,
    perDay: 20,
  });

test('AT28 a corrected result says why the suggestion is gone', async () => {
  await openOne();
  await explainer(fake).run();
  const { id } = await db.incident.findFirstOrThrow();
  assert.equal((await readerOf('fake').detail(id)).report.mode, 'model');
  // What a scan does when late data corrects the result.
  await db.incident.update({ where: { id }, data: { revision: 2 } });
  const { report } = await readerOf('fake').detail(id);
  assert.equal(report.mode, 'rules');
  assert.deepEqual(
    [report.explanation?.state, report.explanation?.reason],
    ['fallback', 'stale'],
  );
  assert.deepEqual(report.explanation?.items, []);
  assert.equal((await readerOf(null).detail(id)).report.explanation, null);
});

test('AT28 an incident closed while its question waits is not called changed', async () => {
  await openOne();
  const { id } = await db.incident.findFirstOrThrow();
  await new Incidents(db, () => now).close(id, 1, 'fixed', 'sara');
  const model = counting();
  await explainer(model).run();
  assert.equal(model.asked.length, 0);
  assert.deepEqual(await ends(), ['closed']);
});

test('AT27 a scan during a page load never mixes two revisions', async () => {
  await openOne();
  await explainer(fake).run();
  const { id } = await db.incident.findFirstOrThrow();
  await storeEvents(db, ['10:43', '10:44', '10:45'].map(disk));
  let scanned = false;
  const slow = db.$extends({
    query: {
      incident: {
        async findUnique({ args, query }) {
          const row = await query(args);
          if (!scanned) {
            scanned = true;
            await scanAt('10:46');
          }
          return row;
        },
      },
    },
  }) as unknown as PrismaClient;
  const { revision, findings, report } = await readerOf('fake', slow).detail(
    id,
  );
  assert.deepEqual(findings.map(({ rule }) => rule).sort(), ['R1', 'R4']);
  assert.equal(revision, 2);
  assert.notEqual(report.mode, 'model');
});

test('a suggestion that is switched off cannot be judged', async () => {
  await openOne();
  await explainer(fake).run();
  const { id } = await db.incident.findFirstOrThrow();
  const judge = (on: boolean) =>
    new Incidents(db, () => now, on).feedback(
      id,
      1,
      { about: 'model', verdict: 'right', note: '' },
      'sara',
    );
  await assert.rejects(judge(false), { code: 'no_explanation' });
  await judge(true);
});

test('AT30 every replay case keeps its facts when the model is on', async () => {
  // Every case in fixtures/cases.json that expects a problem.
  for (const name of ['C01', 'C03', 'C06', 'C11', 'C15', 'C18', 'C23', 'C27']) {
    await reset(db);
    await storeEvents(db, replayEvents(name, 'orders'));
    await scanAt('10:45');
    const { id } = await db.incident.findFirstOrThrow();
    const off = await readerOf(null).detail(id);
    await explainer(fake).run();
    const on = await readerOf('fake').detail(id);
    assert.deepEqual([off.report.mode, on.report.mode], ['rules', 'model']);
    const facts = ({ report, findings }: typeof on) => ({
      items: report.items,
      unknown: report.unknown,
      findings,
    });
    assert.ok(off.report.items.length > 0, name);
    assert.deepEqual(facts(on), facts(off), name);
  }
});
