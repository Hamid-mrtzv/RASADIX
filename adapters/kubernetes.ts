import { createHash } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { isIP } from 'node:net';
import { appOf, type Snapshot, type State, tagOf } from './docker.js';
import { limited } from './logs.js';
import type { Listed } from './routes.js';
import { nameOf } from './target.js';

/** What the API returns, reduced to the fields that are read below. */
interface Meta {
  name: string;
  namespace: string;
  uid: string;
  creationTimestamp: string;
  generation?: number;
  deletionTimestamp?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  ownerReferences?: { kind: string; name: string; controller?: boolean }[];
}
interface Terminated {
  exitCode: number;
  reason?: string;
  finishedAt: string | null;
}
interface ContainerStatus {
  name: string;
  ready: boolean;
  started?: boolean | null;
  state?: {
    running?: object;
    waiting?: { reason?: string };
    terminated?: Terminated;
  };
  lastState?: { terminated?: Terminated };
}
interface PodSpec {
  containers: { image?: string }[];
  initContainers?: { name: string; image?: string; restartPolicy?: string }[];
  restartPolicy?: string;
}
interface RawPod {
  metadata: Meta;
  spec: PodSpec;
  status: {
    phase?: string;
    conditions?: { type: string; status: string; reason?: string }[];
    initContainerStatuses?: ContainerStatus[];
    containerStatuses?: ContainerStatus[];
  };
}
interface RawWorkload {
  metadata: Meta;
  spec: {
    replicas?: number;
    template: { metadata?: Partial<Meta>; spec: PodSpec };
  };
  status?: { desiredNumberScheduled?: number; observedGeneration?: number };
}
interface RawReplicaSet {
  metadata: Meta;
  spec: { replicas?: number };
}
interface RawCronJob {
  metadata: Meta;
  status?: {
    active?: object[] | null;
    lastScheduleTime?: string | null;
    lastSuccessfulTime?: string | null;
  };
}
interface RawService {
  metadata: Meta;
  spec: {
    type?: string;
    selector?: Record<string, string>;
    ports?: { name?: string; port: number }[];
  };
}
interface RawSlice {
  metadata: Meta;
  addressType: string;
  endpoints?:
    | { addresses: string[]; conditions?: { ready?: boolean } }[]
    | null;
  ports?: { name?: string; port?: number }[] | null;
}
interface IngressPath {
  path?: string;
  backend: {
    service?: { name: string; port?: { name?: string; number?: number } };
  };
}
interface RawIngress {
  metadata: Meta;
  spec: {
    tls?: { hosts?: string[] }[];
    rules?: { host?: string; http?: { paths: IngressPath[] } }[];
  };
  status?: {
    loadBalancer?: { ingress?: { ip?: string; hostname?: string }[] };
  };
}

const KINDS = ['Deployment', 'StatefulSet', 'DaemonSet'] as const;
type Kind = (typeof KINDS)[number];

type Owner = { kind: string; name: string } | null;
interface Pod {
  namespace: string;
  name: string;
  uid: string;
  owner: Owner;
  app: State['app'];
  /** False for a pod that is meant to end, such as one of a script. */
  lasting: boolean;
  failed: boolean;
  running: boolean;
  ready: boolean;
  reason: State['reason'];
  version: Version;
  /** Its containers, first those that are not ready, and when the run before ended. */
  containers: { name: string; before: number }[];
  ends: { container: string; exitCode: number; oom: boolean; time: number }[];
}
interface Workload {
  kind: Kind;
  namespace: string;
  name: string;
  desired: number | null;
  /** What its pods will carry, even when none exists. */
  labels: Record<string, string>;
  app: State['app'];
  version: Version;
}
type Version = Pick<State, 'image' | 'tag'>;
/** A CronJob that its owner marked as a backup. */
interface BackupJob {
  uid: string;
  namespace: string;
  name: string;
  dueHours: number;
  running: boolean;
  startedAt: string | null;
  succeededAt: string | null;
}

/** What to call the reasons for which the kubelet keeps a container waiting. */
const WAITING: Record<string, State['reason']> = {
  CrashLoopBackOff: 'crash_loop',
  ErrImagePull: 'image_pull',
  ImagePullBackOff: 'image_pull',
  ErrImageNeverPull: 'image_pull',
  InvalidImageName: 'image_pull',
  ImageInspectError: 'image_pull',
  RegistryUnavailable: 'image_pull',
  SignatureValidationFailed: 'image_pull',
  CreateContainerConfigError: 'config',
  CreateContainerError: 'config',
  RunContainerError: 'config',
};
/** When the instances differ, the first of these is told. */
const ORDER = [
  'config',
  'image_pull',
  'crash_loop',
  'unschedulable',
  'unhealthy',
] as const;
/** A container that was killed for lack of memory ends with SIGKILL. */
const KILLED = 137;

