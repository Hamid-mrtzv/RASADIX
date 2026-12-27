import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import {
  type Container,
  Docker,
  storageOf,
  summarize,
} from '../adapters/docker.js';
import {
  type DockerEvent,
  Lifecycle,
  type Memory,
} from '../adapters/lifecycle.js';

interface Recording {
  containers: Container[];
  events: DockerEvent[];
}
const recorded: Record<'plain' | 'swarm', Recording> = JSON.parse(
  readFileSync('fixtures/docker.json', 'utf8'),
);
const memory = (): Memory => ({ runs: {}, exits: [] });
const replay = ({ containers, events }: Recording) => {
  const lifecycle = new Lifecycle(memory());
  for (const event of events) lifecycle.add(event);
  return summarize(containers, lifecycle);
};
const states = (recording: Recording) =>
  Object.fromEntries(
    replay(recording).services.map(({ service, state }) => {
      const { desired, running, ready, reason } = state;
      return [service, [desired, running, ready, reason]];
    }),
  );

test('AT52 tells a crash from a stop, on a recording of Docker', () => {
  assert.deepEqual(states(recorded.plain), {
    self: [1, 0, 0, 'none'],
    done: [0, 0, 0, 'none'],
    sick: [1, 1, 0, 'unhealthy'],
    oomchild: [1, 1, 1, 'none'],
    oom: [1, 0, 0, 'none'],
    kill9: [0, 0, 0, 'none'],
    stop: [0, 0, 0, 'none'],
    loop: [1, 0, 0, 'none'],
  });
});

test('AT52 reports every end once, and memory as the reason only when it was', () => {
  const ends = replay(recorded.plain).exits.map(
    ({ service, exitCode, planned, oom }) =>
      `${service} ${exitCode} ${planned} ${oom}`,
  );
  assert.deepEqual(ends.sort(), [
    'done 0 false false',
    'kill9 137 true false',
    'loop 1 false false',
    'loop 1 false false',
    'loop 1 false false',
    'loop 1 false false',
    'oom 137 false true',
    'self 143 false false',
    'sick 137 true false',
    'stop 130 true false',
  ]);
});

test('AT51 names services of Compose and Swarm and counts their instances', () => {
  assert.deepEqual(states(recorded.swarm), {
    'shop-api': [2, 2, 2, 'none'],
    'shop-one': [1, 1, 1, 'none'],
    'shop-seed': [0, 0, 0, 'none'],
    'shop-worker': [1, 0, 0, 'none'],
    'shop-web-ab12cd': [2, 2, 2, 'none'],
    'shop-down-ab12cd': [1, 1, 1, 'none'],
    'shop-crash-ab12cd': [1, 0, 0, 'none'],
    // Its new version could not be pulled. Docker shows this as a stop.
    'shop-pull-ab12cd': [null, 0, 0, 'unknown'],
    'shop-sick-ab12cd': [1, 0, 0, 'none'],
  });
  const { exits } = replay(recorded.swarm);
  const crashes = exits.filter(({ service }) => service.includes('crash'));
  assert.deepEqual(
    [...new Set(crashes.map(({ workload }) => workload))],
    ['shop-crash-ab12cd.1'],
  );
});

test('nothing else of a container leaves the reader', () => {
  const { containers, events } = recorded.swarm;
  assert.match(JSON.stringify(containers), /CANARY/);
  const seen = JSON.stringify(replay({ containers, events }));
  assert.doesNotMatch(seen, /CANARY|\/srv|working_dir|haproxy:/);
});

const container = (name: string, change: Partial<Container> = {}) => ({
  Id: `id-${name}`,
  Names: [`/${name}`],
  Image: 'app:1',
  Created: 1,
  Labels: {},
  State: 'running',
  Status: 'Up 2 minutes',
  ...change,
});
const compose = (project: string, service: string) => ({
  'com.docker.compose.project': project,
  'com.docker.compose.service': service,
  'com.docker.compose.oneoff': 'False',
});
const only = (...containers: Container[]) =>
  summarize(containers, new Lifecycle(memory())).services;

