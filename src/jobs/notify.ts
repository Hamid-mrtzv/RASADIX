import { Logger } from '@nestjs/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import { Outgoing } from './outgoing.js';
import { Schedule } from './schedule.js';

const SECOND = 1000;
const DEADLINE = 10 * SECOND;
/** After this long, a running attempt has lost its process and is due again. */
const LEASE = 60 * SECOND;
/** Waiting times after the first, second and third failure. The fourth is final. */
const RETRY_AFTER = [30 * SECOND, 120 * SECOND, 600 * SECOND];

interface Claim {
  id: bigint;
  incidentId: string;
  revision: number;
  payload: object;
  attempts: number;
  closed: boolean;
}

/** `retry` is false when the same request would fail again. */
type Failure = { error: string; retry: boolean };

/**
 * Sends each queued notification to one address. A lost answer means a second
 * delivery, so the receiver must drop repeated idempotency keys.
 */
export class Notifier {
  private readonly logger = new Logger('Notify');
  private readonly outgoing: Outgoing;

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
    /** Empty means off: whatever is still waiting is cancelled. */
    private readonly url: string,
    private readonly send: typeof fetch = fetch,
    deadline = DEADLINE,
  ) {
    this.outgoing = new Outgoing(deadline);
  }

  async run(): Promise<void> {
    if (!this.url) {
      await this.db.notification.updateMany({
        where: { state: { in: ['queued', 'running'] } },
        data: { state: 'cancelled', error: 'off', finishedAt: this.clock() },
      });
      return;
    }
    while (!this.outgoing.stopped) {
      const claim = await this.claim();
      if (!claim) return;
      if (claim.closed) {
        await this.finish(claim, 'cancelled', 'closed');
      } else if (claim.attempts > RETRY_AFTER.length + 1) {
        await this.finish(claim, 'failed', 'interrupted');
      } else {
        // Outside any transaction: the database never waits for the network.
        await this.settle(claim, await this.deliver(claim));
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
      FROM incident i
      WHERE i.id = n.incident_id AND n.id = (
        SELECT id FROM notification
        WHERE state IN ('queued', 'running') AND due_at <= ${now}
        ORDER BY due_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING n.id, n.incident_id AS "incidentId", n.revision,
        n.payload_json AS payload, n.attempts, i.state = 'closed' AS closed`;
    return claim;
  }

  private async deliver(claim: Claim): Promise<Failure | null> {
    const key = `${claim.incidentId}:${claim.revision}`;
    try {
      return await this.outgoing.run(async (signal) => {
        const response = await this.send(this.url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': key,
          },
          body: JSON.stringify({ key, ...claim.payload }),
          redirect: 'manual',
          signal,
        });
        await response.body?.cancel();
        const { ok, status } = response;
        if (ok) return null;
        const retry = status >= 500 || [408, 425, 429].includes(status);
        return { error: `http_${status}`, retry };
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
    const wait = ended ? 0 : RETRY_AFTER[claim.attempts - 1];
    if (!failure.retry || wait === undefined) {
      return this.finish(claim, 'failed', failure.error);
    }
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
        `Incident ${claim.incidentId}: not notified after ${claim.attempts} attempts, ${error}`,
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