/** "26" means that a backup has to succeed at least every 26 hours. */
const BACKUP_HOURS = 'rasadix.io/backup-hours';

const DEADLINE = 10_000;
const PAGE = 500;
/** The server refuses older ones, and the state file may be lost with its pod. */
const RECENT = 25 * 60_000;
/** Its last lines may lie in the minute whose log is read. */
const ENDED = 3 * 60_000;

const controllerOf = ({ ownerReferences = [] }: Meta): Owner => {
  const owner = ownerReferences.find(({ controller }) => controller);
  return owner ? { kind: owner.kind, name: owner.name } : null;
};

const appIn = ({ containers }: PodSpec): State['app'] =>
  containers
    .map(({ image = '' }) => appOf(image))
    .find((app) => app !== 'other') ?? 'other';

/** The images as they are written. Under one name another one may be pulled later. */
function versionOf({ initContainers = [], containers }: PodSpec): Version {
  const images = [...initContainers, ...containers].map(({ image }) => image);
  const hash = createHash('sha256').update(JSON.stringify(images));
  return {
    image: hash.digest('hex').slice(0, 12),
    ...tagOf(containers[0]?.image ?? ''),
  };
}

function backupOf({ metadata, status = {} }: RawCronJob): BackupJob | null {
  const { uid, namespace, name, annotations } = metadata;
  const hours = annotations?.[BACKUP_HOURS];
  if (hours === undefined) return null;
  const dueHours = Number(hours);
  return {
    ...{ uid, namespace, name, dueHours },
    running: Boolean(status.active?.length),
    startedAt: status.lastScheduleTime ?? null,
    succeededAt: status.lastSuccessfulTime ?? null,
  };
}

function endsOf({ name, state, lastState }: ContainerStatus): Pod['ends'] {
  return [state?.terminated, lastState?.terminated].flatMap((end) =>
    end?.exitCode && end.finishedAt
      ? {
          container: name,
          exitCode: end.exitCode,
          // It is also reported when only a child was killed and the rest went on.
          oom: end.reason === 'OOMKilled' && end.exitCode === KILLED,
          time: Date.parse(end.finishedAt),
        }
      : [],
  );
}

/** Between two attempts, some versions only show how the last two ended. */
const loops = ({ state, lastState }: ContainerStatus) =>
  Boolean(state?.terminated && lastState?.terminated);

/** Its command does not exist, for one. Trying again and again changes nothing. */
const cannotStart = ({ state, lastState }: ContainerStatus) =>
  [state?.terminated, lastState?.terminated].some(
    (end) =>
      end?.reason === 'StartError' || end?.reason === 'ContainerCannotRun',
  );

function podOf({ metadata, spec, status }: RawPod): Pod | null {
  // It is being removed on purpose, or was replaced already.
  if (metadata.deletionTimestamp) return null;
  const { containerStatuses: main = [], initContainerStatuses: init = [] } =
    status;
  const is = (type: string, value: string, reason?: string) =>
    (status.conditions ?? []).some(
      (it) =>
        it.type === type &&
        it.status === value &&
        (!reason || it.reason === reason),
    );
  // Some of `init` do not end, but run beside the others.
  const helpers = (spec.initContainers ?? [])
    .filter(({ restartPolicy }) => restartPolicy === 'Always')
    .map(({ name }) => name);
  const [beside, before] = [true, false].map((it) =>
    init.filter(({ name }) => helpers.includes(name) === it),
  ) as [ContainerStatus[], ContainerStatus[]];
  const steady = [...main, ...beside];
  const reasons = [
    [...init, ...main].some((it) => !it.state?.running && cannotStart(it)) &&
      'config',
    ...[...init, ...main].map(
      ({ state }) => WAITING[state?.waiting?.reason ?? ''],
    ),
    // Those that prepare the pod have to end, and stay so when they end well.
    (steady.some(loops) ||
      before.some((it) => loops(it) && it.state?.terminated?.exitCode)) &&
      'crash_loop',
    is('PodScheduled', 'False', 'Unschedulable') && 'unschedulable',
    // Without a check of its own, a container that runs is ready at once.
    steady.some(
      ({ state, ready, started }) =>
        state?.running && !ready && started !== false,
    ) && 'unhealthy',
  ];
  const failed = status.phase === 'Failed';
  const owner = controllerOf(metadata);
  return {
    namespace: metadata.namespace,
    name: metadata.name,
    uid: metadata.uid,
    // A node also "owns" the pods that lie on it as files.
    owner: owner?.kind === 'Node' ? null : owner,
    app: appIn(spec),
    version: versionOf(spec),
    containers: [...init, ...main]
      .filter(
        ({ state, lastState }) => !state?.waiting || lastState?.terminated,
      )
      .sort((a, b) => Number(a.ready) - Number(b.ready))
      .map(({ name, state, lastState }) => ({
        name,
        // While one waits, its log is still that of the last run.
        before: state?.waiting
          ? 0
          : Date.parse(lastState?.terminated?.finishedAt ?? '') || 0,
      })),
    lasting: (spec.restartPolicy ?? 'Always') === 'Always',
    failed,
    // One container that does not run keeps the whole pod from its visitors.
    running:
      !failed && main.length > 0 && main.every(({ state }) => state?.running),
    ready: !failed && is('Ready', 'True'),
    reason: ORDER.find((it) => reasons.includes(it)) ?? 'none',
    ends: [...init, ...main].flatMap(endsOf),
  };
}

