import { Logger } from '@nestjs/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import type { News } from '../reports/message.js';
import type { Destination } from './destination.js';
import { Outgoing } from './outgoing.js';
import { Schedule } from './schedule.js';

const SECOND = 1000;
const DEADLINE = 10 * SECOND;
/** After this long, a running attempt has lost its process and is due again. */
const LEASE = 60 * SECOND;
/** Waiting times after the first, second and third failure. The fourth is final. */
const RETRY_AFTER = [30 * SECOND, 120 * SECOND, 600 * SECOND];
const LONGEST_WAIT = 24 * 3600 * SECOND;

interface Claim {
  id: bigint;
  /** What it is about: an incident and its revision, or a silence. */
  incidentId: string | null;
  revision: number | null;
  silenceId: bigint | null;
  payload: News;
  attempts: number;
  /** The incident is closed, or the silence has ended. */
  over: boolean;
}

/** `retry` is false when the same request would fail again. */
type Failure = { error: string; retry: boolean; wait?: number };

/** Sends each queued notification to one address. A lost answer means a second delivery. */
export class Notifier {
  private readonly logger = new Logger('Notify');
  private readonly outgoing: Outgoing;
  /** The destination asked for silence until then. */
  private quietUntil = 0;

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
    /** Null means off: whatever is still waiting is cancelled. */
    private readonly to: Destination | null,
    private readonly send: typeof fetch = fetch,
    deadline = DEADLINE,
  ) {
    this.outgoing = new Outgoing(deadline);
  }

  async run(): Promise<void> {
    const { to } = this;
    if (!to) {
      await this.db.notification.updateMany({
        where: { state: { in: ['queued', 'running'] } },
        data: { state: 'cancelled', error: 'off', finishedAt: this.clock() },
      });
      return;
    }
    while (
      !this.outgoing.stopped &&
      this.clock().getTime() >= this.quietUntil
    ) {
      const claim = await this.claim();
      if (!claim) return;
      if (claim.over) {
        await this.finish(claim, 'cancelled', 'closed');
      } else if (claim.attempts > RETRY_AFTER.length + 1) {
        await this.finish(claim, 'failed', 'interrupted');
      } else {
        // Outside any transaction: the database never waits for the network.
        await this.settle(claim, await this.deliver(to, claim));
      }
    }
  }

  stop() {
    this.outgoing.stop();
  }

  /** Taking the row, counting the attempt and starting its lease are one step. */
  private async claim(): Promise<Claim | undefined> {
    const now = this.clock();
    const lease = new Date(now.getTime() + LEASE);
    const [claim] = await this.db.$queryRaw<Claim[]>`
      UPDATE notification n
      SET state = 'running', attempts = attempts + 1, due_at = ${lease}
      WHERE n.id = (
        SELECT id FROM notification
        WHERE state IN ('queued', 'running') AND due_at <= ${now}
        ORDER BY due_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING n.id, n.incident_id AS "incidentId", n.revision,
        n.silence_id AS "silenceId", n.payload_json AS payload, n.attempts,
        EXISTS (SELECT FROM incident
          WHERE id = n.incident_id AND state = 'closed')
        OR EXISTS (SELECT FROM silence
          WHERE id = n.silence_id AND ended_at IS NOT NULL) AS over`;
    return claim;
  }

  private async deliver(
    to: Destination,
    claim: Claim,
  ): Promise<Failure | null> {
    const { incidentId, revision, silenceId } = claim;
    const key = incidentId
      ? `${incidentId}:${revision}`
      : `silence:${silenceId}`;
    try {
      const { url, headers, body } = to.request(key, claim.payload);
      return await this.outgoing.run(async (signal) => {
        const response = await this.send(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...headers },
          body: JSON.stringify(body),
          redirect: 'manual',
          signal,
        });
        const { ok, status } = response;
        const seconds =
          status === 429 ? await to.waitOf?.(response).catch(() => 0) : 0;
        if (!response.bodyUsed) await response.body?.cancel();
        if (ok) return null;
        const retry = status >= 500 || [408, 425, 429].includes(status);
        const wait = Math.min((seconds || 0) * SECOND, LONGEST_WAIT);
        return { error: `http_${status}`, retry, wait };
      });
    } catch (error) {
      // The message could name the address, which may hold a secret.
      const { name } = Object(error);
      const code =
        name === 'TimeoutError'
          ? 'timeout'
          : name === 'AbortError'
            ? 'interrupted'
            : 'unreachable';
      return { error: code, retry: true };
    }
  }

  private async settle(claim: Claim, failure: Failure | null) {
    if (!failure) return this.finish(claim, 'sent', null);
    // Ended by our own shutdown, so it was not the destination that failed.
    const ended = this.outgoing.stopped && failure.error === 'interrupted';
    const usual = ended ? 0 : RETRY_AFTER[claim.attempts - 1];
    const asked = failure.wait ?? 0;
    // The other messages go to the same place, so they wait as well.
    this.quietUntil = this.clock().getTime() + asked;
    if (!failure.retry || usual === undefined) {
      return this.finish(claim, 'failed', failure.error);
    }
    const wait = Math.max(usual, asked);
    await this.db.notification.updateMany({
      where: this.owned(claim),
      data: {
        state: 'queued',
        error: failure.error,
        attempts: ended ? claim.attempts - 1 : claim.attempts,
        dueAt: new Date(this.clock().getTime() + wait),
      },
    });
  }

  private async finish(
    claim: Claim,
    state: 'sent' | 'failed' | 'cancelled',
    error: string | null,
  ) {
    await this.db.notification.updateMany({
      where: this.owned(claim),
      data: { state, error, finishedAt: this.clock() },
    });
    if (state === 'failed') {
      this.logger.error(
        `${claim.incidentId ? `Incident ${claim.incidentId}` : `Silence ${claim.silenceId}`}: not notified after ${claim.attempts} attempts, ${error}`,
      );
    }
  }

  /** Not once the lease ran out and another attempt took over. */
  private owned({ id, attempts }: Claim) {
    return { id, attempts, state: 'running' };
  }
}

export class NotifySchedule extends Schedule {
  constructor(notifier: Notifier, on: boolean) {
    super(
      'Notify',
      () => notifier.run(),
      () => notifier.stop(),
      () => (on ? 5 : 60) * SECOND,
    );
  }
}
