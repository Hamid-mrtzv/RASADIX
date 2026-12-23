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

/** Stored events of one scope in [from, to), with the row they came from. */
export async function readEvents(
  db: Prisma.TransactionClient,
  { env, service }: Scope,
  from: Date,
  to: Date,
) {
  const rows = await db.event.findMany({
    where: { env, service, at: { gte: from, lt: to } },
  });
  const events = rows.map(toEvent);
  return { events, rows: new Map(rows.map((row) => [String(row.pk), row])) };
}