const workloadOf =
  (kind: Kind) =>
  ({ metadata, spec, status = {} }: RawWorkload): Workload => {
    const { desiredNumberScheduled = null, observedGeneration = 0 } = status;
    const current = observedGeneration >= (metadata.generation ?? 0);
    return {
      kind,
      namespace: metadata.namespace,
      name: metadata.name,
      desired:
        kind !== 'DaemonSet'
          ? (spec.replicas ?? 1)
          : current
            ? desiredNumberScheduled
            : null,
      labels: spec.template.metadata?.labels ?? {},
      app: appIn(spec.template.spec),
      version: versionOf(spec.template.spec),
    };
  };

const replicaSetOf = ({ metadata, spec }: RawReplicaSet) => ({
  key: `${metadata.namespace}/${metadata.name}`,
  owner: controllerOf(metadata),
  desired: spec.replicas ?? 1,
});

const serviceOf = ({ metadata, spec }: RawService) => ({
  key: `${metadata.namespace}/${metadata.name}`,
  namespace: metadata.namespace,
  external: spec.type === 'ExternalName',
  selector: Object.entries(spec.selector ?? {}),
  ports: (spec.ports ?? []).map(({ name = '', port }) => ({ name, port })),
});

const sliceOf = ({ metadata, addressType, endpoints, ports }: RawSlice) => ({
  service: `${metadata.namespace}/${metadata.labels?.['kubernetes.io/service-name']}`,
  addresses:
    addressType === 'FQDN'
      ? []
      : (endpoints ?? [])
          .filter(({ conditions }) => conditions?.ready !== false)
          .flatMap(({ addresses }) => addresses),
  ports: (ports ?? []).map(({ name = '', port }) => ({ name, port })),
});

const ingressOf = ({ metadata, spec, status }: RawIngress) => ({
  namespace: metadata.namespace,
  created: metadata.creationTimestamp,
  name: metadata.name,
  // An entry without names stands for all of them.
  tls: (spec.tls ?? []).flatMap(({ hosts }) => hosts ?? ['*']),
  rules: (spec.rules ?? []).map(({ host = '', http }) => ({
    host: host.toLowerCase(),
    // Only this one says who answers a request for the first page.
    service: http?.paths.find(({ path }) => (path || '/') === '/')?.backend
      .service,
  })),
  address: (status?.loadBalancer?.ingress ?? [])
    .map(({ ip, hostname }) => ip || hostname || '')
    .find((it) => it && !/^(127\.|::1$|localhost$)/.test(it)),
});

interface Cluster {
  pods: (Pod | null)[];
  replicaSets: ReturnType<typeof replicaSetOf>[];
  workloads: Workload[];
  services: ReturnType<typeof serviceOf>[];
  slices: ReturnType<typeof sliceOf>[];
  ingresses: ReturnType<typeof ingressOf>[];
  /** Null when they could not be listed. */
  backups: (BackupJob | null)[] | null;
}

/** Which ends were handed over, so each one is an event once. */
export interface Memory {
  ends: string[];
  /** What was told about each backup, so its end is noticed as well. */
  backups?: Record<
    string,
    { service: string; dueHours: number; object: string; told: string }
  >;
}

