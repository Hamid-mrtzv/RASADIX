import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpus, platform, release, totalmem } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { createDatabase } from '../src/database.js';
import { addSource } from '../src/sources/sources.js';

// Real processes and a real clock: one app, one database, ten sources.
const seconds = (name: string, fallback: number) =>
  Number(process.env[name] ?? fallback);
const LOAD = seconds('LOAD_SECONDS', 20);
const OUTAGE = seconds('OUTAGE_SECONDS', 10);
const RATE = 5;
const SOURCES = 10;
const BURST = 60;
const PORT = '3197';
const url = `http://127.0.0.1:${PORT}`;

const docker = (command: string) =>
  promisify(execFile)('docker', [command, process.env.LOAD_CONTAINER ?? '']);
const db = createDatabase(process.env.DATABASE_URL ?? '');

let app = startApp();
function startApp() {
  return spawn(process.execPath, ['dist/src/main.js'], {
    env: { ...process.env, PORT },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}
const until = async (
  what: string,
  done: () => Promise<unknown>,
  limit = 150,
) => {
  for (const end = Date.now() + limit * 1000; Date.now() < end; ) {
    if (await done().catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`Timed out: ${what}`);
};
const ready = () =>
  until('ready', async () => (await fetch(`${url}/ready`)).ok);

const failures: string[] = [];
const check = (ok: boolean, text: string) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${text}`);
  if (!ok) failures.push(text);
};

interface Delivery {
  id: string;
  token: string;
  body: string;
}
const time = (ms: number) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const event = (
  kind: string,
  id: string,
  service: string,
  at: number,
  data: object,
) =>
  JSON.stringify({ v: 1, id, kind, service, env: 'load', at: time(at), data });

const statuses: Record<string, number> = {};
const accepted = new Set<string>();
const latencies: number[] = [];

/** Sends until the server has the event, always with the same ID and content. */
async function deliver({ id, token, body }: Delivery, measured = false) {
  for (;;) {
    const start = performance.now();
    const status = await fetch(`${url}/v1/events`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
      },
      body,
      signal: AbortSignal.timeout(10_000),
    }).then(
      async (response) => {
        await response.body?.cancel();
        return response.status;
      },
      () => 0,
    );
    if (measured) latencies.push(performance.now() - start);
    statuses[status] = (statuses[status] ?? 0) + 1;
    if (status === 200 || status === 202) {
      accepted.add(id);
      return;
    }
    if (![0, 429, 503].includes(status)) {
      throw new Error(`Event ${id} was refused: ${status}`);
    }
    await sleep(500 + Math.random() * 1000);
  }
}

const stored = () => db.event.count({ where: { kind: 'exit', env: 'load' } });

/** Seconds from the last sample of a full disk to the incident. */
async function detect(service: string, token: string): Promise<number> {
  const minute = Math.floor(Date.now() / 60_000) * 60_000;
  for (const back of [3, 2, 1]) {
    const id = `${service}-${back}`;
    const data = { mount: 'root', freePct: 5 };
    const at = minute - back * 60_000;
    await deliver({ id, token, body: event('disk', id, service, at, data) });
  }
  const start = Date.now();
  await until('the incident', () =>
    db.incident.findFirst({ where: { env: 'load', service } }),
  );
  return (Date.now() - start) / 1000;
}

try {
  await ready();
  const tokens: string[] = [];
  for (let i = 0; i < SOURCES; i++) {
    const scope = {
      env: 'load',
      services: [`svc-${i}`, 'disk-a', 'disk-b'],
      kinds: ['exit' as const, 'disk' as const],
    };
    tokens.push(await addSource(db, `load-${i}`, scope));
  }
  const make = (n: number, source = n % SOURCES): Delivery => {
    const id = `exit-${n}`;
    const data = { workload: 'job', exitCode: 0, planned: true };
    return {
      id,
      token: tokens[source] ?? '',
      body: event('exit', id, `svc-${source}`, Date.now(), data),
    };
  };
  const [cpu] = cpus();
  console.log(
    `Host: ${platform()} ${release()}, ${cpus().length} x ${cpu?.model}, ${Math.round(totalmem() / 2 ** 30)} GB. Network: loopback.`,
  );
  console.log(
    `Load: ${SOURCES} sources, ${RATE} events/s for ${LOAD} s, then ${OUTAGE} s without the database.`,
  );

  // The healthy part: a fixed rate, every tenth delivery is an exact repeat.
  const deliveries = LOAD * RATE;
  const pending: Promise<void>[] = [];
  const early =
    LOAD >= 150 ? detect('disk-a', tokens[0] ?? '') : Promise.resolve(null);
  let previous = make(0);
  const start = Date.now();
  for (let i = 0; i < deliveries; i++) {
    await sleep(start + (i * 1000) / RATE - Date.now());
    const next = i % 10 === 9 ? previous : make(i);
    previous = next;
    pending.push(deliver(next, true));
  }
  await Promise.all(pending);
  const lag = await early;
  if (lag !== null) {
    check(
      lag < 120,
      `healthy: incident ${lag.toFixed(1)} s after its last sample`,
    );
  }
  const unique = deliveries - Math.floor(deliveries / 10);
  const healthy = await stored();
  check(
    healthy === unique,
    `${deliveries} deliveries: ${healthy} events stored, ${unique} expected`,
  );
  latencies.sort((a, b) => a - b);
  const p95 = latencies[Math.ceil(latencies.length * 0.95) - 1] ?? Infinity;
  check(p95 < 250, `p95 of ${latencies.length} answers: ${p95.toFixed(1)} ms`);

  // The database crashes, and the app too. The sources keep sending.
  await docker('kill');
  const before = accepted.size;
  let n = deliveries;
  const outage: Promise<void>[] = [];
  const cut = Date.now();
  let restarted = false;
  while (Date.now() < cut + OUTAGE * 1000) {
    outage.push(deliver(make(n++)));
    await sleep(1000 / RATE);
    if (!restarted && Date.now() > cut + OUTAGE * 500) {
      restarted = true;
      app.kill('SIGKILL');
      await once(app, 'exit');
      app = startApp();
    }
  }
  const during = accepted.size - before;
  check(during === 0, `${during} events accepted without a database`);
  await docker('start');
  await ready();
  await Promise.all(outage);
  const afterwards = await stored();
  check(
    afterwards === healthy + outage.length,
    `after the outage: ${afterwards} events stored, ${healthy + outage.length} expected`,
  );

  // One source sends far more than it may.
  const refused = statuses[429] ?? 0;
  await Promise.all(Array.from({ length: BURST }, () => deliver(make(n++, 0))));
  const slowed = (statuses[429] ?? 0) - refused;
  check(slowed > 0, `${BURST} events at once: ${slowed} answers were 429`);
  const total = await stored();
  check(
    total === afterwards + BURST,
    `after the burst: ${total} events stored, ${afterwards + BURST} expected`,
  );

  const ids = await db.event.findMany({
    where: { env: 'load' },
    select: { externalId: true },
  });
  const present = new Set(ids.map(({ externalId }) => externalId));
  const lost = [...accepted].filter((id) => !present.has(id)).length;
  check(lost === 0, `${lost} of ${accepted.size} accepted events lost`);

  const late = await detect('disk-b', tokens[1] ?? '');
  check(
    late < 120,
    `recovered: incident ${late.toFixed(1)} s after its last sample`,
  );
  console.log(
    `Answers by status (0 is no answer): ${JSON.stringify(statuses)}`,
  );
} finally {
  app.kill('SIGKILL');
  await db.$disconnect();
}
if (failures.length) process.exitCode = 1;
