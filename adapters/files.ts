import { createHash } from 'node:crypto';
import { closeSync, fstatSync, openSync, readSync } from 'node:fs';
import type { Event, Kind } from '../src/events/event.js';
import { isEvent } from '../src/events/event.js';
import { mapDokployBuild } from './dokploy.js';
import { stableId, type Target } from './target.js';
import { summarizeTraefik } from './traefik.js';

const MINUTE = 60_000;
/** Slow requests are logged when they end, so a minute is read a little later. */
const TRAEFIK_GRACE = 15_000;
/** Only this much of the end of a file is read at once. */
const CHUNK = 64 * 1024 * 1024;
const HEAD = 1024;

/** One file the sender may read, and what it means. Nothing else is opened. */
export type Input =
  | { type: 'traefik'; file: string; routers: Record<string, Target> }
  | { type: 'dokploy'; file: string; apps: Record<string, Target> }
  | ({ type: 'db' | 'disk' | 'exit'; file: string } & Target);

/** How far a file was read. The hash of its start tells a rotated file apart. */
export interface Position {
  size: number;
  headSize: number;
  head: string;
  /** Traefik only: the last minute that is done with. */
  minute?: number;
}

export interface Read {
  position: Position;
  events: Event[];
  /** Why something was left out. Never quotes the file. */
  problems: string[];
}

export function readInput(
  input: Input,
  last: Position | undefined,
  now: number,
): Read {
  const file = openSync(input.file, 'r');
  try {
    const { size } = fstatSync(file);
    const text = (from: number, to: number) => {
      const buffer = Buffer.alloc(Math.max(0, to - from));
      return buffer.subarray(0, readSync(file, buffer, 0, buffer.length, from));
    };
    const headSize = Math.min(size, HEAD);
    const hash = (length: number) =>
      createHash('sha256').update(text(0, length)).digest('hex');
    const position = { size, headSize, head: hash(headSize) };
    const same =
      last !== undefined &&
      size >= last.size &&
      hash(last.headSize) === last.head;
    return input.type === 'traefik'
      ? readTraefik(input, same ? last : undefined, position, text, now)
      : readLines(input, same ? last.size : 0, position, text);
  } finally {
    closeSync(file);
  }
}

type Text = (from: number, to: number) => Buffer;

/** One summary for each minute that ended while this very file was in use. */
function readTraefik(
  { routers }: Input & { type: 'traefik' },
  last: Position | undefined,
  position: Position,
  text: Text,
  now: number,
): Read {
  const events: Event[] = [];
  const problems: string[] = [];
  // Part of the current minute may be in another file, so it is left out.
  if (last?.minute === undefined) {
    const minute = Math.floor(now / MINUTE) * MINUTE;
    return { position: { ...position, minute }, events, problems };
  }
  const ready = Math.floor((now - TRAEFIK_GRACE) / MINUTE) * MINUTE - MINUTE;
  let { minute } = last;
  if (minute >= ready) {
    return { position: { ...position, minute }, events, problems };
  }
  minute = Math.max(minute, ready - 29 * MINUTE);

  const from = Math.max(0, position.size - CHUNK);
  const buffer = text(from, position.size);
  // The first line may be cut off, and the last one may still be written.
  const start = from === 0 ? 0 : buffer.indexOf('\n') + 1;
  const log = buffer.toString('utf8', start, buffer.lastIndexOf('\n') + 1);
  while (minute < ready) {
    minute += MINUTE;
    const at = `${new Date(minute).toISOString().slice(0, 19)}Z`;
    try {
      if (from > 0 && !(startOf(log) < at)) {
        throw new Error('The log grows too fast to read the whole minute');
      }
      events.push(...summarizeTraefik(log, at, routers));
    } catch (error) {
      problems.push((error as Error).message);
    }
  }
  return { position: { ...position, minute }, events, problems };
}

const startOf = (log: string) =>
  String(/"StartUTC":\s*"([^"]+)"/.exec(log)?.[1] ?? '~');

/** One event for each complete new line. */
function readLines(
  input: Exclude<Input, { type: 'traefik' }>,
  from: number,
  position: Position,
  text: Text,
): Read {
  const to = Math.min(position.size, from + CHUNK);
  const buffer = text(from, to);
  const end = buffer.lastIndexOf('\n') + 1;
  const events: Event[] = [];
  const problems: string[] = [];
  let offset = from;
  for (const line of buffer.toString('utf8', 0, end).split('\n')) {
    const at = offset;
    offset += Buffer.byteLength(line) + 1;
    if (!line.trim()) continue;
    try {
      const event = toEvent(input, JSON.parse(line), `${at}`);
      if (event && !isEvent(event)) throw new Error();
      if (event) events.push(event);
    } catch {
      problems.push(`The line at byte ${at} is not a valid ${input.type} line`);
    }
  }
  return { position: { ...position, size: from + end }, events, problems };
}

function toEvent(
  input: Exclude<Input, { type: 'traefik' }>,
  // biome-ignore lint/suspicious/noExplicitAny: isEvent checks the result.
  line: any,
  offset: string,
): Event | null {
  if (input.type === 'dokploy') return mapDokployBuild(line, input.apps);
  const { service, env } = input;
  const { at } = line;
  const event = (id: string, kind: Kind, data: object) =>
    ({ v: 1, id, kind, service, env, at, data }) as Event;
  // Fields are picked by name, so nothing else in the line is sent.
  switch (input.type) {
    case 'db': {
      const { used, capacity, rejected } = line;
      const id = stableId('db', env, service, String(at));
      return event(id, 'db', { used, capacity, rejected });
    }
    case 'disk': {
      const { mount, freePct } = line;
      const id = stableId('dk', env, service, String(mount), String(at));
      return event(id, 'disk', { mount, freePct });
    }
    case 'exit': {
      const { workload, exitCode, planned } = line;
      // Two exits can look the same, so their place in the file counts too.
      const id = stableId('ex', env, service, offset, JSON.stringify(line));
      return event(id, 'exit', { workload, exitCode, planned });
    }
  }
}