interface Entry {
  kind: string;
  namespace: string;
  name: string;
  /** Null when no list says how many there should be. */
  workload: Workload | null;
  /** What a ReplicaSet of its own asks for. */
  replicas?: number;
  pods: Pod[];
}

/** Everything the cluster shows now. */
export function summarize(
  cluster: Cluster,
  memory: Memory,
  now: number,
): Snapshot & { left: number } {
  const entries = new Map<string, Entry>();
  for (const workload of cluster.workloads) {
    const { kind, namespace, name } = workload;
    const key = `${namespace}/${kind}/${name}`;
    entries.set(key, { kind, namespace, name, workload, pods: [] });
  }
  const sets = new Map(cluster.replicaSets.map((it) => [it.key, it]));
  for (const pod of cluster.pods) {
    if (!pod) continue;
    let { owner } = pod;
    let replicas: number | undefined;
    if (owner?.kind === 'ReplicaSet') {
      const above = sets.get(`${pod.namespace}/${owner.name}`);
      // It was removed between the two lists, and its pods will follow.
      if (above === undefined) continue;
      if (above.owner) owner = above.owner;
      else replicas = above.desired;
    }
    const { kind, name } = owner ?? { kind: 'Pod', name: pod.name };
    const key = `${pod.namespace}/${kind}/${name}`;
    const known = entries.get(key);
    if (known?.workload) known.pods.push(pod);
    // A job ends by itself. The rest of these was removed between the lists.
    else if (!pod.lasting || [...KINDS, 'Job'].includes(kind)) continue;
    else if (known) known.pods.push(pod);
    else {
      const { namespace } = pod;
      const own = { kind, namespace, name, workload: null, replicas };
      entries.set(key, { ...own, pods: [pod] });
    }
  }

  const all = [...entries.values()];
  const plain = Map.groupBy(all, (it) => nameOf([it.namespace, it.name]));
  const names = new Map(
    all.map((entry) => {
      const { namespace, kind, name } = entry;
      const own = nameOf([namespace, name]);
      const shared = (plain.get(own)?.length ?? 0) > 1;
      return [
        entry,
        shared ? nameOf([namespace, name, kind.toLowerCase()], true) : own,
      ];
    }),
  );
  const serviceName = (entry: Entry) => names.get(entry) as string;

  const seen = new Set(memory.ends);
  const ends = all.flatMap((entry) =>
    entry.pods.flatMap(({ uid, ends }) =>
      ends.map((end) => ({
        entry,
        end,
        id: `${uid}/${end.container}/${end.time}`,
      })),
    ),
  );
  memory.ends = ends.map(({ id }) => id);

  const { routes, left } = routesOf(cluster, all, serviceName);
  return {
    routes,
    left,
    owners: new Map(),
    backups: backupsOf(cluster.backups, memory),
    logs: new Map(
      all.map((entry) => [
        serviceName(entry),
        entry.pods
          .toSorted((a, b) => Number(a.ready) - Number(b.ready))
          .flatMap(({ namespace, name, containers }) =>
            containers.flatMap((it) => {
              const path = `/api/v1/namespaces/${namespace}/pods/${name}/log?container=${it.name}`;
              // Kubernetes keeps the log of each run by itself.
              return now - it.before < ENDED
                ? [`${path}&previous=true`, path]
                : [path];
            }),
          ),
      ]),
    ),
    services: all.map((entry) => ({
      service: serviceName(entry),
      state: stateOf(entry),
    })),
    exits: ends
      .filter(({ id, end }) => !seen.has(id) && now - end.time < RECENT)
      .map(({ entry, end: { time, exitCode, oom }, id }) => ({
        service: serviceName(entry),
        workload: nameOf([entry.name]),
        id: ['kubernetes', id],
        time: time / 1000,
        exitCode,
        // A stop that someone asked for removes the pod, and it is not listed.
        planned: false,
        oom,
      })),
  };
}

