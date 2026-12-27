import { get } from 'node:http';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Event } from '../src/events/event.js';
import { type DockerEvent, Lifecycle, type Memory } from './lifecycle.js';
import { limited } from './logs.js';
import type { Listed } from './routes.js';
import { nameOf } from './target.js';

export type State = Extract<Event, { kind: 'state' }>['data'];
export type Storage = Extract<Event, { kind: 'storage' }>['data'];

/** The fields used from one entry of GET /containers/json. It holds no variables. */
export interface Container {
  Id: string;
  Names: string[];
  Image: string;
  ImageID?: string;
  Created: number;
  Labels: Record<string, string> | null;
  State: string;
  Status: string;
  NetworkSettings?: {
    Networks: Record<string, { IPAddress?: string } | null> | null;
  };
}

export interface Snapshot {
  services: { service: string; state: State }[];
  /** Which service a host name or an address on a Docker network belongs to. */
  owners: Map<string, string>;
  /** The domains, when the platform itself knows them. */
  routes?: Listed[];
  exits: {
    service: string;
    workload: string;
    id: [container: string, nano: string];
    time: number;
    exitCode: number;
    planned: boolean | null;
    oom: boolean;
  }[];
  /** Where the logs of a service are, what is not ready first. */
  logs?: Map<string, string[]>;
  /** What is newly known about the backups, when the platform runs them. */
  backups?: {
    service: string;
    id: string[];
    data: Extract<Event, { kind: 'backup' }>['data'];
  }[];
}

const DEADLINE = 10_000;
/** Docker measures every volume to answer. */
const SLOW = 120_000;
/** Docker repeats its recent events at once. */
const REPLAY = 1000;
const HALF_HOUR = 1800;
const ACTIONS = [
  ...['start', 'health_status', 'kill', 'stop', 'oom', 'die', 'destroy'],
];

interface Identity {
  /** What names the service. Two different lists are two services. */
  parts: string[];
  /** One of its instances. A replacement container keeps it. */
  instance: string;
  swarm: boolean;
}

/** Null for a one-time `docker compose run`, which is no service. */
function identify(
  name: string,
  labels: Record<string, string>,
): Identity | null {
  const swarm = labels['com.docker.swarm.service.name'];
  if (swarm) {
    // "orders.1.<task>": every attempt to run instance 1 is a new container.
    const task = labels['com.docker.swarm.task.name'] ?? name;
    const instance = task.slice(0, task.lastIndexOf('.'));
    return { parts: [swarm], instance: instance || swarm, swarm: true };
  }
  const project = labels['com.docker.compose.project'];
  const service = labels['com.docker.compose.service'];
  // An image that Compose built hands its project and service to every container.
  // Only Compose itself says whether a container is a one-time run.
  const oneTime = labels['com.docker.compose.oneoff'];
  if (!project || !service || !oneTime) {
    return { parts: [name], instance: name, swarm: false };
  }
  if (oneTime === 'True') return null;
  return { parts: [project, service], instance: name, swarm: false };
}

const APPS: [RegExp, State['app']][] = [
  [/^(postgres|postgis|pgvector|timescaledb)/, 'postgres'],
  [/^(mysql|mariadb|percona)/, 'mysql'],
  [/^(redis|valkey|keydb)/, 'redis'],
  [/^mongo/, 'mongodb'],
  [/^(traefik|haproxy|caddy)/, 'proxy'],
];

export function appOf(image: string): State['app'] {
  const name = image.split('@')[0]?.split('/').at(-1) ?? '';
  return APPS.find(([pattern]) => pattern.test(name))?.[1] ?? 'other';
}

/** The version its owner wrote: "registry:5000/shop/web:1.4" gives "1.4". */
export const tagOf = (image: string) => {
  // What cannot be a tag is left out: such an image is never pulled.
  const tag = /:(\w[\w.-]{0,127})$/.exec(image.split('@')[0] ?? '')?.[1];
  // Without a name, Docker shows the hash of the image.
  return image.startsWith('sha256:') || !tag ? {} : { tag };
};

type Instance = Omit<State, 'app'>;

