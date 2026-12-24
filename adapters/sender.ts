import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Event } from '../src/events/event.js';
import { Outgoing } from '../src/jobs/outgoing.js';
import type { BackupTarget } from './dokploy.js';
import { type Input, type Position, readInput } from './files.js';
import { stableId } from './target.js';

const SECOND = 1000;
const DEADLINE = 10 * SECOND;
/** Older events are refused by the server anyway. */
const MAX_AGE = 30 * 60 * SECOND;
const MAX_BYTES = 20 * 1024 * 1024;
const LONGEST_WAIT = 60 * SECOND;
/** The server takes 10 a second from one source. */
const PER_RUN = 8;
/** The event itself is wrong. Sending it again cannot help. */
const REFUSED = [400, 403, 409, 413, 422];

export interface Settings {
  /** The full address of /v1/events. */
  url: string;
  /** Keeps what is not sent yet and how far each file was read. */
  state: string;
  inputs: Input[];
}

interface State {
  positions: Record<string, Position>;
  queue: Event[];
  /** Events given up since the state file was created. */
  dropped: number;
  refused: number;
  /** What a collector must remember across a restart. */
  memory?: unknown;
}

/**
 * Reads the listed files, and sends each event until the server has it. The
 * state file is written before the first attempt, so a restart loses nothing
 * unless that file cannot be written.
 */
export class Sender {
  readonly state: State;
  private readonly outgoing = new Outgoing(DEADLINE);
  private readonly known = new Map<string, string>();
  private failures = 0;
  private nextTry = 0;
  private saved = '';

  constructor(
    private readonly settings: Settings,
    private readonly token: string,
    private readonly log: (message: string) => void = console.error,
    private readonly clock: () => number = Date.now,
    private readonly send: typeof fetch = fetch,
    private readonly maxBytes = MAX_BYTES,
  ) {
    this.state = load(settings.state);
  }

  /** One round: read, save, send a few, save. */
  async run(): Promise<void> {
    this.collect();
    this.save();
    if (this.clock() < this.nextTry) return;
    for (let sent = 0; sent < PER_RUN && !this.outgoing.stopped; sent++) {
      const [event] = this.state.queue;
      if (!event || !(await this.deliver(event))) break;
      this.state.queue.shift();
    }
    this.save();
  }

  stop() {
    this.outgoing.stop();
  }

  /** Adds events that come from no file. */
  push(events: Event[]) {
    for (const event of events) this.state.queue.push(event);
  }

  private collect() {
    const { positions, queue } = this.state;
    for (const input of this.settings.inputs) {
      const name = `${input.type} ${input.file}`;
      try {
        const read = readInput(input, positions[name], this.clock());
        for (const event of read.events) queue.push(event);
        positions[name] = read.position;
        for (const problem of read.problems) this.log(`${name}: ${problem}`);
        this.report(name, '');
      } catch (error) {
        // Missing input stays missing: nothing is sent in its place.
        this.report(name, String(Object(error).code ?? 'unreadable'));
      }
    }
    this.trim();
  }

  /** Keeps 30 minutes and 20 MB at most. The oldest go first. */
  private trim() {
    const oldest = this.clock() - MAX_AGE;
    const queue = this.state.queue.map((event) =>
      Date.parse(event.at) < oldest ? this.renewed(event) : event,
    );
    this.state.queue = queue;
    const kept = queue.filter(({ at }) => Date.parse(at) >= oldest);
    let bytes = kept.reduce((sum, event) => sum + sizeOf(event), 0);
    let first = 0;
    for (; bytes > this.maxBytes; first++) {
      bytes -= sizeOf(kept[first] as Event);
    }
    const dropped = queue.length - kept.length + first;
    if (dropped === 0) return;
    this.state.queue = kept.slice(first);
    this.state.dropped += dropped;
    this.log(`Dropped ${dropped} old events, ${this.state.dropped} in total`);
  }

