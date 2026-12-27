import { readdirSync, readFileSync, statfsSync } from 'node:fs';
import { fails } from '../src/detection/rules.js';
import { type Event, isEvent, type LogCode } from '../src/events/event.js';
import { MAX_SERVICES } from '../src/sources/sources.js';
import type { Snapshot, Storage } from './docker.js';
import type { Memory as Cluster } from './kubernetes.js';
import type { Memory } from './lifecycle.js';
import { codesIn } from './logs.js';
import type { Domains, Remembered as Routes } from './routes.js';
import type { Sender } from './sender.js';
import { nameOf, stableId } from './target.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const RETRY = 15 * SECOND;
/**
 * A sample is not taken later than this in its minute. Taken at its end, it would stand
 * a moment before the next one, and three in a row could cover little more than a minute.
 */
const LATEST = 30 * SECOND;
/** Docker has to measure every volume for it, so it is not asked every minute. */
const STORAGE_EVERY = 60 * MINUTE;
const STORAGE_RETRY = 10 * MINUTE;
/** When everything is broken at once, the logs of a few are enough. */
const LOG_SERVICES = 10;
const LOGS_EACH = 3;

export interface Platform {
  read(): Promise<Snapshot>;
  /** Absent where nothing measures it. */
  storage?(): Promise<Storage>;
  /** Absent unless reading logs was switched on. */
  log?(path: string, from: number, to: number): Promise<string>;
  /** The services whose database is asked for its connections. */
  databases?: string[];
  database?(service: string): Promise<Extract<Event, { kind: 'db' }>['data']>;
}

export interface Settings {
  env: string;
  /** The service that disk samples belong to. */
  host: string;
  /** One folder for each partition to watch, by name. Their content is not read. */
  disks: Record<string, string>;
}

/** What the collector keeps in the state file of its sender. */
export interface Remembered {
  /** The last minute that was sampled. */
  minute: number;
  docker: Memory;
  routes: Routes;
  cluster: Cluster;
  /** How many connections each database takes. */
  databases?: Record<string, number>;
  /** When to ask next what fills the disk. */
  storage?: number;
}

export function remembered(sender: Sender): Remembered {
  sender.state.memory ??= { minute: 0, docker: { runs: {}, exits: [] } };
  const memory = sender.state.memory as Remembered;
  // Absent in the file of an older version.
  memory.routes ??= {};
  memory.cluster ??= { ends: [] };
  return memory;
}

/** Samples a platform once a minute and hands the events to the sender. */
export class Collector {
  private nextTry = 0;
  /** What is still running since an earlier minute. */
  private readonly busy = new Set<string>();
  /** Services with a domain that did not answer in the last check. */
  private failing = new Set<string>();

  constructor(
    private readonly settings: Settings,
    private readonly platform: Platform,
    private readonly sender: Sender,
    private readonly clock: () => number = Date.now,
    private readonly domains?: Pick<Domains, 'samples'>,
  ) {}

  /** One round: sample when a new minute began, then send what waits. */
  async run(): Promise<void> {
    const memory = remembered(this.sender);
    const minute = Math.floor(this.clock() / MINUTE) * MINUTE;
    // A second sample of a minute would contradict the first after a restart.
    if (
      memory.minute !== minute &&
      this.clock() - minute <= LATEST &&
      this.clock() >= this.nextTry
    ) {
      try {
        const snapshot = await this.platform.read();
        this.sender.push(this.events(snapshot, minute));
        memory.minute = minute;
        this.sender.report('platform', '');
        // Each may take many seconds, and nothing else should wait for it.
        void this.alone('domain checks', () => this.check(snapshot, minute));
        void this.alone('disk usage', () => this.measure(minute));
        for (const service of this.platform.databases ?? []) {
          void this.alone(`database ${service}`, () =>
            this.count(service, minute),
          );
        }
        void this.alone('logs', () => this.readLogs(snapshot, minute));
      } catch (error) {
        // Nothing is sent for this minute, so nothing looks healthy or gone.
        this.nextTry = this.clock() + RETRY;
        const { code, message } = Object(error);
        this.sender.report('platform', String(code ?? message));
      }
    }
    await this.sender.run();
  }