const UNKNOWN: Instance = {
  desired: null,
  running: 0,
  ready: 0,
  reason: 'unknown',
};
const OFF: Instance = { desired: 0, running: 0, ready: 0, reason: 'none' };
const DOWN: Instance = { desired: 1, running: 0, ready: 0, reason: 'none' };

/** Whether one container should run, and whether it does. */
function judge(
  { Id, State, Status }: Container,
  swarm: boolean,
  lifecycle: Lifecycle,
): Instance {
  if (State === 'running' || State === 'paused') {
    const unhealthy = Status.includes('(unhealthy)');
    const ready =
      State === 'running' && !unhealthy && !Status.includes('(health: ');
    return {
      desired: 1,
      running: 1,
      ready: ready ? 1 : 0,
      reason: unhealthy ? 'unhealthy' : 'none',
    };
  }
  if (State === 'restarting') return { ...DOWN, reason: 'crash_loop' };
  // Swarm creates a container only to start it.
  if (State === 'created' && swarm) return DOWN;
  const code = /^Exited \((\d+)\)/.exec(Status)?.[1];
  if (State !== 'exited' || code === undefined) return UNKNOWN;

  const end = lifecycle.endOf(Id);
  // Swarm also stops the old version when the new one cannot start.
  let off = swarm ? UNKNOWN : OFF;
  // It replaces what is unhealthy, and that may take a while. When nothing new comes
  // within two minutes, somebody may have scaled the service to zero.
  if (swarm && end?.unhealthy && /second|About a minute/.test(Status)) {
    off = { ...DOWN, reason: 'unhealthy' };
  }
  if (end?.exitCode !== Number(code)) return code === '0' ? OFF : UNKNOWN;
  if (end.planned) return off;
  if (code === '0') return OFF;
  return end.planned === null ? UNKNOWN : DOWN;
}

function combine(instances: Instance[], swarm: boolean): Instance {
  const known = instances.filter(({ desired }) => desired !== null);
  // An instance that Swarm removed stays listed for a while.
  if (!known.length || (known.length < instances.length && !swarm)) {
    return {
      ...UNKNOWN,
      running: sum(instances, 'running'),
      ready: sum(instances, 'ready'),
    };
  }
  const reasons = known.map(({ reason }) => reason);
  return {
    desired: known.reduce((total, { desired }) => total + (desired ?? 0), 0),
    running: sum(known, 'running'),
    ready: sum(known, 'ready'),
    reason:
      (['crash_loop', 'unhealthy'] as const).find((it) =>
        reasons.includes(it),
      ) ?? 'none',
  };
}

const sum = (instances: Instance[], field: 'running' | 'ready') =>
  instances.reduce((total, instance) => total + instance[field], 0);