test('AT51 two services never share a name, and every name is valid', () => {
  const names = only(
    container('one', { Labels: compose('shop-a', 'b') }),
    container('two', { Labels: compose('shop', 'a-b') }),
    container('three', { Labels: compose('shop', 'فروش') }),
    container('four', { Labels: compose('p'.repeat(60), 'service') }),
    container('five', { Labels: compose('p'.repeat(60), 'other') }),
  ).map(({ service }) => service);
  assert.equal(new Set(names).size, 5);
  for (const name of names) {
    assert.match(name, /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/);
  }
});

test('AT51 a container started by hand from an image Compose built has its own name', () => {
  // Compose writes these on the image, and every container of it inherits them.
  const inherited = {
    'com.docker.compose.project': 'shop',
    'com.docker.compose.service': 'web',
    'com.docker.compose.version': '5.7.0',
  };
  const [service] = only(container('by-hand', { Labels: inherited }));
  assert.equal(service?.service, 'by-hand');
});

test('AT50 judges what the recording does not show', () => {
  const state = (change: Partial<Container>) => {
    const [first] = only(container('x', change));
    const { desired, running, ready, reason } = first?.state ?? {};
    return [desired, running, ready, reason];
  };
  const exited = (code: number) => ({
    State: 'exited',
    Status: `Exited (${code}) 3 days ago`,
  });
  // It ended while nobody watched.
  assert.deepEqual(state(exited(1)), [null, 0, 0, 'unknown']);
  assert.deepEqual(state(exited(0)), [0, 0, 0, 'none']);
  assert.deepEqual(
    state({ State: 'restarting', Status: 'Restarting (1) 2 seconds ago' }),
    [1, 0, 0, 'crash_loop'],
  );
  assert.deepEqual(state({ Status: 'Up 1 second (health: starting)' }), [
    1,
    1,
    0,
    'none',
  ]);
  assert.deepEqual(state({ State: 'created', Status: 'Created' }), [
    null,
    0,
    0,
    'unknown',
  ]);
});

test('recognizes databases by their image', () => {
  const app = (Image: string) => only(container('x', { Image }))[0]?.state.app;
  assert.equal(app('postgres:18.7-alpine'), 'postgres');
  assert.equal(app('registry.test:5000/library/mariadb@sha256:00'), 'mysql');
  assert.equal(app('valkey/valkey:9'), 'redis');
  assert.equal(app('my-postgres-client'), 'other');
});

const events = (...actions: [string, number, Record<string, string>?][]) =>
  actions.map(
    ([Action, time, more]): DockerEvent => ({
      Action,
      Actor: { ID: 'id-x', Attributes: { name: 'x', ...more } },
      time,
      timeNano: time * 1e9,
    }),
  );
const plannedAfter = (
  lifecycle: Lifecycle,
  ...actions: Parameters<typeof events>
) => {
  for (const event of events(...actions)) lifecycle.add(event);
  return lifecycle.takeExits().map(({ planned }) => planned);
};
const die = { exitCode: '1' };

test('AT52 a container that already ran is watched from the first list on', () => {
  const lifecycle = new Lifecycle(memory());
  assert.deepEqual(plannedAfter(lifecycle, ['die', 10, die]), [null]);
  lifecycle.running(['id-x']);
  assert.deepEqual(plannedAfter(lifecycle, ['die', 20, die]), [false]);
});

test('AT52 a reload is not a stop', () => {
  const lifecycle = new Lifecycle(memory());
  const reload = { signal: '1' };
  assert.deepEqual(
    plannedAfter(
      lifecycle,
      ['start', 1],
      ['kill', 5, reload],
      ['die', 60, die],
      ['start', 61],
      ['kill', 62, reload],
      ['die', 63, die],
    ),
    [false, null],
  );
});

/** What a collector knows after a break, before anything new happens. */
const reconnect = (
  before: Lifecycle,
  ...replayed: Parameters<typeof events>
) => {
  const lifecycle = new Lifecycle(structuredClone(before.memory));
  lifecycle.disconnected();
  for (const event of events(...replayed)) lifecycle.add(event);
  lifecycle.settle();
  return lifecycle;
};