function stateOf(entry: Entry): State {
  const { kind, namespace, name, workload, replicas, pods } = entry;
  // Whoever replaced a failed pod leaves the old one for the record.
  const counted = pods.filter(({ failed }) => !failed || kind === 'Pod');
  const ready = pods.filter((pod) => pod.ready).length;
  const listed = workload ? workload.desired : replicas;
  // Without a number, failed pods may have been replaced or may be missing.
  const unsure = counted.length < pods.length && ready >= counted.length;
  const desired =
    listed !== undefined ? listed : unsure ? null : counted.length;
  const reasons = counted.map(({ reason }) => reason);
  const object = workload
    ? `${namespace}/${kind.toLowerCase()}/${name}`
    : `${namespace}/pod/${pods[0]?.name}`;
  return {
    desired,
    running: pods.filter(({ running }) => running).length,
    ready,
    reason:
      desired === null
        ? 'unknown'
        : ready >= desired
          ? // A new version that does not start leaves the old one in service.
            'none'
          : (ORDER.find((it) => reasons.includes(it)) ?? 'none'),
    app: workload?.app ?? pods[0]?.app ?? 'other',
    object,
    ...(workload ?? pods[0])?.version,
  };
}

/** Five weeks leave room for a monthly one. */
const isDue = (hours: number) =>
  Number.isInteger(hours) && hours >= 1 && hours <= 840;

/** Told when something changed, not every minute. */
function backupsOf(
  jobs: Cluster['backups'],
  memory: Memory,
): Snapshot['backups'] {
  // Not seen is not gone.
  if (!jobs) return [];
  const before = memory.backups ?? {};
  const now: typeof before = {};
  const news: NonNullable<Snapshot['backups']> = [];
  for (const job of jobs) {
    if (!job) continue;
    const known = before[job.uid];
    if (!isDue(job.dueHours)) {
      // A slip of the pen does not end it.
      if (known) now[job.uid] = known;
      continue;
    }
    const { uid, namespace, name, dueHours } = job;
    const service = nameOf([namespace, name]);
    const object = `${namespace}/cronjob/${name}`;
    const { startedAt, succeededAt, running } = job;
    // Kubernetes notes the end of a run and its success at once.
    const failed = !running && startedAt && startedAt > (succeededAt ?? '');
    const told = `${dueHours}/${succeededAt}/${failed ? startedAt : ''}`;
    now[uid] = { service, dueHours, object, told };
    if (before[uid]?.told === told) continue;
    const data = { backup: name, dueHours, object };
    const id = [uid, told];
    if (
      succeededAt &&
      !before[uid]?.told.startsWith(`${dueHours}/${succeededAt}/`)
    ) {
      const success = {
        ...data,
        status: 'success',
        endedAt: succeededAt,
      } as const;
      news.push({ service, id: [...id, 'success'], data: success });
    }
    if (failed) {
      // Its planned start: when it ended is not said, and this stays the same.
      const failure = {
        ...data,
        status: 'failed',
        endedAt: startedAt,
      } as const;
      news.push({ service, id: [...id, 'failed'], data: failure });
    }
  }
  for (const [uid, { service, dueHours, object, told }] of Object.entries(
    before,
  )) {
    if (now[uid]) continue;
    const backup = object.split('/').at(-1) as string;
    news.push({
      service,
      id: [uid, told, 'retired'],
      data: { backup, dueHours, object, status: 'retired' },
    });
  }
  memory.backups = now;
  return news;
}

/** The domains of every Ingress, and how many of their names are not checked. */
function routesOf(
  { ingresses, services, slices }: Cluster,
  entries: Entry[],
  serviceName: (entry: Entry) => string,
): { routes: Listed[]; left: number } {
  const known = new Map(services.map((it) => [it.key, it]));
  const routes = new Map<string, Listed>();
  const skipped = new Set<string>();
  // Of two for one domain, proxies prefer the older one.
  const byAge = ingresses.toSorted((a, b) =>
    `${a.created} ${a.name}` < `${b.created} ${b.name}` ? -1 : 1,
  );
  for (const { namespace, tls, rules, address } of byAge) {
    for (const { host, service: target } of rules) {
      if (routes.has(host)) continue;
      if (!target || !host || host.includes('*')) {
        skipped.add(host);
        continue;
      }
      const secure = tls.some(
        (name) =>
          name === '*' ||
          name === host ||
          (name.startsWith('*.') && host.replace(/^[^.]+/, '*') === name),
      );
      const service = known.get(`${namespace}/${target.name}`);
      const port = service?.ports.find(
        ({ name, port }) =>
          port === target.port?.number || (name && name === target.port?.name),
      );
      const servers = slices
        .filter((it) => service && it.service === service.key)
        .flatMap(({ addresses, ports }) => {
          const at = ports.find(({ name }) => name === port?.name)?.port;
          return at
            ? addresses.map(
                (it) => `http://${isIP(it) === 6 ? `[${it}]` : it}:${at}`,
              )
            : [];
        });
      const owners = entries.filter(
        (it) =>
          it.namespace === namespace &&
          service?.selector.length &&
          service.selector.every(
            ([key, value]) => it.workload?.labels[key] === value,
          ),
      );
      routes.set(host, {
        host,
        tls: secure,
        // Two workloads behind one name: a guess could blame the wrong one.
        service:
          owners.length === 1 && owners[0] ? serviceName(owners[0]) : null,
        at: address ? { host: address, port: secure ? 443 : 80 } : null,
        servers: service?.external ? null : [...new Set(servers)],
      });
    }
  }
  return {
    routes: [...routes.values()],
    left: [...skipped].filter((host) => !routes.has(host)).length,
  };
}

