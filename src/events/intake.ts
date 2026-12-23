import { RequestError, stored } from '../errors.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import {
  allows,
  discovers,
  findSource,
  MAX_SERVICES,
} from '../sources/sources.js';
import { checkMeaning, digest, type Event, isEvent, slotKey } from './event.js';

const EVENTS_PER_SECOND = 10;
const HOUR = 3_600_000;

export type Receipt = { id: string; status: 'accepted' | 'duplicate' };

/** Decides whether an event may enter, and stores it exactly once. */
export class Intake {
  // In memory, because one process serves all requests.
  private readonly allowance = new Map<string, { left: number; at: number }>();

  /** When each service of a discovering source was last heard of. */
  private readonly services = new Map<string, Map<string, number>>();

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
  ) {}

  async receive(authorization: string, body: unknown): Promise<Receipt> {
    const token = /^Bearer (\S+)$/i.exec(authorization)?.[1];
    const source = token && (await stored(findSource(this.db, token)));
    if (!source) throw new RequestError(401, 'unauthorized');
    try {
      return await this.accept(source, body);
    } catch (error) {
      if (error instanceof RequestError) error.source = source.id;
      throw error;
    }
  }

  private async accept(
    source: NonNullable<Awaited<ReturnType<typeof findSource>>>,
    body: unknown,
  ): Promise<Receipt> {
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
    if (
      discovers(source.scope) &&
      !this.withinServices(source.id, body.service, now)
    ) {
      throw new RequestError(403, 'too_many_services');
    }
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

  /** New names stop at the limit; the ones already known go on. */
  private withinServices(id: string, service: string, now: Date): boolean {
    const known = this.services.get(id) ?? new Map<string, number>();
    this.services.set(id, known);
    for (const [name, at] of known) {
      if (now.getTime() - at > HOUR) known.delete(name);
    }
    if (!known.has(service) && known.size >= MAX_SERVICES) return false;
    known.set(service, now.getTime());
    return true;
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