  /** Slower than a minute: the next one stays without a sample. */
  private async alone(name: string, work: () => Promise<void>) {
    if (this.busy.has(name)) return;
    this.busy.add(name);
    try {
      await work();
      this.sender.report(name, '');
    } catch (error) {
      const { code, message } = Object(error);
      this.sender.report(name, String(code ?? message));
    } finally {
      this.busy.delete(name);
    }
  }

  private async check(snapshot: Snapshot, minute: number) {
    if (!this.domains) return;
    const { env } = this.settings;
    const at = iso(minute);
    const samples = await this.domains.samples(snapshot);
    this.failing = new Set(samples.filter(fails).map(({ service }) => service));
    const allowed = this.allowed(snapshot);
    const lost = samples.filter(({ service }) => !allowed.has(service));
    this.sender.report(
      'domain services',
      lost.length
        ? `${lost.length} domains name a service that is not here`
        : '',
    );
    this.sender.push(
      this.valid(
        'domains left out',
        samples
          .filter(({ service }) => allowed.has(service))
          .map(({ service, data }) => ({
            ...{ v: 1, kind: 'route', service, env, at },
            id: stableId('rt', env, service, data.route, at),
            data,
          })),
      ),
    );
  }

  private async measure(minute: number) {
    const memory = remembered(this.sender);
    if (!this.platform.storage || minute < (memory.storage ?? 0)) return;
    memory.storage = minute + STORAGE_RETRY;
    const { env, host: service } = this.settings;
    const at = iso(minute);
    const data = await this.platform.storage();
    this.sender.push(
      this.valid('disk usage left out', [
        {
          ...{ v: 1, kind: 'storage', service, env, at, data },
          id: stableId('du', env, service, at),
        },
      ]),
    );
    memory.storage = minute + STORAGE_EVERY;
  }

  private async count(service: string, minute: number) {
    const { env } = this.settings;
    const at = iso(minute);
    const data = await this.platform.database?.(service);
    this.sender.push(
      this.valid(`database ${service} left out`, [
        {
          ...{ v: 1, kind: 'db', service, env, at, data },
          id: stableId('db', env, service, at),
        },
      ]),
    );
  }

  /** The minute that just ended, and only of services that have a problem. */
  private async readLogs(snapshot: Snapshot, minute: number) {
    const { platform, failing } = this;
    if (!platform.log) return;
    const { env } = this.settings;
    const from = minute - MINUTE;
    const troubled = new Set([
      ...snapshot.exits
        .filter(({ planned }) => planned !== true)
        .map(({ service }) => service),
      ...snapshot.services
        .filter(({ state }) => state.ready < (state.desired ?? 0))
        .map(({ service }) => service),
      ...failing,
    ]);
    const allowed = this.allowed(snapshot);
    const problems: unknown[] = [];
    const found = await Promise.all(
      [...troubled]
        .filter((service) => allowed.has(service))
        .slice(0, LOG_SERVICES)
        .map(async (service) => {
          const counts: Partial<Record<LogCode, number>> = {};
          const paths = snapshot.logs?.get(service) ?? [];
          for (const path of paths.slice(0, LOGS_EACH)) {
            try {
              const text = await platform.log?.(path, from, minute);
              const codes = codesIn(text ?? '', from, minute);
              for (const [code, count] of Object.entries(codes)) {
                counts[code as LogCode] =
                  (counts[code as LogCode] ?? 0) + count;
              }
            } catch (error) {
              problems.push(error);
            }
          }
          const at = iso(from);
          return Object.entries(counts).map(([code, count]) => ({
            ...{ v: 1, kind: 'log', service, env, at },
            id: stableId('lg', env, service, code, at),
            data: { code, count },
          }));
        }),
    );
    this.sender.push(this.valid('log codes left out', found.flat()));
    if (problems.length) throw problems[0];
  }

