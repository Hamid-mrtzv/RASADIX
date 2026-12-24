import type { Event as EventRow, Prisma } from '../generated/prisma/client.js';
import type { Event } from './event.js';

export interface Scope {
  env: string;
  service: string;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
/** Senders get this long after a minute ends before it is evaluated. */
export const SETTLE = 30 * SECOND;

/** The end of the newest window that may be evaluated. */
export function lastWindowEnd(now: Date): Date {
  const due = now.getTime() - SETTLE;
  return new Date(due - (due % MINUTE));
}

/** Two sources may use the same ID, so the row number identifies the event here. */
export const toEvent = (row: EventRow) =>
  ({
    v: 1,
    id: String(row.pk),
    kind: row.kind,
    service: row.service,
    env: row.env,
    at: row.at.toISOString(),
    data: row.payload,
  }) as Event;

/** Data may arrive this much later and still correct a result. */
export const LATE = 2 * MINUTE;

/**
 * How each backup went last, however long ago that was: the newest success, failure
 * and end. Everything else is judged by the last minutes, and a backup by days.
 * A correction passes the time of its first evaluation: what came later and too late
 * is left out here, so that the run before it is still found.
 */
export async function lastBackups(
  db: Prisma.TransactionClient,
  before: Date,
  scope?: Scope,
  known?: Date,
) {
  const rows = await db.$queryRaw<{ pk: bigint }[]>`
    SELECT DISTINCT ON (env, service, payload_json->>'backup',
      payload_json->>'status') pk
    FROM event
    WHERE kind = 'backup' AND at < ${before}
      AND (${scope?.env ?? null}::text IS NULL
        OR (env = ${scope?.env ?? null} AND service = ${scope?.service ?? null}))
      AND (${known ?? null}::timestamptz IS NULL
        OR received_at <= ${known ?? null}
        OR received_at <= at + ${LATE / SECOND} * interval '1 second')
    ORDER BY env, service, payload_json->>'backup',
      payload_json->>'status', at DESC, pk DESC`;
  return rows.length
    ? db.event.findMany({ where: { pk: { in: rows.map(({ pk }) => pk) } } })
    : [];
}

/** Stored events of one scope in [from, to), with the row they came from. */
export async function readEvents(
  db: Prisma.TransactionClient,
  { env, service }: Scope,
  from: Date,
  to: Date,
  known?: Date,
) {
  const recent = await db.event.findMany({
    where: { env, service, at: { gte: from, lt: to } },
  });
  const backups = await lastBackups(db, to, { env, service }, known);
  const rows = new Map(
    [...recent, ...backups].map((row) => [String(row.pk), row]),
  );
  return { events: [...rows.values()].map(toEvent), rows };
}