test('AT52 events lost during a break make the next end unknown', () => {
  const first = new Lifecycle(memory());
  plannedAfter(first, ['start', 1]);
  // The last known event is repeated: nothing is missing.
  const whole = reconnect(first, ['start', 1]);
  assert.deepEqual(plannedAfter(whole, ['die', 9, die]), [false]);
  assert.deepEqual(plannedAfter(reconnect(first), ['die', 9, die]), [null]);
  const partly = reconnect(first, ['die', 9, die]);
  assert.deepEqual(
    partly.takeExits().map(({ planned }) => planned),
    [null],
  );
});

test('AT52 a container seen running after a break is watched again', () => {
  const first = new Lifecycle(memory());
  plannedAfter(first, ['start', 1]);
  const later = reconnect(first);
  later.running(['id-x']);
  assert.deepEqual(plannedAfter(later, ['die', 90_000, die]), [false]);
});

test('AT52 an end from before a break says nothing about now', () => {
  const lifecycle = new Lifecycle(memory());
  plannedAfter(lifecycle, ['start', 1], ['stop', 2], ['die', 3, die]);
  const exited = container('x', {
    State: 'exited',
    Status: 'Exited (1) 5 seconds ago',
  });
  const desired = (from: Lifecycle) =>
    summarize([exited], from).services[0]?.state.desired;
  assert.equal(desired(lifecycle), 0);
  assert.equal(desired(reconnect(lifecycle, ['die', 3, die])), 0);
  assert.equal(desired(reconnect(lifecycle)), null);
  lifecycle.disconnected();
  assert.equal(desired(lifecycle), null);
});

test('AT52 repeated events change nothing', () => {
  const lifecycle = new Lifecycle(memory());
  const all = [
    ['start', 1],
    ['kill', 5, { signal: '15' }],
    ['die', 6, die],
    ['start', 7],
  ] as Parameters<typeof events>;
  assert.deepEqual(plannedAfter(lifecycle, ...all), [true]);
  assert.deepEqual(plannedAfter(lifecycle, ...all), []);
  assert.deepEqual(plannedAfter(lifecycle, ['die', 9, die]), [false]);
});

let server: Server | undefined;
let docker: Docker | undefined;
afterEach(() => {
  docker?.stop();
  server?.closeAllConnections();
  server?.close();
});