  /**
   * The server takes a limited number of services. One place is for the host, and one
   * for each database, which may be a service of somewhere else.
   */
  private allowed({ services, exits, backups = [] }: Snapshot) {
    const all = [...services, ...exits, ...backups].map((it) => it.service);
    const kept = [this.settings.host, ...(this.platform.databases ?? [])];
    const names = [...new Set(all)].filter((it) => !kept.includes(it)).sort();
    const room = MAX_SERVICES - kept.length;
    this.sender.report(
      'services',
      names.length > room
        ? `only the first ${room} of ${names.length} are sent`
        : '',
    );
    return new Set([...kept, ...names.slice(0, room)]);
  }

  private events(snapshot: Snapshot, minute: number): Event[] {
    const { services, exits, backups = [] } = snapshot;
    const { env } = this.settings;
    const at = iso(minute);
    const now = iso(this.clock());
    const allowed = this.allowed(snapshot);
    return this.valid('events left out', [
      ...services
        .filter(({ service }) => allowed.has(service))
        .map(({ service, state }) => ({
          ...{ v: 1, kind: 'state', service, env, at },
          id: stableId('st', env, service, at),
          data: state,
        })),
      ...exits
        .filter(({ service }) => allowed.has(service))
        .map(({ service, id, time, ...data }) => ({
          ...{ v: 1, kind: 'exit', service, env },
          at: iso(time * SECOND),
          id: stableId('ex', ...id),
          data,
        })),
      ...backups
        .filter(({ service }) => allowed.has(service))
        .map(({ service, id, data }) => ({
          ...{ v: 1, kind: 'backup', service, env, at: now },
          id: stableId('bk', env, service, ...id, now),
          data,
        })),
      ...this.disks(at),
    ]);
  }

  private valid(name: string, events: object[]): Event[] {
    const valid = events.filter((event) => isEvent(event));
    const left = events.length - valid.length;
    this.sender.report(
      name,
      left ? `${left} had a value outside the contract` : '',
    );
    return valid;
  }

  private disks(at: string) {
    const { env, host, disks } = this.settings;
    return Object.entries(disks).flatMap(([mount, folder]) => {
      try {
        const freePct = freeSpace(folder);
        this.sender.report(`disk ${mount}`, '');
        return {
          ...{ v: 1, kind: 'disk', service: host, env, at },
          id: stableId('dk', env, host, mount, at),
          data: { mount, freePct },
        };
      } catch (error) {
        const { code, message } = Object(error);
        this.sender.report(`disk ${mount}`, String(code ?? message));
        return [];
      }
    });
  }
}

const iso = (time: number) => `${new Date(time).toISOString().slice(0, 19)}Z`;

/** The share an ordinary user can still fill, as `df` counts it. */
export function freeSpace(folder: string): number {
  const { blocks, bfree, bavail } = statfsSync(folder);
  const usable = blocks - bfree + bavail;
  if (!usable) throw new Error('has no size');
  return Math.round((bavail / usable) * 10_000) / 100;
}

/** `state` lies on the partition of Docker. Each folder in `extra` adds one more. */
export function findDisks(
  state: string,
  extra: string,
): Record<string, string> {
  let names: string[] = [];
  try {
    names = readdirSync(extra);
  } catch {
    // No other partition was mounted.
  }
  return Object.fromEntries([
    ['docker', state],
    ...names.map((name) => [nameOf([name]), `${extra}/${name}`]),
  ]);
}

export function readToken(path: string): string {
  const token = readFileSync(path, 'utf8').trim();
  if (!token) throw new Error(`${path} is empty`);
  return token;
}
