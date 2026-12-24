import {
  isNotice,
  type Rule,
  servesRequests,
  THRESHOLDS,
  verdict,
} from '../detection/evaluate.js';
import { serviceStatus } from '../detection/status.js';
import { RequestError } from '../errors.js';
import { readEvents } from '../events/history.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { sourcesOf } from '../sources/sources.js';

const MINUTE = 60_000;

const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Anything else cannot name an incident, and some of it breaks the query. */
export function checkId(id: string) {
  if (!ID.test(id)) throw new RequestError(404, 'not_found');
}

const VERDICTS = ['right', 'wrong', 'unsure'];
/** The rules and the model are judged apart. */
const SUBJECTS = ['rules', 'model'];

/** What an operator does with an incident. Callers check the role first. */
export class Incidents {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
    private readonly modelOn = false,
  ) {}

  acknowledge(id: string, version: number, actor: string) {
    return this.change(id, version, actor, ['open'], { state: 'acknowledged' });
  }

  async close(id: string, version: number, reason: string, actor: string) {
    const closeReason = shortText(reason);
    // Invisible characters alone are not a reason.
    if (!/[\p{L}\p{N}]/u.test(closeReason))
      throw new RequestError(422, 'reason_required');
    return this.change(id, version, actor, ['open', 'acknowledged'], {
      state: 'closed',
      closedAt: this.clock(),
      closeReason,
    });
  }

  /**
   * True when the last three windows are complete and clear for everything this
   * incident reported, requests succeed if a proxy reports them, and the service is ready
   * or off on purpose if a collector reports its state. The last two do not count for
   * an incident that only holds notices. Only an operator closes it.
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
    const proxyEvent = await this.db.event.findFirst({
      where: { env, service, kind: 'proxy' },
    });
    const stateEvent = await this.db.event.findFirst({
      where: { env, service, kind: 'state' },
    });
    const sources = await sourcesOf(this.db, incident);
    // Silence only means nothing when no proxy was ever expected to report.
    const hasProxy =
      proxyEvent !== null ||
      sources.some(({ kinds }) => kinds.includes('proxy'));
    const problems = await this.db.finding.groupBy({
      by: ['rule', 'resource'],
      where: { incidentId: id },
    });
    // Nothing was broken, so how the service runs does not decide.
    const onlyNotices = problems.every(isNotice);
    // A certificate may run out for days after the outage is over.
    const decisive = onlyNotices
      ? problems
      : problems.filter((it) => !isNotice(it));
    const end = scan.watermark.getTime();
    const { events } = await readEvents(
      this.db,
      { env, service },
      new Date(end - 22 * MINUTE),
      scan.watermark,
    );
    return [0, 1, 2].every((back) => {
      const windowEnd = new Date(end - back * MINUTE);
      const { state } = serviceStatus(events, windowEnd, THRESHOLDS);
      return (
        (onlyNotices ||
          ((!stateEvent || state === 'healthy' || state === 'off') &&
            (!hasProxy || servesRequests(events, windowEnd, THRESHOLDS)))) &&
        decisive.every(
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
    opinion: { about: string; verdict: string; note: string },
    actor: string,
  ) {
    const note = shortText(opinion.note);
    if (!VERDICTS.includes(opinion.verdict)) {
      throw new RequestError(422, 'invalid_verdict');
    }
    const about = opinion.about || 'rules';
    if (!SUBJECTS.includes(about)) {
      throw new RequestError(422, 'invalid_subject');
    }
    checkId(id);
    const state = await this.db.$transaction(async (tx) => {
      // The lock makes a close in progress finish first.
      const [incident] = await tx.$queryRaw<
        { state: string; version: number; revision: number }[]
      >`SELECT state, version, revision FROM incident WHERE id = ${id} FOR UPDATE`;
      if (!incident) throw new RequestError(404, 'not_found');
      if (incident.version !== version) {
        throw new RequestError(409, 'stale_version');
      }
      if (about === 'model') {
        const { revision } = incident;
        // While the model is off, its suggestion is hidden.
        const explanation =
          this.modelOn &&
          (await tx.explanation.findFirst({
            where: { incidentId: id, revision, state: 'accepted' },
          }));
        if (!explanation) throw new RequestError(422, 'no_explanation');
      }
      await tx.audit.create({
        data: {
          actor,
          incidentId: id,
          action: 'feedback',
          at: this.clock(),
          detail: {
            version,
            about,
            // The explanation is found by revision, not by version.
            ...(about === 'model' && { revision: incident.revision }),
            verdict: opinion.verdict,
            ...(note && { note }),
          },
        },
      });
      return incident.state;
    });
    return { id, state, version };
  }

  /** The version in the condition makes a stale page lose instead of overwrite. */
  private async change(
    id: string,
    version: number,
    actor: string,
    from: string[],
    data: { state: string; closedAt?: Date; closeReason?: string },
  ) {
    checkId(id);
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
  // PostgreSQL cannot store these.
  if (text.includes('\0') || !text.isWellFormed()) {
    throw new RequestError(422, 'invalid_text');
  }
  // Forms send CRLF, while the limit in the page counts one character.
  const trimmed = text.replaceAll('\r\n', '\n').trim();
  if (trimmed.length > 500) throw new RequestError(422, 'text_too_long');
  return trimmed;
}
