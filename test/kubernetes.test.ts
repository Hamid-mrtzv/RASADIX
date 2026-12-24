import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import { Kubernetes } from '../adapters/kubernetes.js';

/** Stands in for every variable and annotation of a real cluster. */
const SECRET = 'canary-in-a-variable';
const NOW = Date.parse('2026-12-01T10:45:20Z');

type Json = Record<string, unknown>;
type Lists = Record<string, Json[]>;
const servers: Server[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
});

/** An API server with these objects, in pages of two. */
async function cluster(lists: Lists, answer = 200, refused = '') {
  const asked: string[] = [];
  const server = createServer(({ method, url = '', headers }, response) => {
    const { pathname, searchParams } = new URL(url, 'http://api');
    asked.push(`${method} ${pathname} ${headers.authorization}`);
    const items = lists[pathname.split('/').at(-1) ?? ''] ?? [];
    const from = Number(searchParams.get('continue') ?? 0);
    const more = from + 2 < items.length;
    response.statusCode = refused && url.includes(refused) ? 403 : answer;
    response.end(
      JSON.stringify({
        metadata: more ? { continue: String(from + 2) } : {},
        items: items.slice(from, from + 2),
      }),
    );
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as AddressInfo;
  const problems: string[] = [];
  const memory = { ends: [] as string[] };
  let token = 0;
  const platform = new Kubernetes(
    { url: `http://127.0.0.1:${port}`, token: () => `t${++token}` },
    memory,
    (name, problem) => problem && problems.push(`${name}: ${problem}`),
    () => NOW,
  );
  return { platform, asked, problems, memory };
}

const meta = (name: string, extra: Json = {}) => ({
  ...{ name, namespace: 'shop', uid: `uid-${name}`, generation: 1 },
  creationTimestamp: '2026-12-01T08:00:00Z',
  annotations: { 'kubectl.kubernetes.io/last-applied-configuration': SECRET },
  ...extra,
});
const spec = (image = 'shop/web:1') => ({
  containers: [{ name: 'main', image, env: [{ name: 'KEY', value: SECRET }] }],
});
const workload = (
  name: string,
  replicas: number | undefined,
  image?: string,
) => ({
  metadata: meta(name),
  spec: {
    replicas,
    template: { metadata: { labels: { app: name } }, spec: spec(image) },
  },
});
const ownedBy = (kind: string, name: string) => ({
  ownerReferences: [{ kind, name, controller: true }],
});
const RUNS = { state: { running: {} }, ready: true, started: true };
const waits = (reason: string) => ({
  state: { waiting: { reason, message: SECRET } },
  ready: false,
  started: false,
});
const pod = (
  name: string,
  owner: Json,
  main: Json = RUNS,
  { status = {}, metadata = {}, ...more }: Record<string, Json> = {},
) => ({
  metadata: meta(name, { ...owner, ...metadata }),
  spec: { ...spec(), restartPolicy: 'Always', ...more.spec },
  status: {
    phase: 'Running',
    conditions: [{ type: 'Ready', status: main.ready ? 'True' : 'False' }],
    containerStatuses: [{ name: 'main', ...main }],
    ...status,
  },
});
/** A Deployment with its ReplicaSet and one pod for each status. */
const deployed = (name: string, replicas: number, ...pods: Json[]): Lists => ({
  deployments: [workload(name, replicas)],
  replicasets: [
    { metadata: meta(`${name}-1`, ownedBy('Deployment', name)), spec: {} },
  ],
  pods: pods.map((status, index) =>
    pod(`${name}-1-${index}`, ownedBy('ReplicaSet', `${name}-1`), status),
  ),
});
const states = async (lists: Lists) => {
  const { platform } = await cluster(lists);
  const { services } = await platform.read();
  return Object.fromEntries(
    services.map(({ service, state }) => {
      const { desired, running, ready, reason } = state;
      return [service, [desired, running, ready, reason]];
    }),
  );
};

test('AT68 counts what should run and what does, over several pages', async () => {
  const web = deployed(
    'web',
    5,
    RUNS,
    RUNS,
    RUNS,
    RUNS,
    waits('PodInitializing'),
  );
  const daemon = (name: string, status: Json) => ({
    ...workload(name, undefined),
    status,
  });
  const lists: Lists = {
    ...web,
    deployments: [
      ...(web.deployments ?? []),
      workload('off', 0),
      workload('one', undefined),
    ],
    statefulsets: [workload('db', 1, 'ghcr.io/x/postgres:18')],
    daemonsets: [
      daemon('agent', { desiredNumberScheduled: 2, observedGeneration: 1 }),
      daemon('fresh', { desiredNumberScheduled: 0, observedGeneration: 0 }),
    ],
    pods: [
      ...(web.pods ?? []),
      pod('db-0', ownedBy('StatefulSet', 'db')),
      pod('agent-a', ownedBy('DaemonSet', 'agent')),
    ],
  };
  const { platform, asked } = await cluster(lists);
  const { services } = await platform.read();
  const shown = Object.fromEntries(
    services.map(({ service, state }) => [service, state]),
  );
  assert.deepEqual(shown['shop-web'], {
    ...{ desired: 5, running: 4, ready: 4, reason: 'none', app: 'other' },
    object: 'shop/deployment/web',
    ...{ image: shown['shop-web']?.image, tag: '1' },
  });
  assert.match(String(shown['shop-web']?.image), /^[0-9a-f]{12}$/);
  assert.deepEqual(
    [shown['shop-db']?.app, shown['shop-db']?.object, shown['shop-db']?.ready],
    ['postgres', 'shop/statefulset/db', 1],
  );
  assert.equal(shown['shop-off']?.desired, 0);
  assert.equal(shown['shop-one']?.desired, 1);
  assert.deepEqual(
    [shown['shop-agent']?.desired, shown['shop-agent']?.ready],
    [2, 1],
  );
  // The cluster has not counted the nodes for it yet.
  assert.equal(shown['shop-fresh']?.desired, null);
  assert.equal(services.length, 6);
  assert.ok(asked.every((it) => it.startsWith('GET /api')));
  // The token is read again for each request.
  assert.equal(new Set(asked.map((it) => it.split(' ')[3])).size, asked.length);
});

test('AT68 pods without a list of their own are shown, and jobs are not', async () => {
  const removed = { metadata: { deletionTimestamp: '2026-12-01T10:45:00Z' } };
  const failed = { status: { phase: 'Failed', containerStatuses: [] } };
  const never = { spec: { restartPolicy: 'Never' } };
  assert.deepEqual(
    await states({
      deployments: [workload('web', 1)],
      pods: [
        pod('tool', {}),
        pod('evicted', {}, waits(''), failed),
        pod('etcd-node', ownedBy('Node', 'node')),
        pod('pg-1', ownedBy('Cluster', 'pg')),
        pod('pg-2', ownedBy('Cluster', 'pg'), waits('CrashLoopBackOff')),
        pod('pg-3', ownedBy('Cluster', 'pg'), waits(''), failed),
        pod('backup-1', ownedBy('Job', 'backup')),
        pod('script', {}, RUNS, never),
        pod('late', ownedBy('ReplicaSet', 'gone')),
        pod('old', {}, RUNS, removed),
      ],
    }),
    {
      'shop-web': [1, 0, 0, 'none'],
      'shop-tool': [1, 1, 1, 'none'],
      'shop-evicted': [1, 0, 0, 'none'],
      'shop-etcd-node': [1, 1, 1, 'none'],
      'shop-pg': [2, 1, 1, 'crash_loop'],
    },
  );
});

test('AT69 each reason why a pod does not come up stays apart', async () => {
  const room = {
    phase: 'Pending',
    conditions: [
      { type: 'PodScheduled', status: 'False', reason: 'Unschedulable' },
    ],
    containerStatuses: undefined,
  };
  const reasonOf = async (status: Json, extra?: Record<string, Json>) => {
    const lists = deployed('web', 1);
    const owner = ownedBy('ReplicaSet', 'web-1');
    lists.pods = [pod('web-1-0', owner, status, extra)];
    return (await states(lists))['shop-web']?.at(-1);
  };
  for (const [status, reason] of [
    [waits('CrashLoopBackOff'), 'crash_loop'],
    [waits('ErrImagePull'), 'image_pull'],
    [waits('ImagePullBackOff'), 'image_pull'],
    [waits('InvalidImageName'), 'image_pull'],
    [waits('CreateContainerConfigError'), 'config'],
    [waits('ContainerCreating'), 'none'],
    // It runs, but its own check says no. While it starts, nobody has asked yet.
    [{ ...RUNS, ready: false }, 'unhealthy'],
    [{ ...RUNS, ready: false, started: false }, 'none'],
  ] as const) {
    assert.equal(await reasonOf(status), reason, JSON.stringify(status));
  }
  assert.equal(await reasonOf({}, { status: room }), 'unschedulable');
  // Kubernetes 1.37 names no reason between two attempts, only both ends.
  const end = (exitCode: number) => ({
    terminated: { exitCode, reason: 'Error', finishedAt: null },
  });
  const again = { ready: false, started: false, lastState: end(3) };
  assert.equal(await reasonOf({ ...again, state: end(3) }), 'crash_loop');
  assert.equal(await reasonOf({ ...again, state: end(0) }), 'crash_loop');
  assert.equal(await reasonOf({ state: end(3), ready: false }), 'none');
  // One that prepares the pod has to end, but well.
  const prepares = (exitCode: number) => ({
    status: { initContainerStatuses: [{ ...again, state: end(exitCode) }] },
  });
  const later = waits('PodInitializing');
  assert.equal(await reasonOf(later, prepares(3)), 'crash_loop');
  assert.equal(await reasonOf(later, prepares(0)), 'none');
  const init = { initContainerStatuses: [waits('CrashLoopBackOff')] };
  assert.equal(
    await reasonOf(waits('PodInitializing'), { status: init }),
    'crash_loop',
  );
});

test('AT69 a program that cannot be started is a broken setting', async () => {
  const lastState = {
    terminated: { exitCode: 128, reason: 'StartError', finishedAt: null },
  };
  for (const status of [
    { ...waits('CrashLoopBackOff'), lastState },
    { ready: false, state: lastState, lastState },
  ]) {
    const shown = await states(deployed('web', 1, status));
    assert.deepEqual(shown, { 'shop-web': [1, 0, 0, 'config'] });
  }
});

test('AT69 a helper that runs beside the service has a sign as well', async () => {
  const lists = deployed('web', 1, RUNS);
  const beside = async (restartPolicy?: string) => {
    const helper = { name: 'helper', restartPolicy };
    lists.pods = [
      pod('web-1-0', ownedBy('ReplicaSet', 'web-1'), RUNS, {
        spec: { initContainers: [helper] },
        status: {
          conditions: [{ type: 'Ready', status: 'False' }],
          initContainerStatuses: [{ ...RUNS, ...helper, ready: false }],
        },
      }),
    ];
    return (await states(lists))['shop-web'];
  };
  assert.deepEqual(await beside('Always'), [1, 1, 0, 'unhealthy']);
  assert.deepEqual(await beside(), [1, 1, 0, 'none']);
});

test('AT68 a service is not healthy only because its lost pods are not counted', async () => {
  const failed = { status: { phase: 'Failed' } };
  const pg = (name: string, extra?: Record<string, Json>) =>
    pod(name, ownedBy('Cluster', 'pg'), RUNS, extra);
  const pods = [pg('pg-1'), pg('pg-2', failed), pg('pg-3', failed)];
  // They may have been replaced, or be missing. Nobody here says which.
  assert.deepEqual(await states({ pods }), {
    'shop-pg': [null, 1, 1, 'unknown'],
  });
  const alone = {
    replicasets: [{ metadata: meta('alone'), spec: { replicas: 3 } }],
    pods: [pod('alone-x', ownedBy('ReplicaSet', 'alone'))],
  };
  assert.deepEqual(await states(alone), { 'shop-alone': [3, 1, 1, 'none'] });
});

test('AT68 a pod that is meant to end counts nowhere, whatever comes first', async () => {
  const pods = [
    pod('pg-1', ownedBy('Cluster', 'pg')),
    pod('pg-setup', ownedBy('Cluster', 'pg'), waits(''), {
      spec: { restartPolicy: 'Never' },
    }),
  ];
  for (const list of [pods, pods.toReversed()]) {
    assert.deepEqual(await states({ pods: list }), {
      'shop-pg': [1, 1, 1, 'none'],
    });
  }
});

test('AT69 a new version that does not start is no fault of the old one', async () => {
  const lists = deployed('web', 1, RUNS, waits('ImagePullBackOff'));
  assert.deepEqual(await states(lists), { 'shop-web': [1, 1, 1, 'none'] });
});

test('AT69 every end is told once, and memory as the reason only when it was', async () => {
  const ended = (exitCode: number, reason: string, finishedAt: string) => ({
    ...waits('CrashLoopBackOff'),
    lastState: { terminated: { exitCode, reason, finishedAt } },
  });
  const lists = deployed(
    'web',
    5,
    ended(137, 'OOMKilled', '2026-12-01T10:44:00Z'),
    ended(3, 'Error', '2026-12-01T10:43:00Z'),
    // A child was killed long ago, and the container ended by itself.
    ended(1, 'OOMKilled', '2026-12-01T10:42:00Z'),
    ended(0, 'Completed', '2026-12-01T10:41:00Z'),
    ended(4, 'Error', '2026-12-01T09:00:00Z'),
  );
  const { platform, memory } = await cluster(lists);
  const { exits } = await platform.read();
  assert.deepEqual(
    exits.map(({ id, ...exit }) => exit),
    (
      [
        ['10:44', 137, true],
        ['10:43', 3, false],
        ['10:42', 1, false],
      ] as const
    ).map(([at, exitCode, oom]) => ({
      ...{
        service: 'shop-web',
        workload: 'web',
        planned: false,
        exitCode,
        oom,
      },
      time: Date.parse(`2026-12-01T${at}:00Z`) / 1000,
    })),
  );
  assert.equal(new Set(exits.map(({ id }) => id.join())).size, 3);
  assert.deepEqual((await platform.read()).exits, []);
  lists.pods = [];
  await platform.read();
  assert.deepEqual(memory.ends, []);
});

test('AT68 two things with one name are two services', async () => {
  const lists = {
    deployments: [
      workload('web', 1),
      { ...workload('b-c', 2), metadata: meta('b-c', { namespace: 'a' }) },
      { ...workload('c', 3), metadata: meta('c', { namespace: 'a-b' }) },
    ],
    statefulsets: [workload('web', 4)],
  };
  const names = Object.keys(await states(lists));
  assert.equal(new Set(names).size, 4);
  assert.deepEqual(
    names.map((name) => name.replace(/-[0-9a-f]{8}$/, '')),
    [
      'shop-web-deployment',
      'a-b-c-deployment',
      'a-b-c-deployment',
      'shop-web-statefulset',
    ],
  );
  assert.deepEqual(Object.keys(await states(lists)), names);
});

const service = (name: string, extra: Json = {}) => ({
  metadata: meta(name),
  spec: {
    selector: { app: name },
    ports: [{ name: 'web', port: 80, targetPort: 8080 }],
    ...extra,
  },
});
const slice = (name: string, port: number, ...endpoints: Json[]) => ({
  metadata: meta(`${name}-x`, {
    labels: { 'kubernetes.io/service-name': name },
  }),
  addressType: 'IPv4',
  ports: [{ name: 'web', port }],
  endpoints,
});
const rule = (host: string | undefined, name: string, more: Json = {}) => ({
  host,
  http: {
    paths: [
      { path: '/api', backend: { service: { name: 'other' } } },
      {
        path: '/',
        backend: { service: { name, port: { number: 80 } } },
        ...more,
      },
    ],
  },
});

test('AT70 an Ingress leads to its service and the addresses that are ready', async () => {
  const lists: Lists = {
    ...deployed('web', 1),
    services: [
      service('web'),
      service('idle'),
      service('away', { type: 'ExternalName', selector: undefined }),
    ],
    endpointslices: [
      slice(
        'web',
        8080,
        { addresses: ['10.0.0.1'], conditions: { ready: true } },
        { addresses: ['10.0.0.2'], conditions: { ready: false } },
      ),
      {
        ...slice('web', 8080, { addresses: ['fd00::1'] }),
        addressType: 'IPv6',
      },
      slice('idle', 8080, {
        addresses: ['10.0.0.3'],
        conditions: { ready: false },
      }),
    ],
    ingresses: [
      {
        // The newer of two for one domain, as a canary is.
        metadata: meta('a', { creationTimestamp: '2026-12-01T09:00:00Z' }),
        spec: { rules: [rule('Shop.example.com', 'idle')] },
      },
      {
        metadata: meta('b'),
        spec: {
          tls: [{ hosts: ['*.example.com'] }],
          rules: [
            rule('shop.example.com', 'web'),
            rule('port.example.com', 'web', {
              backend: { service: { name: 'web', port: { name: 'web' } } },
            }),
            rule('idle.example.com', 'idle'),
            rule('gone.other.com', 'gone'),
            rule('away.other.com', 'away'),
            rule('*.other.com', 'web'),
            rule(undefined, 'web'),
            rule('api.other.com', 'web', { path: '/v2' }),
          ],
        },
        status: {
          loadBalancer: {
            ingress: [{ hostname: 'localhost' }, { ip: '192.0.2.1' }],
          },
        },
      },
    ],
  };
  const { platform, problems } = await cluster(lists);
  const { routes } = await platform.read();
  const shown = Object.fromEntries(
    (routes ?? []).map(({ host, ...route }) => [host, route]),
  );
  const secure = { tls: true, at: { host: '192.0.2.1', port: 443 } };
  const open = { tls: false, at: { host: '192.0.2.1', port: 80 } };
  const servers = ['http://10.0.0.1:8080', 'http://[fd00::1]:8080'];
  assert.deepEqual(shown, {
    'shop.example.com': { ...secure, service: 'shop-web', servers },
    'port.example.com': { ...secure, service: 'shop-web', servers },
    'idle.example.com': { ...secure, service: null, servers: [] },
    'gone.other.com': { ...open, service: null, servers: [] },
    'away.other.com': { ...open, service: null, servers: null },
  });
  assert.deepEqual(problems, [
    'ingresses: 3 names have no single first page and are not checked',
  ]);
});

test('AT67 no variable, annotation or message of a pod is kept', async () => {
  const { platform, memory, problems } = await cluster({
    ...deployed('web', 1, waits('CreateContainerConfigError')),
    services: [service('web')],
    ingresses: [{ metadata: meta('web'), spec: { rules: [rule('*', 'web')] } }],
  });
  const snapshot = await platform.read();
  assert.ok(snapshot.services.length > 0);
  assert.equal(problems.length, 1);
  assert.ok(!JSON.stringify([snapshot, memory, problems]).includes(SECRET));
});

test('AT68 a cluster that refuses or answers nonsense gives no state at all', async () => {
  const refused = await cluster({}, 403);
  await assert.rejects(refused.platform.read(), {
    message: '/api/v1/pods answered 403',
  });
  const broken = await cluster({ pods: [{ metadata: { name: SECRET } }] });
  await assert.rejects(broken.platform.read(), {
    message: '/api/v1/pods returned an unexpected list',
  });
});

test('AT73 another image in the template is another version', async () => {
  const version = async (image: string) => {
    const { platform } = await cluster({
      deployments: [workload('web', 1, image)],
    });
    const { services } = await platform.read();
    return [services[0]?.state.image, services[0]?.state.tag];
  };
  const [first, tag] = await version('reg:5000/shop/web:1.4');
  assert.equal(tag, '1.4');
  assert.deepEqual(await version('reg:5000/shop/web:1.4'), [first, tag]);
  assert.notEqual((await version('reg:5000/shop/web:1.5'))[0], first);
});

const cronjob = (hours: string | undefined, status: Json) => ({
  metadata: meta('dump', {
    annotations: {
      other: SECRET,
      ...(hours && { 'rasadix.io/backup-hours': hours }),
    },
  }),
  spec: { jobTemplate: { spec: { template: { spec: spec() } } } },
  status,
});

test('AT77 a marked CronJob tells how its last run ended, and only once', async () => {
  const lists: Lists = { cronjobs: [cronjob(undefined, {})] };
  const { platform, problems, memory } = await cluster(lists);
  const next = async (...jobs: Json[]) => {
    lists.cronjobs = jobs;
    return (await platform.read()).backups?.map(({ service, data }) => [
      ...[service, data.backup, data.status, data.dueHours],
      data.endedAt?.slice(11, 16),
    ]);
  };
  const first = {
    lastScheduleTime: '2026-12-01T02:00:00Z',
    lastSuccessfulTime: '2026-12-01T02:03:00Z',
  };
  const job = ['shop-dump', 'dump'];
  assert.deepEqual(await next(cronjob(undefined, first)), []);
  assert.deepEqual(await next(cronjob('26', {})), []);
  assert.deepEqual(await next(cronjob('26', first)), [
    [...job, 'success', 26, '02:03'],
  ]);
  assert.deepEqual(await next(cronjob('26', first)), []);
  const second = { ...first, lastScheduleTime: '2026-12-01T08:00:00Z' };
  assert.deepEqual(await next(cronjob('26', { ...second, active: [{}] })), []);
  assert.deepEqual(await next(cronjob('26', second)), [
    // The next run could be told by its time, however often this one is told.
    [...job, 'failed', 26, '08:00'],
  ]);
  assert.deepEqual(await next(cronjob('26', second)), []);
  assert.deepEqual(problems, []);
  // A slip of the pen is told, and the backup is still expected as before.
  assert.deepEqual(await next(cronjob('26h', second)), []);
  assert.match(
    problems[0] ?? '',
    /^backups: 1 have a rasadix.io\/backup-hours/,
  );
  assert.deepEqual(await next(), [[...job, 'retired', 26, undefined]]);
  assert.deepEqual(await next(), []);
  assert.ok(!JSON.stringify([memory, problems]).includes(SECRET));
});

test('AT77 an account that may not list CronJobs still sees the services', async () => {
  const lists = deployed('web', 1, RUNS);
  const { platform, problems, memory } = await cluster(lists, 200, 'cronjobs');
  const told = { service: 'shop-dump', dueHours: 26, object: 'x', told: 'y' };
  Object.assign(memory, { backups: { uid: told } });
  const { services, backups } = await platform.read();
  assert.equal(services.length, 1);
  assert.deepEqual(backups, []);
  // Not seen is not gone.
  assert.deepEqual(memory, { ...memory, backups: { uid: told } });
  assert.deepEqual(problems, ['backups: /apis/batch/v1/cronjobs answered 403']);
});

test('AT73 an image with a tag nobody can pull does not hide its service', async () => {
  const lists: Lists = { deployments: [workload('web', 1, 'web:1.2+build5')] };
  const { platform } = await cluster(lists);
  const state = (await platform.read()).services[0]?.state;
  assert.equal(state?.tag, undefined);
  assert.match(state?.image ?? '', /^[0-9a-f]{12}$/);
});

test('AT78 a container that came back also shows the log before its end', async () => {
  const crashed = (finishedAt: string) => ({
    ...{ ...RUNS, lastState: { terminated: { exitCode: 1, finishedAt } } },
  });
  const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toJSON();
  const { platform } = await cluster(
    deployed('web', 2, crashed(ago(1)), crashed(ago(60))),
  );
  const paths = (await platform.read()).logs?.get('shop-web') ?? [];
  assert.deepEqual(
    paths.map((path) => path.split('/').slice(-2).join('/')),
    [
      'web-1-0/log?container=main&previous=true',
      'web-1-0/log?container=main',
      'web-1-1/log?container=main',
    ],
  );
});

test('AT78 the logs of a service, first of the pods and containers not ready', async () => {
  const lists = deployed('web', 3, RUNS, waits('CrashLoopBackOff'), {
    ...waits('CrashLoopBackOff'),
    lastState: { terminated: { exitCode: 1, finishedAt: null } },
  });
  const { platform, asked } = await cluster(lists);
  const { logs } = await platform.read();
  const paths = logs?.get('shop-web') ?? [];
  assert.deepEqual(
    paths.map((path) => path.split('/').at(-2)),
    // The second one never ran, so it has no log.
    ['web-1-2', 'web-1-0'],
  );
  await platform.log(String(paths[0]), NOW);
  assert.match(
    asked.at(-1) ?? '',
    /^GET \/api\/v1\/namespaces\/shop\/pods\/web-1-2\/log /,
  );
});