/** Everything Docker shows now. Throws when an entry is not understood. */
export function summarize(
  containers: Container[],
  lifecycle: Lifecycle,
): Snapshot {
  interface Listing {
    parts: string[];
    swarm: boolean;
    all: { container: Container; ready: number }[];
    current: Map<string, { container: Container; state: Instance }>;
  }
  const services = new Map<string, Listing>();
  const claims: [address: string, parts: string[]][] = [];
  for (const container of containers) {
    const { Id, Names, Image, Created, Labels, State, Status } = container;
    // Docker may show these without a name while it removes them.
    if (State === 'dead' || State === 'removing') continue;
    const name = Names?.find((it) => it.lastIndexOf('/') === 0)?.slice(1);
    if (!name || !Created || ![Id, Image, State, Status].every(isText)) {
      throw new Error('Docker returned an unexpected container list');
    }
    const identity = identify(name, Labels ?? {});
    if (!identity) continue;
    const { parts, instance, swarm } = identity;
    const key = JSON.stringify(parts);
    const service =
      services.get(key) ??
      ({
        ...{ parts, swarm },
        ...{ all: [], current: new Map() },
      } as Listing);
    services.set(key, service);
    // On its networks a container answers to these. Compose uses the last part.
    const { Networks } = container.NetworkSettings ?? {};
    const addresses = Object.values(Networks ?? {}).map((it) => it?.IPAddress);
    for (const address of [name, parts.at(-1), ...addresses]) {
      if (address) claims.push([address, parts]);
    }
    const state = judge(container, swarm, lifecycle);
    service.all.push({ container, ready: state.ready });
    const mine = { container, state };
    const other = service.current.get(instance) ?? mine;
    const [old, latest] =
      Created >= other.container.Created ? [other, mine] : [mine, other];
    // An update may start the new container while the old one still serves. And one
    // that waits for its start does not hide that the last one was unhealthy.
    const oldCounts =
      old.state.ready > latest.state.ready ||
      (latest.container.State === 'created' &&
        old.state.reason === 'unhealthy');
    service.current.set(instance, oldCounts ? old : latest);
  }

  const plain = Map.groupBy(services.values(), ({ parts }) => parts.join('-'));
  const serviceName = (parts: string[]) =>
    nameOf(parts, (plain.get(parts.join('-'))?.length ?? 0) > 1);
  const owners = new Map<string, string>();
  for (const [address, claimed] of Map.groupBy(claims, ([it]) => it)) {
    const names = new Set(claimed.map(([, parts]) => serviceName(parts)));
    const [only] = names;
    // Two services with one name: a guess could blame the wrong one.
    if (only && names.size === 1) owners.set(address, only);
  }
  const byAge = [...services.values()].map(({ parts, all }) => ({
    service: serviceName(parts),
    all: all.sort((a, b) => b.container.Created - a.container.Created),
  }));
  return {
    owners,
    logs: new Map(
      byAge.map(({ service, all }) => [
        service,
        all
          .toSorted((a, b) => a.ready - b.ready)
          .map(({ container }) => `/containers/${container.Id}/logs`),
      ]),
    ),
    services: [...services.values()].map(({ parts, swarm, current, all }) => {
      const [first] = current.values();
      const instances = [...current.values()].map(({ state }) => state);
      const app = appOf(first?.container.Image ?? '');
      return {
        service: serviceName(parts),
        state: { ...combine(instances, swarm), app, ...versionOf(all) },
      };
    }),
    exits: lifecycle.takeExits().flatMap((exit) => {
      const identity = identify(exit.name, exit.labels);
      if (!identity) return [];
      const { container, nano, time, exitCode, planned, oom } = exit;
      return {
        service: serviceName(identity.parts),
        workload: nameOf([identity.instance]),
        id: [container, String(nano)],
        time,
        exitCode,
        planned,
        oom,
      };
    }),
  };
}

/** What was started last, also when it does not run: an update may have failed. */
function versionOf(all: { container: Container }[]) {
  const { Image = '', ImageID } = all[0]?.container ?? {};
  const [, image] = /^sha256:([0-9a-f]{12})/.exec(ImageID ?? '') ?? [];
  return image ? { image, ...tagOf(Image) } : {};
}

const isText = (value: unknown) => typeof value === 'string' && value !== '';

type Usage = { TotalSize?: number };
interface DiskUsage {
  ImageUsage?: Usage;
  ContainerUsage?: Usage;
  VolumeUsage?: Usage;
  BuildCacheUsage?: Usage;
  /** Older versions leave the sums to their client. */
  LayersSize?: number;
  Containers?: { SizeRw?: number }[] | null;
  Volumes?: { UsageData?: { Size: number } | null }[] | null;
  BuildCache?: { Size: number; Shared?: boolean }[] | null;
}

export function storageOf(usage: DiskUsage): Storage {
  const { ImageUsage, ContainerUsage, VolumeUsage, BuildCacheUsage } = usage;
  const { LayersSize, Containers, Volumes, BuildCache } = usage;
  if (ImageUsage === undefined && LayersSize === undefined) {
    throw new Error('Docker returned an unexpected disk usage');
  }
  // It leaves out a total of zero, and -1 stands for "not measured".
  const sum = (sizes: (number | undefined)[]) =>
    sizes.reduce<number>((all, size) => all + Math.max(0, size ?? 0), 0);
  if (ImageUsage) {
    const [images, containers, volumes, buildCache] = [
      ...[ImageUsage, ContainerUsage, VolumeUsage, BuildCacheUsage],
    ].map((it) => sum([it?.TotalSize])) as [number, number, number, number];
    return { images, containers, volumes, buildCache };
  }
  return {
    images: sum([LayersSize]),
    containers: sum((Containers ?? []).map(({ SizeRw }) => SizeRw)),
    volumes: sum((Volumes ?? []).map(({ UsageData }) => UsageData?.Size)),
    buildCache: sum(
      (BuildCache ?? []).map(({ Size, Shared }) => (Shared ? 0 : Size)),
    ),
  };
}

