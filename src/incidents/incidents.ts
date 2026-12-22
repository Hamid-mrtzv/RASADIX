import { type Rule, THRESHOLDS, verdict } from '../detection/evaluate.js';
import { RequestError } from '../errors.js';
import { readEvents } from '../events/history.js';
import type { PrismaClient } from '../generated/prisma/client.js';

const MINUTE = 60_000;

/**
 * What an operator does with an incident. No route or provider reaches this
 * yet: that needs the sessions and roles of phase P3.
 */
export class Incidents {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
  ) {}

  acknowledge(id: string, version: number, actor: string) {
    return this.change(id, version, actor, ['open'], { state: 'acknowledged' });
  }

  async close(id: string, version: number, reason: string, actor: string) {
    const closeReason = reason.trim();
    if (!closeReason) throw new RequestError(422, 'reason_required');
    await this.change(id, version, actor, ['open', 'acknowledged'], {
      state: 'closed',
      closedAt: this.clock(),
      closeReason,
    });
  }

  /**
   * True when the last three windows are complete and clear for everything this
   * incident reported. Only an operator closes it.
   */
  async suggestsClosing(id: string): Promise<boolean> {
    const incident = await this.db.incident.findUnique({ where: { id } });
    if (!incident || incident.state === 'closed') return false;
    const { env, service } = incident;
    const scan = await this.db.scan.findUnique({
      where: { env_service: { env, service } },
    });
    // Old windows say nothing about now, for example while detection is off.
    const recent = this.clock().getTime() - 5 * MINUTE;
    if (!scan || scan.watermark.getTime() < recent) return false;
    const problems = await this.db.finding.groupBy({
      by: ['rule', 'resource'],
      where: { incidentId: id },
    });
    const end = scan.watermark.getTime();
    const { events } = await readEvents(
      this.db,
      { env, service },
      new Date(end - 22 * MINUTE),
      scan.watermark,
    );
    return [0, 1, 2].every((back) =>
      problems.every(
        ({ rule, resource }) =>
          verdict(
            rule as Rule,
            resource,
            events,
            new Date(end - back * MINUTE),
            THRESHOLDS,
          ) === 'clear',
      ),
    );
  }

  /** The version in the condition makes a stale page lose instead of overwrite. */
  private async change(
    id: string,
    version: number,
    actor: string,
    from: string[],
    data: { state: string; closedAt?: Date; closeReason?: string },
  ) {
    await this.db.$transaction(async (tx) => {
      const { count } = await tx.incident.updateMany({
        where: { id, version, state: { in: from } },
        data: { ...data, version: { increment: 1 } },
      });
      if (count === 0) {
        const exists = await tx.incident.findUnique({ where: { id } });
        throw exists
          ? new RequestError(409, 'stale_version')
          : new RequestError(404, 'not_found');
      }
      await tx.audit.create({
        data: {
          actor,
          incidentId: id,
          action: data.state,
          at: this.clock(),
          detail: {
            version: version + 1,
            ...(data.closeReason && { reason: data.closeReason }),
          },
        },
      });
    });
  }
}
