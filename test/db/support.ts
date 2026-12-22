import { readFileSync } from 'node:fs';
import { digest, type Event, slotKey } from '../../src/events/event.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';

/** Removes incidents and events, and leaves one source to store events for. */
export async function reset(db: PrismaClient) {
  await db.audit.deleteMany();
  await db.explanation.deleteMany();
  await db.finding.deleteMany();
  await db.incident.deleteMany();
  await db.scan.deleteMany();
  await db.event.deleteMany();
  await db.source.deleteMany();
  await db.source.create({
    data: { id: 'test', tokenHash: 'none', scopes: {} },
  });
}

const cases: { case: string; windowEnd: string; events: Event[] }[] =
  JSON.parse(readFileSync('fixtures/cases.json', 'utf8'));

/** The events of one replay case, for another service and moved to end at `end`. */
export function replayEvents(name: string, service: string, end?: number) {
  const found = cases.find((item) => item.case === name);
  if (!found) throw new Error(`No replay case is called ${name}`);
  const shift = end === undefined ? 0 : end - Date.parse(found.windowEnd);
  return found.events.map(
    (event): Event => ({
      ...event,
      service,
      id: `${service}-${event.id}`,
      at: new Date(Date.parse(event.at) + shift).toISOString(),
    }),
  );
}

/** Stores events as intake does. By default each arrives 5 seconds after its minute. */
export async function storeEvents(
  db: PrismaClient,
  events: Event[],
  { received, source = 'test' }: { received?: Date; source?: string } = {},
) {
  await db.event.createMany({
    data: events.map((event) => ({
      sourceId: source,
      externalId: event.id,
      service: event.service,
      env: event.env,
      kind: event.kind,
      at: new Date(event.at),
      receivedAt: received ?? new Date(Date.parse(event.at) + 65_000),
      payload: event.data,
      digest: digest(event),
      slotKey: slotKey(event),
    })),
    skipDuplicates: true,
  });
}