/** Reads one Docker host through the gate. */
export class Docker {
  private readonly lifecycle: Lifecycle;
  private readonly stopping = new AbortController();
  private following = false;

  constructor(
    private readonly url: string,
    memory: Memory,
    /** Told once when the event stream breaks, and once when it is back. */
    private readonly report: (problem: string) => void,
    private readonly clock: () => number = Date.now,
  ) {
    this.lifecycle = new Lifecycle(memory);
    this.lifecycle.disconnected();
  }

  async read(): Promise<Snapshot> {
    // A connection being made decides whether the ends below are certain.
    for (
      let waited = 0;
      !this.following && waited < 3 * REPLAY;
      waited += 100
    ) {
      await sleep(100);
    }
    const containers = await this.list();
    const ids = (state?: string) =>
      containers
        .filter(({ State }) => !state || State === state)
        .map(({ Id }) => Id);
    // Without the stream, a stop that someone asks for now would look like a crash.
    if (this.following) this.lifecycle.running(ids('running'));
    this.lifecycle.keep(ids(), this.clock());
    return summarize(containers, this.lifecycle);
  }

  /** Follows the events until `stop`, and connects again after a break. */
  async follow(): Promise<void> {
    while (!this.stopping.signal.aborted) {
      try {
        await this.stream();
        this.report('ended');
      } catch (error) {
        this.report(String(Object(error).code ?? 'unreadable'));
      }
      this.following = false;
      this.lifecycle.disconnected();
      await sleep(1000, undefined, { signal: this.stopping.signal }).catch(
        () => {},
      );
    }
  }

  stop() {
    this.stopping.abort();
  }

  /** What `docker system df` counts. The names in the answer are not kept. */
  async storage(): Promise<Storage> {
    return storageOf(await this.json('/system/df', SLOW));
  }

  /** The last lines of one log, from `from` until `to`, each with its time. */
  async log(path: string, from: number, to: number): Promise<string> {
    const query = `stdout=1&stderr=1&timestamps=1&tail=500&since=${from / 1000}&until=${to / 1000}`;
    return limited(await this.open(`${path}?${query}`, this.within(DEADLINE)));
  }

  private within = (time: number) =>
    AbortSignal.any([this.stopping.signal, AbortSignal.timeout(time)]);

  private async json(path: string, time: number) {
    const response = await this.open(path, this.within(time));
    let text = '';
    for await (const part of response.setEncoding('utf8')) text += part;
    try {
      return JSON.parse(text);
    } catch {
      // The error itself would quote what was read.
      throw new Error('Docker returned an unreadable answer');
    }
  }

  private async list(): Promise<Container[]> {
    const list = await this.json('/containers/json?all=1', DEADLINE);
    if (!Array.isArray(list)) throw new Error('Docker returned no list');
    return list;
  }

  private async stream() {
    const { last } = this.lifecycle.memory;
    const since = last?.time ?? Math.floor(this.clock() / 1000) - HALF_HOUR;
    const filters = JSON.stringify({ type: ['container'], event: ACTIONS });
    // Not fetch: it gives up on a response that is quiet for five minutes.
    const response = await this.open(
      `/events?since=${since}&filters=${encodeURIComponent(filters)}`,
      this.stopping.signal,
    );
    // A connection that died without a word would look like a quiet host.
    response.socket.setKeepAlive(true, 60_000);
    this.report('');
    const settled = setTimeout(() => {
      this.lifecycle.settle();
      this.following = true;
    }, REPLAY);
    try {
      for await (const line of createInterface({ input: response })) {
        if (line) this.lifecycle.add(JSON.parse(line) as DockerEvent);
      }
    } finally {
      clearTimeout(settled);
    }
  }

  private open(path: string, signal: AbortSignal) {
    return new Promise<import('node:http').IncomingMessage>(
      (resolve, reject) => {
        get(`${this.url}${path}`, { signal, agent: false }, (response) => {
          if (response.statusCode === 200) return resolve(response);
          response.resume();
          reject({ code: `answered ${response.statusCode}` });
        }).on('error', reject);
      },
    );
  }
}
