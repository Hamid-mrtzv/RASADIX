import type { Prisma } from '../generated/prisma/client.js';
import type { Event } from './event.js';

export interface Scope {
  env: string;
  service: string;
}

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
  // Two sources may use the same ID, so the row number identifies the event here.
  const events = rows.map(
    (row) =>
      ({
        v: 1,
        id: String(row.pk),
        kind: row.kind,
        service,
        env,
        at: row.at.toISOString(),
        data: row.payload,
      }) as Event,
  );
  return { events, rows: new Map(rows.map((row) => [String(row.pk), row])) };
}
