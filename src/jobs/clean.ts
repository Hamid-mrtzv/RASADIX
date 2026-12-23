import { Logger } from '@nestjs/common';
import type { PrismaClient } from '../generated/prisma/client.js';
import { Schedule } from './schedule.js';

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** How many days each kind of record is kept. */
export interface Keep {
  events: number;
  incidents: number;
  audits: number;
}

/**
 * Deletes what is past its time, in small batches so nothing waits long. An
 * incident counts from its closing: one that is still open is never deleted.
 */
export class Cleaner {
  private readonly logger = new Logger('Clean');
  private stopping = false;

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
    private readonly keep: Keep,
    private readonly batch = 1000,
  ) {}

  async run(): Promise<void> {
    const { db, batch } = this;
    const before = (days: number) =>
      new Date(this.clock().getTime() - days * DAY);
    const event = before(this.keep.events);
    const incident = before(this.keep.incidents);
    const audit = before(this.keep.audits);

    // IDs rise with time, so looking at the oldest rows is enough.
    const events = await this.repeat(
      () => db.$executeRaw`
        DELETE FROM event WHERE received_at < ${event} AND pk IN
          (SELECT pk FROM event ORDER BY pk LIMIT ${batch})`,
    );
    // First, because one incident can hold thousands of these.
    const findings = await this.repeat(
      () => db.$executeRaw`
        DELETE FROM finding WHERE id IN
          (SELECT f.id FROM finding f JOIN incident i ON i.id = f.incident_id
            WHERE i.state = 'closed' AND i.closed_at < ${incident}
            LIMIT ${batch})`,
    );
    const incidents = await this.repeat(
      () => db.$executeRaw`
        DELETE FROM incident WHERE id IN
          (SELECT i.id FROM incident i
            WHERE i.state = 'closed' AND i.closed_at < ${incident}
              AND NOT EXISTS (SELECT FROM finding WHERE incident_id = i.id)
            LIMIT ${batch})`,
    );
    const audits = await this.repeat(
      () => db.$executeRaw`
        DELETE FROM audit WHERE at < ${audit} AND id IN
          (SELECT id FROM audit ORDER BY id LIMIT ${batch})`,
    );
    await db.silence.deleteMany({ where: { endedAt: { lt: audit } } });
    await db.session.deleteMany({
      where: { expiresAt: { lte: this.clock() } },
    });
    if (events + findings + incidents + audits > 0) {
      this.logger.log(
        `Deleted ${events} events, ${incidents} incidents with ${findings} findings, ${audits} audit rows`,
      );
    }
  }

  stop() {
    this.stopping = true;
  }

  private async repeat(work: () => Promise<number>): Promise<number> {
    let total = 0;
    while (!this.stopping) {
      const count = await work();
      total += count;
      if (count < this.batch) break;
    }
    return total;
  }
}

/** Also runs at startup, so a restored backup expires at once. */
export class CleanSchedule extends Schedule {
  constructor(cleaner: Cleaner) {
    super(
      'Clean',
      () => cleaner.run(),
      () => cleaner.stop(),
      () => HOUR,
    );
  }
}