  /**
   * News about a backup is told only once and is worth as much hours later. So it is
   * told again as of now, with the time at which the run really ended.
   */
  private renewed(event: Event): Event {
    if (event.kind !== 'backup') return event;
    const at = `${new Date(this.clock()).toISOString().slice(0, 19)}Z`;
    const { id, data } = event;
    return {
      ...{ ...event, at, id: stableId('bk', id, at) },
      data: { ...data, endedAt: data.endedAt ?? event.at },
    };
  }

  /** True when the event is done with: stored, or refused for good. */
  private async deliver(event: Event): Promise<boolean> {
    let status = 0;
    try {
      status = await this.outgoing.run(async (signal) => {
        const response = await this.send(this.settings.url, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${this.token}`,
            'content-type': 'application/json',
          },
          body: JSON.stringify(event),
          redirect: 'manual',
          signal,
        });
        await response.body?.cancel();
        return response.status;
      });
    } catch {
      // No answer: the event may be stored already, and its ID stays the same.
    }
    if (status === 200 || status === 202 || REFUSED.includes(status)) {
      if (status >= 400) {
        this.state.refused += 1;
        this.log(`The server refused ${event.kind} ${event.id}: ${status}`);
      }
      this.failures = 0;
      this.report('server', '');
      return true;
    }
    const wait = Math.min(LONGEST_WAIT, SECOND * 2 ** this.failures);
    this.failures += 1;
    // Between half and all of it, so senders do not return at the same moment.
    this.nextTry = this.clock() + wait * (0.5 + Math.random() / 2);
    this.report('server', status ? `answered ${status}` : 'did not answer');
    return false;
  }

  /** Logs a state once, when it changes. */
  report(name: string, problem: string) {
    const before = this.known.get(name) ?? '';
    if (before === problem) return;
    this.known.set(name, problem);
    this.log(`${name}: ${problem || 'works again'}`);
  }

  private save() {
    const text = JSON.stringify(this.state);
    if (text === this.saved) return;
    const { state } = this.settings;
    try {
      writeFileSync(`${state}.new`, text, { mode: 0o600, flush: true });
      renameSync(`${state}.new`, state);
      this.saved = text;
      this.report('state', '');
    } catch (error) {
      // A full disk is what the next event may be about, so sending goes on.
      this.report('state', String(Object(error).code));
    }
  }
}

const sizeOf = (event: Event) => Buffer.byteLength(JSON.stringify(event));

function load(path: string): State {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (Object(error).code !== 'ENOENT') throw error;
    return { positions: {}, queue: [], dropped: 0, refused: 0 };
  }
}

/** Fails at startup, not in the middle of an incident. */
export function readSettings(text: string): Settings {
  const settings = JSON.parse(text);
  const url = URL.parse(settings.url ?? '');
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    throw new Error('url must be the http or https address of /v1/events');
  }
  if (typeof settings.state !== 'string') throw new Error('state is missing');
  if (!Array.isArray(settings.inputs) || !settings.inputs.length) {
    throw new Error('inputs must list at least one file');
  }
  const files = new Set<string>();
  for (const input of settings.inputs) {
    const { type, file, routers, apps, backups, service, env } = input;
    if (typeof file !== 'string') throw new Error('an input has no file');
    const targets =
      type === 'traefik'
        ? Object.values(routers ?? {})
        : type === 'dokploy'
          ? [...Object.values(apps ?? {}), ...Object.values(backups ?? {})]
          : ['db', 'disk', 'exit'].includes(type)
            ? [{ service, env }]
            : [];
    const valid = (targets as Record<string, unknown>[]).every(
      (target) =>
        typeof target?.service === 'string' && typeof target.env === 'string',
    );
    if (!targets.length || !valid) {
      throw new Error(`${file}: unknown type, or no service and env`);
    }
    for (const { dueHours } of Object.values<BackupTarget>(backups ?? {})) {
      if (!Number.isInteger(dueHours) || dueHours < 1 || dueHours > 840) {
        throw new Error(`${file}: dueHours must be from 1 to 840`);
      }
    }
    if (files.has(`${type} ${file}`))
      throw new Error(`${file} is listed twice`);
    files.add(`${type} ${file}`);
  }
  return settings;
}
