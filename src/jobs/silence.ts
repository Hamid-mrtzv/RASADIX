import type { PrismaClient } from '../generated/prisma/client.js';
import { collectors, STALE_AFTER } from '../sources/sources.js';
import { Schedule } from './schedule.js';

/** Records when a collector stops reporting, announces it once, and records its return. */
export class Watcher {
  /** Since when the app could receive events. Unknown after a failed round. */
  private since?: Date;

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
    private readonly notifies = false,
  ) {}

  async run(): Promise<void> {
    const now = this.clock();
    // While the app or its database was away, nobody could report.
    const since = this.since ?? now;
    this.since = undefined;
    const open = await this.db.silence.findMany({
      where: { endedAt: null },
      include: { source: true },
    });
    for (const { id, startedAt, source } of open) {
      const { lastSeenAt, disabledAt } = source;
      const back = lastSeenAt && lastSeenAt > startedAt ? lastSeenAt : null;
      // Nobody waits for a source that was disabled.
      const endedAt = back ?? disabledAt;
      if (!endedAt) continue;
      await this.db.silence.update({ where: { id }, data: { endedAt } });
    }
    if (now.getTime() - since.getTime() >= STALE_AFTER) {
      const known = new Set(open.map(({ sourceId }) => sourceId));
      for (const { id, env, lastSeenAt, silent } of await collectors(
        this.db,
        now,
      )) {
        if (silent && lastSeenAt && !known.has(id)) {
          await this.record(id, env, lastSeenAt, now);
        }
      }
    }
    this.since = since;
  }

  /** One write for both, so a silence is never announced twice or not at all. */
  private async record(sourceId: string, env: string, from: Date, now: Date) {
    const payload = {
      source: sourceId,
      env,
      silentSince: from.toISOString(),
    };
    await this.db.silence.create({
      data: {
        sourceId,
        startedAt: from,
        ...(this.notifies && {
          notification: { create: { payload, createdAt: now, dueAt: now } },
        }),
      },
    });
  }
}

export class WatchSchedule extends Schedule {
  constructor(watcher: Watcher) {
    super(
      'Watch',
      () => watcher.run(),
      () => {},
      () => 30_000,
    );
  }
}
