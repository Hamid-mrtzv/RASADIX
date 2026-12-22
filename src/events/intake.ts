import { RequestError } from '../errors.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { allows, findSource } from '../sources/sources.js';
import { checkMeaning, digest, type Event, isEvent, slotKey } from './event.js';

const EVENTS_PER_SECOND = 10;

export type Receipt = { id: string; status: 'accepted' | 'duplicate' };

/** Decides whether an event may enter, and stores it exactly once. */
export class Intake {
  // In memory, because one process serves all requests.
  private readonly allowance = new Map<string, { left: number; at: number }>();

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
  ) {}

  async receive(authorization: string, body: unknown): Promise<Receipt> {
    const token = /^Bearer (\S+)$/i.exec(authorization)?.[1];
    const source = token && (await stored(findSource(this.db, token)));
    if (!source) throw new RequestError(401, 'unauthorized');
    const now = this.clock();
    if (!this.withinRate(source.id, now)) {
      throw new RequestError(429, 'rate_limited');
    }
    if (!isEvent(body)) throw new RequestError(400, 'invalid_event');
    if (!allows(source.scope, body)) {
      throw new RequestError(403, 'out_of_scope');
    }
    const problem = checkMeaning(body, now);
    if (problem) throw new RequestError(422, problem);
    return stored(this.store(source.id, body, now));
  }

  private async store(
    sourceId: string,
    event: Event,
    now: Date,
  ): Promise<Receipt> {
    const { id, service, env, kind, at, data } = event;
    const row = {
      sourceId,
      externalId: id,
      service,
      env,
      kind,
      at: new Date(at),
      receivedAt: now,
      payload: data,
      digest: digest(event),
      slotKey: slotKey(event),
    };
    // ON CONFLICT DO NOTHING waits for a competing insert, so exactly one wins.
    const inserted = await this.db.$transaction(async (tx) => {
      const { count } = await tx.event.createMany({
        data: row,
        skipDuplicates: true,
      });
      if (count === 0) return false;
      await tx.source.update({
        where: { id: sourceId },
        data: { lastSeenAt: now },
      });
      return true;
    });
    if (inserted) return { id, status: 'accepted' };

    const existing = await this.db.event.findUnique({
      where: { sourceId_externalId: { sourceId, externalId: id } },
    });
    if (!existing) throw new RequestError(409, 'slot_conflict');
    if (existing.digest !== row.digest) {
      throw new RequestError(409, 'id_conflict');
    }
    return { id, status: 'duplicate' };
  }

  /** A bucket of 10 that refills at 10 per second. */
  private withinRate(sourceId: string, now: Date): boolean {
    const at = now.getTime();
    const last = this.allowance.get(sourceId) ?? {
      left: EVENTS_PER_SECOND,
      at,
    };
    const refill = (Math.max(0, at - last.at) / 1000) * EVENTS_PER_SECOND;
    const left = Math.min(EVENTS_PER_SECOND, last.left + refill);
    this.allowance.set(sourceId, { left: left < 1 ? left : left - 1, at });
    return left >= 1;
  }
}

/** Without the database nothing is accepted, and the sender keeps its event. */
async function stored<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    const unavailable = new RequestError(503, 'unavailable');
    unavailable.cause = error;
    throw unavailable;
  }
}