test('AT50 reads the list and follows events; a bad answer gives nothing', async () => {
  let list = JSON.stringify([container('x')]);
  let status = 200;
  const asked: string[] = [];
  const connected = Promise.withResolvers<(event: DockerEvent) => void>();
  server = createServer((request, response) => {
    asked.push(request.url ?? '');
    if (request.url?.startsWith('/events')) {
      response.flushHeaders();
      connected.resolve((event) => {
        response.write(`${JSON.stringify(event)}\n`);
      });
      return;
    }
    response.statusCode = status;
    response.end(list);
  });
  await new Promise<void>((done) => server?.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const reports: string[] = [];
  const known = memory();
  docker = new Docker(`http://127.0.0.1:${port}`, known, (it) =>
    reports.push(it),
  );
  const following = docker.follow();
  const send = await connected.promise;
  while (!reports.length) await new Promise((done) => setTimeout(done, 5));
  assert.equal((await docker.read()).services[0]?.state.running, 1);
  for (const event of events(['die', 20, die])) send(event);
  while (!known.exits.length) await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(
    (await docker.read()).exits.map(({ planned }) => planned),
    [false],
  );
  assert.equal(
    asked.filter((url) => url === '/containers/json?all=1').length,
    2,
  );

  for (const bad of ['{"message":"no"}', '[{}]', '[', '[{"Id":"a"}]']) {
    list = bad;
    await assert.rejects(docker.read(), bad);
  }
  list = '[]';
  status = 403;
  await assert.rejects(docker.read());
  docker.stop();
  await following;
});

test('AT52 a signal the container survived does not explain a later crash', () => {
  const quit = { signal: '3' };
  const after = (seconds: number, ...more: Parameters<typeof events>) =>
    plannedAfter(
      new Lifecycle(memory()),
      ['start', 1],
      ['kill', 5, quit],
      ...more,
      ['die', 5 + seconds, die],
    );
  assert.deepEqual(after(2), [true]);
  assert.deepEqual(after(90_000), [null]);
  // A stop with a long grace period says so itself.
  assert.deepEqual(after(60, ['stop', 64]), [true]);
  assert.deepEqual(after(60, ['kill', 64, { signal: '9' }]), [true]);
});

test('AT52 a stop that Docker reports after the end still counts', () => {
  const lifecycle = new Lifecycle(memory());
  for (const event of events(
    ['start', 1],
    ['kill', 5, { signal: '15' }],
    ['die', 50, die],
    ['stop', 51],
  )) {
    lifecycle.add(event);
  }
  assert.equal(lifecycle.endOf('id-x')?.planned, true);
  assert.equal(lifecycle.takeExits()[0]?.planned, true);
});

test('AT52 memory is the reason only for the end it caused', () => {
  const oom = (...actions: Parameters<typeof events>) => {
    const lifecycle = new Lifecycle(memory());
    for (const event of events(['start', 1], ['oom', 5], ...actions)) {
      lifecycle.add(event);
    }
    return lifecycle.takeExits()[0]?.oom;
  };
  const killed = { exitCode: '137' };
  assert.equal(oom(['die', 6, killed]), true);
  assert.equal(oom(['die', 600, killed]), false);
  assert.equal(
    oom(['kill', 6, { signal: '9' }], ['stop', 7], ['die', 8, killed]),
    false,
  );
});

test('AT52 only the labels that name a service are remembered', () => {
  const lifecycle = new Lifecycle(memory());
  const labels = { ...compose('shop', 'api'), 'auth.users': 'CANARY' };
  plannedAfter(lifecycle, ['start', 1, labels]);
  const [event] = events(['die', 5, { ...die, ...labels }]);
  if (event) lifecycle.add(event);
  assert.match(JSON.stringify(lifecycle.memory), /shop/);
  assert.doesNotMatch(JSON.stringify(lifecycle.memory), /CANARY/);
});

test('AT50 a container being removed does not hide the others', () => {
  const services = only(
    container('x'),
    container('gone', { State: 'dead', Status: 'Dead', Names: [] }),
  );
  assert.deepEqual(
    services.map(({ service }) => service),
    ['x'],
  );
});

test('AT51 an old Swarm task that still serves counts during an update', () => {
  const task = (id: string, change: Partial<Container>) =>
    container(id, {
      Labels: {
        'com.docker.swarm.service.name': 'web',
        'com.docker.swarm.task.name': `web.1.${id}`,
      },
      ...change,
    });
  const starting = { Created: 2, Status: 'Up 1 second (health: starting)' };
  const [web] = only(task('new', starting), task('old', {}));
  assert.equal(web?.state.ready, 1);
  assert.equal(web?.state.running, 1);
});

test('AT57 Swarm stopping an unhealthy task is no wish to have it off', () => {
  // What Docker 29 reported, on a service whose health check always fails.
  const life: [string, Record<string, string>?][] = [
    ['start'],
    ['health_status: unhealthy'],
    ['kill', { signal: '2' }],
    ['kill', { signal: '9' }],
    ['stop'],
    ['die', { exitCode: '137' }],
  ];
  const stateAfter = (
    events: typeof life,
    ago: string,
    Labels: Record<string, string> = {
      'com.docker.swarm.service.name': 'web',
      'com.docker.swarm.task.name': 'web.1.x',
    },
    others: Container[] = [],
  ) => {
    const lifecycle = new Lifecycle(memory());
    for (const [index, [Action, attributes = {}]] of events.entries()) {
      lifecycle.add({
        ...{ Action, time: 100 + index, timeNano: (100 + index) * 1e9 },
        Actor: { ID: 'id-x', Attributes: { name: 'x', ...attributes } },
      });
    }
    const ended = { State: 'exited', Status: `Exited (137) ${ago} ago` };
    const { services } = summarize(
      [...others, container('x', { ...ended, Labels })],
      lifecycle,
    );
    const { desired, running, ready, reason } = Object(services[0]?.state);
    return [desired, running, ready, reason];
  };
  const waiting = [1, 0, 0, 'unhealthy'];
  assert.deepEqual(stateAfter(life, '35 seconds'), waiting);
  assert.deepEqual(stateAfter(life, 'About a minute'), waiting);
  // The next one is there, but Swarm waits before it starts it.
  const Labels = {
    'com.docker.swarm.service.name': 'web',
    'com.docker.swarm.task.name': 'web.1.y',
  };
  const next = { Labels, Created: 2, State: 'created', Status: 'Created' };
  const created = container('y', next);
  assert.deepEqual(stateAfter(life, '2 seconds', Labels, [created]), waiting);
  // Swarm made no new one: somebody may have scaled the service to zero.
  const unknown = [null, 0, 0, 'unknown'];
  assert.deepEqual(stateAfter(life, '2 minutes'), unknown);
  // It was well again before it was stopped.
  const recovered = life.toSpliced(2, 0, ['health_status: healthy']);
  assert.deepEqual(stateAfter(recovered, '5 seconds'), unknown);
  // Without Swarm only a person stops a container that is unhealthy.
  assert.deepEqual(stateAfter(life, '5 seconds', {}), [0, 0, 0, 'none']);
});

test('AT73 the version is that of the container started last, also when it fails', () => {
  const id = (digit: string) => `sha256:${digit.repeat(64)}`;
  const version = (...all: Partial<Container>[]) => {
    const [first] = only(
      ...all.map((it, i) =>
        container(`x${i}`, { Labels: compose('shop', 'web'), ...it }),
      ),
    );
    return [first?.state.image, first?.state.tag];
  };
  const old = { Image: 'reg:5000/shop/web:1.4', ImageID: id('a'), Created: 1 };
  assert.deepEqual(version(old), ['aaaaaaaaaaaa', '1.4']);
  const failed = {
    ...{ Image: 'reg:5000/shop/web:1.5@sha256:77', ImageID: id('b') },
    ...{ Created: 2, State: 'created', Status: 'Created' },
  };
  assert.deepEqual(version(failed, old), ['bbbbbbbbbbbb', '1.5']);
  assert.deepEqual(version({ Image: 'reg:5000/web', ImageID: id('c') }), [
    'cccccccccccc',
    undefined,
  ]);
  assert.deepEqual(version({ Image: id('d'), ImageID: id('d') })[1], undefined);
  assert.deepEqual(version({ Image: 'web:1' }), [undefined, undefined]);
});

test('AT74 reads the sums of Docker, of new versions and of old ones', () => {
  const total = (TotalSize?: number) => (TotalSize ? { TotalSize } : {});
  assert.deepEqual(
    storageOf({
      ...{ ImageUsage: total(50), ContainerUsage: total(20) },
      ...{ VolumeUsage: total(), BuildCacheUsage: total(7), LayersSize: 1 },
    }),
    { images: 50, containers: 20, volumes: 0, buildCache: 7 },
  );
  assert.deepEqual(
    storageOf({
      LayersSize: 50,
      Containers: [{ SizeRw: 4 }, {}],
      Volumes: [{ UsageData: { Size: 9 } }, { UsageData: { Size: -1 } }, {}],
      BuildCache: [
        { Size: 3, Shared: false },
        { Size: 8, Shared: true },
      ],
    }),
    { images: 50, containers: 4, volumes: 9, buildCache: 3 },
  );
  assert.throws(() => storageOf({}));
});

test('AT78 the logs of a service: what is not ready first, then the newest', () => {
  const Labels = compose('shop', 'web');
  const { logs } = summarize(
    [
      container('a', { Labels, Created: 3 }),
      container('b', { Labels, Created: 1, Status: 'Up (unhealthy)' }),
      container('c', { Labels, Created: 4 }),
    ],
    new Lifecycle(memory()),
  );
  assert.deepEqual(logs?.get('shop-web'), [
    '/containers/id-b/logs',
    '/containers/id-c/logs',
    '/containers/id-a/logs',
  ]);
});