/** Reads one cluster with an account that may only list a few kinds of objects. */
export class Kubernetes {
  constructor(
    private readonly api: {
      url: string;
      ca?: string;
      /** Asked every time, because the cluster replaces the token. */
      token: () => string;
    },
    private readonly memory: Memory,
    private readonly report: (name: string, problem: string) => void,
    private readonly clock: () => number = Date.now,
  ) {}

  async read(): Promise<Snapshot> {
    // An owner exists before its pods, so in this order each pod finds its own.
    const pods = await this.list('/api/v1/pods', podOf);
    let unlisted = '';
    const [replicaSets, services, slices, ingresses, backups, ...workloads] =
      await Promise.all([
        this.list('/apis/apps/v1/replicasets', replicaSetOf),
        this.list('/api/v1/services', serviceOf),
        this.list('/apis/discovery.k8s.io/v1/endpointslices', sliceOf),
        this.list('/apis/networking.k8s.io/v1/ingresses', ingressOf),
        this.list('/apis/batch/v1/cronjobs', backupOf).catch(
          ({ code, message }) => {
            // The rest of the cluster is worth more than its backups.
            unlisted = String(code ?? message);
            return null;
          },
        ),
        ...KINDS.map((kind) =>
          this.list(`/apis/apps/v1/${kind.toLowerCase()}s`, workloadOf(kind)),
        ),
      ]);
    const cluster = {
      ...{ pods, replicaSets, services, slices, ingresses, backups },
      workloads: workloads.flat(),
    };
    const wrong = backups?.filter((it) => it && !isDue(it.dueHours)).length;
    this.report(
      'backups',
      wrong
        ? `${wrong} have a ${BACKUP_HOURS} that is no whole number from 1 to 840`
        : unlisted,
    );
    const { left, ...snapshot } = summarize(cluster, this.memory, this.clock());
    this.report(
      'ingresses',
      left ? `${left} names have no single first page and are not checked` : '',
    );
    return snapshot;
  }

  /**
   * A pod also carries the variables written into it, and Kubernetes cannot leave
   * them out. So each page is reduced to the fields above before anything is kept.
   */
  private async list<Raw, T>(path: string, pick: (item: Raw) => T) {
    const items: T[] = [];
    let next = '';
    do {
      const query = new URLSearchParams({ limit: String(PAGE) });
      if (next) query.set('continue', next);
      const text = await this.get(path, `${path}?${query}`);
      try {
        const page = JSON.parse(text);
        for (const item of page.items) items.push(pick(item));
        next = page.metadata?.continue ?? '';
      } catch {
        // The error itself may quote what was read.
        throw new Error(`${path} returned an unexpected list`);
      }
    } while (next);
    return items;
  }

  /** The last lines of one log since `from`, each with its time. */
  async log(path: string, from: number): Promise<string> {
    const since = new Date(from).toISOString();
    return limited(
      await this.open(
        'pods/log',
        `${path}&timestamps=true&tailLines=500&sinceTime=${since}`,
      ),
    );
  }

  private async get(path: string, address: string) {
    const response = await this.open(path, address);
    let text = '';
    for await (const part of response.setEncoding('utf8')) text += part;
    return text;
  }

  private open(path: string, address: string) {
    const { url, ca, token } = this.api;
    const options = {
      ...(ca && { ca }),
      agent: false,
      headers: { authorization: `Bearer ${token()}` },
      signal: AbortSignal.timeout(DEADLINE),
    };
    const { get } = url.startsWith('https:') ? https : http;
    return new Promise<http.IncomingMessage>((resolve, reject) => {
      get(`${url}${address}`, options as https.RequestOptions, (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error(`${path} answered ${response.statusCode}`));
          return;
        }
        resolve(response);
      }).on('error', reject);
    });
  }
}
