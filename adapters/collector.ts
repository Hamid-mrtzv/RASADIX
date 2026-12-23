import { readdirSync, readFileSync, statfsSync } from 'node:fs';
import { type Event, isEvent } from '../src/events/event.js';
import { MAX_SERVICES } from '../src/sources/sources.js';
import type { Snapshot } from './docker.js';
import type { Memory } from './lifecycle.js';
import type { Sender } from './sender.js';
import { nameOf, stableId } from './target.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const RETRY = 15 * SECOND;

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
}

export function remembered(sender: Sender): Remembered {
  sender.state.memory ??= { minute: 0, docker: { runs: {}, exits: [] } };
  return sender.state.memory as Remembered;
}

/** Samples a platform once a minute and hands the events to the sender. */
export class Collector {
  private nextTry = 0;

  constructor(
    private readonly settings: Settings,
    private readonly platform: { read(): Promise<Snapshot> },
    private readonly sender: Sender,
    private readonly clock: () => number = Date.now,
  ) {}

  /** One round: sample when a new minute began, then send what waits. */
  async run(): Promise<void> {
    const memory = remembered(this.sender);
    const minute = Math.floor(this.clock() / MINUTE) * MINUTE;
    // A second sample of a minute would contradict the first after a restart.
    if (memory.minute !== minute && this.clock() >= this.nextTry) {
      try {
        const snapshot = await this.platform.read();
        this.sender.push(this.events(snapshot, minute));
        memory.minute = minute;
        this.sender.report('platform', '');
      } catch (error) {
        // Nothing is sent for this minute, so nothing looks healthy or gone.
        this.nextTry = this.clock() + RETRY;
        const { code, message } = Object(error);
        this.sender.report('platform', String(code ?? message));
      }
    }
    await this.sender.run();
  }

  private events({ services, exits }: Snapshot, minute: number): Event[] {
    const { env } = this.settings;
    const at = iso(minute);
    const all = [...services, ...exits].map(({ service }) => service);
    const names = [...new Set(all)].sort();
    const allowed = new Set(names.slice(0, MAX_SERVICES - 1));
    this.sender.report(
      'services',
      names.length > allowed.size
        ? `only the first ${allowed.size} of ${names.length} are sent`
        : '',
    );
    const events = [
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
      ...this.disks(at),
    ] as Event[];
    const valid = events.filter((event) => isEvent(event));
    const left = events.length - valid.length;
    this.sender.report(
      'events left out',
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
