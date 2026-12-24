import { Logger } from '@nestjs/common';
import {
  evaluate,
  type Finding,
  isNotice,
  type Settled,
  THRESHOLDS,
} from '../detection/evaluate.js';
import { causeOf } from '../errors.js';
import {
  LATE,
  lastWindowEnd,
  readEvents,
  type Scope,
  SETTLE,
} from '../events/history.js';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import {
  type ActiveIncident,
  type EpisodeDecision,
  merge,
  type Recorded,
} from '../incidents/merge.js';
import type { Heartbeat } from './heartbeat.js';
import { Schedule } from './schedule.js';

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const CATCH_UP = 30;
/** The oldest baseline minute lies this far before the end of a window. */
const LOOKBACK = 20 * MINUTE;

const minutesFrom = (date: Date, count: number) =>
  new Date(date.getTime() + count * MINUTE);

/** A sample describes a whole minute, so it is due when that minute ends. */
const isInTime = (row: {
  at: Date;
  receivedAt: Date;
  slotKey: string | null;
}) => {
  const complete = row.at.getTime() + (row.slotKey === null ? 0 : MINUTE);
  return row.receivedAt.getTime() - complete <= LATE;
};

/** Evaluates each complete minute once and records the result. */
export class Scanner {
  private readonly logger = new Logger('Scan');
  private stopping = false;

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
    /** Whether new problems are also put to a model. */
    private readonly explains = false,
    /** Whether new and more severe incidents are also announced. */
    private readonly notifies = false,
  ) {}

  /**
   * One failing service does not hold back the others; its next scan retries.
   * True when every service was checked up to now.
   */
  async scan(): Promise<boolean> {
    let complete = true;
    const target = lastWindowEnd(this.clock());
    const since = new Date(minutesFrom(target, -CATCH_UP).getTime() - LOOKBACK);
    const scopes = await this.db.event.groupBy({
      by: ['env', 'service'],
      where: {
        // A backup that is missing sends nothing, so an old one counts, too.
        OR: [{ at: { gte: since } }, { kind: 'backup' }],
      },
      orderBy: [{ env: 'asc' }, { service: 'asc' }],
    });
    for (const { env, service } of scopes) {
      if (this.stopping) return false;
      try {
        if (!(await this.scanScope({ env, service }, target))) complete = false;
      } catch (error) {
        complete = false;
        this.logger.error(
          `Scan of ${env}/${service} failed: ${causeOf(error)}`,
        );
      }
    }
    return complete && !this.stopping;
  }

  /** Lets the current window finish and starts no other. */
  stop() {
    this.stopping = true;
  }

  /** False when the clock went back: nothing is checked until it catches up. */
  private async scanScope(scope: Scope, target: Date): Promise<boolean> {
    const row = await this.db.scan.findUnique({
      where: { env_service: scope },
    });
    const oldest = minutesFrom(target, -CATCH_UP);
    let done = oldest;
    if (row) {
      // Data up to two minutes late can only touch the last two windows.
      for (const [back, evaluatedAt] of [
        [-1, row.previousAt],
        [0, row.evaluatedAt],
      ] as const) {
        const windowEnd = minutesFrom(row.watermark, back);
        if (!evaluatedAt || this.stopping) continue;
        if (await this.hasLateData(scope, windowEnd, evaluatedAt)) {
          await this.evaluateWindow(scope, windowEnd, evaluatedAt);
        }
      }
      if (row.watermark >= oldest) done = row.watermark;
      else {
        const skipped = (oldest.getTime() - row.watermark.getTime()) / MINUTE;
        this.logger.warn(
          `${skipped} windows of ${scope.env}/${scope.service} were not evaluated`,
        );
      }
    }
    while (done < target && !this.stopping) {
      done = minutesFrom(done, 1);
      await this.evaluateWindow(scope, done);
    }
    return done <= target;
  }

  private async hasLateData(
    { env, service }: Scope,
    windowEnd: Date,
    evaluatedAt: Date,
  ): Promise<boolean> {
    const rows = await this.db.event.findMany({
      where: {
        env,
        service,
        at: { gte: new Date(windowEnd.getTime() - LOOKBACK), lt: windowEnd },
        // 10 seconds early: an event is stamped before its row becomes visible.
        receivedAt: { gt: new Date(evaluatedAt.getTime() - 10 * SECOND) },
      },
      select: { at: true, receivedAt: true, slotKey: true },
    });
    return rows.some(isInTime);
  }

  /**
   * Reads, decides and writes one window in one transaction, together with the
   * watermark. After a failure nothing of the window remains, so it can repeat.
   * A correction passes the time of the first evaluation, and leaves out data
   * that arrived after it and too late.
   */
  private async evaluateWindow(
    scope: Scope,
    windowEnd: Date,
    firstEvaluatedAt?: Date,
  ) {
    const { env, service } = scope;
    const now = this.clock();
    const again = firstEvaluatedAt !== undefined;
    await this.db.$transaction(async (tx) => {
      await tx.scan.createMany({
        data: { env, service, watermark: minutesFrom(windowEnd, -1) },
        skipDuplicates: true,
      });
      // The lock on this row makes concurrent scans of one service take turns.
      const [scan] = await tx.$queryRaw<
        { watermark: Date; evaluatedAt: Date | null }[]
      >`
        SELECT watermark, evaluated_at AS "evaluatedAt" FROM scan
        WHERE env = ${env} AND service = ${service} FOR UPDATE`;
      if (!scan || scan.watermark >= windowEnd !== again) return;

      // Locked before the closures are read, so a simultaneous close is seen.
      const [incident] = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM incident
        WHERE env = ${env} AND service = ${service} AND state <> 'closed'
        FOR UPDATE`;
      const lastClosed = await tx.incident.findFirst({
        where: { env, service, state: 'closed' },
        orderBy: { closedAt: 'desc' },
      });
      const { events, rows } = await readEvents(
        tx,
        scope,
        new Date(windowEnd.getTime() - LOOKBACK),
        windowEnd,
        firstEvaluatedAt,
      );
      const usable = events.filter(({ id }) => {
        const row = rows.get(id);
        return (
          !firstEvaluatedAt ||
          !row ||
          row.receivedAt <= firstEvaluatedAt ||
          isInTime(row)
        );
      });
      const judge = (settled?: Settled[]) =>
        evaluate(
          usable,
          windowEnd,
          THRESHOLDS,
          lastClosed?.closedAt ?? undefined,
          settled,
        );
      let findings = judge();
      const notices = findings.filter(isNotice);
      if (lastClosed && notices.length) {
        findings = judge(await settledNotices(tx, scope, notices));
      }
      const decision = merge(
        incident ? await readActive(tx, incident.id, windowEnd) : null,
        findings,
        THRESHOLDS.version,
      );
      await this.apply(tx, scope, windowEnd, incident?.id, decision, {
        seen: findings.length > 0,
        rows,
      });
      if (!again) {
        await tx.scan.update({
          where: { env_service: scope },
          data: {
            watermark: windowEnd,
            evaluatedAt: now,
            // Unknown when the window before this one was skipped.
            previousAt:
              scan.watermark.getTime() === windowEnd.getTime() - MINUTE
                ? scan.evaluatedAt
                : null,
          },
        });
      }
    });
  }

  private async apply(
    tx: Prisma.TransactionClient,
    { env, service }: Scope,
    windowEnd: Date,
    activeId: string | undefined,
    { action, add, supersede, news, fresh, alert }: EpisodeDecision,
    { seen, rows }: { seen: boolean; rows: EventRows },
  ) {
    if (action === 'none') return;
    const now = this.clock();
    let id = activeId;
    let revision = 1;
    if (!id) {
      const created = await tx.incident.create({
        data: {
          env,
          service,
          state: 'open',
          openedAt: windowEnd,
          seenAt: windowEnd,
        },
      });
      id = created.id;
    } else {
      if (news) {
        ({ revision } = await tx.incident.update({
          where: { id },
          data: { version: { increment: 1 }, revision: { increment: 1 } },
        }));
      }
      if (seen) {
        await tx.incident.updateMany({
          where: { id, seenAt: { lt: windowEnd } },
          data: { seenAt: windowEnd },
        });
      }
    }
    await tx.finding.updateMany({
      where: { id: { in: supersede } },
      data: { supersededAt: now },
    });
    for (const finding of add) {
      await tx.finding.create({
        data: toRow(id, windowEnd, finding, rows),
      });
    }
    if (news) {
      await tx.audit.create({
        data: {
          actor: 'system',
          incidentId: id,
          action: action === 'open' ? 'opened' : 'revised',
          at: now,
          detail: {
            windowEnd: windowEnd.toISOString(),
            ruleVersion: THRESHOLDS.version,
            rules: add.map(({ rule }) => rule),
            superseded: supersede.length,
          },
        },
      });
    }
    if (fresh && this.explains) {
      await tx.explanation.create({
        data: { incidentId: id, revision, createdAt: now },
      });
    }
    if (alert && this.notifies) {
      await tx.notification.create({
        data: {
          incidentId: id,
          revision,
          createdAt: now,
          dueAt: now,
          // Names and codes only: no release, resource, evidence or free text.
          payload: {
            incident: id,
            env,
            service,
            severity: add.some(({ severity }) => severity === 'critical')
              ? 'critical'
              : 'warning',
            rules: [...new Set(add.map(({ rule }) => rule))],
            windowEnd: windowEnd.toISOString(),
          },
        },
      });
    }
  }
}

type EventRows = Awaited<ReturnType<typeof readEvents>>['rows'];

function toRow(
  incidentId: string,
  windowEnd: Date,
  finding: Finding,
  rows: EventRows,
) {
  const { evidence, ...result } = finding;
  return {
    ...result,
    incidentId,
    windowEnd,
    ruleVersion: THRESHOLDS.version,
    evidence: {
      create: evidence.flatMap(({ id }) => {
        const row = rows.get(id);
        if (!row) return [];
        return {
          eventPk: row.pk,
          snapshot: {
            source: row.sourceId,
            kind: row.kind,
            at: row.at.toISOString(),
            receivedAt: row.receivedAt.toISOString(),
            data: row.payload as Prisma.JsonObject,
          },
        };
      }),
    },
  };
}

/** What the last closed incident that held each of these notices said about it. */
async function settledNotices(
  tx: Prisma.TransactionClient,
  { env, service }: Scope,
  notices: Finding[],
): Promise<Settled[]> {
  const found: Settled[] = [];
  for (const { rule, resource } of notices) {
    const last = await tx.finding.findFirst({
      where: {
        ...{ rule, resource, supersededAt: null },
        incident: { env, service, state: 'closed' },
      },
      orderBy: [{ incident: { closedAt: 'desc' } }, { windowEnd: 'desc' }],
      include: { incident: { select: { closedAt: true } } },
    });
    if (!last?.incident.closedAt) continue;
    const facts = last.facts as unknown as Settled['facts'];
    found.push({ rule, resource, closedAt: last.incident.closedAt, facts });
  }
  return found;
}

async function readActive(
  tx: Prisma.TransactionClient,
  incidentId: string,
  windowEnd: Date,
): Promise<ActiveIncident> {
  const current = { incidentId, supersededAt: null };
  const known = await tx.finding.groupBy({
    by: ['rule', 'resource', 'severity'],
    where: current,
  });
  const window = await tx.finding.findMany({
    where: { ...current, windowEnd },
    include: { evidence: { orderBy: { id: 'asc' } } },
  });
  return {
    known,
    window: window.map(
      ({ evidence, ...row }) =>
        ({
          ...row,
          evidence: evidence.map(({ eventPk }) => String(eventPk)),
        }) as unknown as Recorded,
    ),
  };
}

/** Runs the scanner 30 seconds after every minute, and never twice at once. */
export class ScanSchedule extends Schedule {
  constructor(scanner: Scanner, heartbeat?: Heartbeat) {
    super(
      'Scan',
      async () => {
        // Not awaited: the next scan never waits for the network.
        if (await scanner.scan()) void heartbeat?.beat();
      },
      () => {
        scanner.stop();
        heartbeat?.stop();
      },
      () => MINUTE - ((Date.now() - SETTLE) % MINUTE),
    );
  }
}
