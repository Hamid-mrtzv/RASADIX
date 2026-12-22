import {
  type Rule,
  servesRequests,
  THRESHOLDS,
  verdict,
} from '../detection/evaluate.js';
import { RequestError } from '../errors.js';
import { readEvents } from '../events/history.js';
import type { PrismaClient } from '../generated/prisma/client.js';

const MINUTE = 60_000;

const VERDICTS = ['right', 'wrong', 'unsure'];

/** What an operator does with an incident. Callers check the role first. */
export class Incidents {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
  ) {}

  acknowledge(id: string, version: number, actor: string) {
    return this.change(id, version, actor, ['open'], { state: 'acknowledged' });
  }

  async close(id: string, version: number, reason: string, actor: string) {
    const closeReason = shortText(reason);
    if (!closeReason) throw new RequestError(422, 'reason_required');
    return this.change(id, version, actor, ['open', 'acknowledged'], {
      state: 'closed',
      closedAt: this.clock(),
      closeReason,
    });
  }

  /**
   * True when the last three windows are complete and clear for everything this
   * incident reported, and requests succeed. Only an operator closes it.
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
    return [0, 1, 2].every((back) => {
      const windowEnd = new Date(end - back * MINUTE);
      return (
        servesRequests(events, windowEnd, THRESHOLDS) &&
        problems.every(
          ({ rule, resource }) =>
            verdict(rule as Rule, resource, events, windowEnd, THRESHOLDS) ===
            'clear',
        )
      );
    });
  }

  /** Kept beside the finding, never in it: an opinion does not change a result. */
  async feedback(
    id: string,
    version: number,
    opinion: { verdict: string; note: string },
    actor: string,
  ) {
    const note = shortText(opinion.note);
    if (!VERDICTS.includes(opinion.verdict)) {
      throw new RequestError(422, 'invalid_verdict');
    }
    const incident = await this.db.incident.findUnique({ where: { id } });
    if (!incident) throw new RequestError(404, 'not_found');
    if (incident.version !== version) {
      throw new RequestError(409, 'stale_version');
    }
    await this.db.audit.create({
      data: {
        actor,
        incidentId: id,
        action: 'feedback',
        at: this.clock(),
        detail: { version, verdict: opinion.verdict, ...(note && { note }) },
      },
    });
    return { id, state: incident.state, version };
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
    return { id, state: data.state, version: version + 1 };
  }
}

function shortText(text: string): string {
  const trimmed = text.trim();
  if (trimmed.length > 500) throw new RequestError(422, 'text_too_long');
  return trimmed;
}
