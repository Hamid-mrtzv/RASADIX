import { timeToFull } from '../detection/disk.js';
import type { Event } from '../events/event.js';
import type { PrismaClient } from '../generated/prisma/client.js';

const HOUR = 3_600_000;
/** Twice what an estimate needs. */
const TREND = 12 * HOUR;
/** It is measured once an hour, and that may fail a few times. */
const FRESH = 3 * HOUR;

export type Storage = Extract<Event, { kind: 'storage' }>['data'];
type Scope = { env: string; service: string };
const keyOf = ({ env, service }: Scope) => `${env}/${service}`;

/** How full each disk is, when it will be full, and what Docker itself takes of it. */
export async function disksOf(db: PrismaClient, now: Date, scope?: Scope) {
  const recent = (kind: string, span: number) =>
    db.event.findMany({
      where: {
        ...{ ...scope, kind },
        at: { gte: new Date(now.getTime() - span), lte: now },
      },
      select: { env: true, service: true, at: true, payload: true },
      orderBy: { at: 'asc' },
    });
  const [samples, storage] = await Promise.all([
    recent('disk', TREND),
    recent('storage', FRESH),
  ]);
  const usage = new Map(storage.map((row) => [keyOf(row), row]));
  const mounts = Map.groupBy(
    samples.map((row) => {
      const { mount, freePct } = Object(row.payload);
      return { ...row, mount: String(mount), freePct: Number(freePct) };
    }),
    ({ env, service, mount }) => JSON.stringify([env, service, mount]),
  );
  return {
    mounts: [...mounts]
      .toSorted(([a], [b]) => (a < b ? -1 : 1))
      .flatMap(([, rows]) => {
        const last = rows.at(-1);
        if (!last) return [];
        const { env, service, mount, freePct, at } = last;
        return {
          env,
          service,
          mount,
          freePct,
          at,
          full: timeToFull(rows, now),
        };
      }),
    storage: [...usage.values()].map(({ env, service, at, payload }) => ({
      ...{ env, service, at },
      ...(payload as unknown as Storage),
    })),
  };
}

export type Disks = Awaited<ReturnType<typeof disksOf>>;
