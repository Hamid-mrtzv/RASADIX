import {
  completeness,
  type Facts,
  type Rule,
  THRESHOLDS,
  verdict,
} from '../detection/evaluate.js';
import { RequestError } from '../errors.js';
import type { Kind } from '../events/event.js';
import { readEvents } from '../events/history.js';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import { describe, describeUnknown } from '../reports/report.js';
import type { Scope } from '../sources/sources.js';
import { Incidents } from './incidents.js';

const MINUTE = 60_000;
const PAGE = 25;
const STATES = ['open', 'acknowledged', 'closed'];
/** These arrive every minute. Exits and deploys come only when they happen. */
const REGULAR: string[] = ['proxy', 'db', 'disk'] satisfies Kind[];
const STALE_AFTER = 5 * MINUTE;

interface Snapshot {
  source: string;
  kind: Kind;
  at: string;
  receivedAt: string;
  data: Record<string, string | number | boolean | null>;
}

const toEvidence = ({
  id,
  snapshot,
}: {
  id: bigint;
  snapshot: Prisma.JsonValue;
}) => {
  const { source, kind, at, receivedAt, data } =
    snapshot as unknown as Snapshot;
  // A sample describes a whole minute, so its delay starts when that minute ends.
  const complete = Date.parse(at) + (REGULAR.includes(kind) ? MINUTE : 0);
  const delaySeconds = Math.round((Date.parse(receivedAt) - complete) / 1000);
  return { id: String(id), source, kind, at, receivedAt, delaySeconds, data };
};

const oneOf = (value: unknown, allowed: string[]) =>
  typeof value === 'string' && allowed.includes(value);

/** Newest first. The ID breaks ties, so a cursor always names one place. */
function parseQuery(query: Record<string, unknown>) {
  const { state = '', service = '', limit = String(PAGE), cursor = '' } = query;
  const take = Number(limit);
  if (
    !oneOf(state, ['', ...STATES]) ||
    typeof service !== 'string' ||
    typeof cursor !== 'string' ||
    !Number.isInteger(take) ||
    take < 1 ||
    take > 100
  ) {
    throw new RequestError(400, 'invalid_query');
  }
  const where: Prisma.IncidentWhereInput = {
    ...(state ? { state: String(state) } : {}),
    ...(service ? { service } : {}),
  };
  if (cursor) {
    const [time = '', id = ''] = Buffer.from(cursor, 'base64url')
      .toString()
      .split('|');
    const openedAt = new Date(time);
    if (!id || Number.isNaN(openedAt.getTime())) {
      throw new RequestError(400, 'invalid_query');
    }
    where.OR = [{ openedAt: { lt: openedAt } }, { openedAt, id: { lt: id } }];
  }
  return { where, take };
}

/** Everything the pages and the API show. Nothing here writes. */
export class IncidentReader {
  private readonly incidents: Incidents;

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
  ) {
    this.incidents = new Incidents(db, clock);
  }

  async list(query: Record<string, unknown>) {
    const { where, take } = parseQuery(query);
    const rows = await this.db.incident.findMany({
      where,
      orderBy: [{ openedAt: 'desc' }, { id: 'desc' }],
      take: take + 1,
    });
    const page = rows.slice(0, take);
    const totals = await this.db.$queryRaw<
      { id: string; windows: number; critical: boolean }[]
    >`
      SELECT incident_id AS id,
        count(DISTINCT window_end)::int AS windows,
        bool_or(severity = 'critical') AS critical
      FROM finding
      WHERE superseded_at IS NULL AND incident_id = ANY(${page.map(({ id }) => id)})
      GROUP BY incident_id`;
    const byId = new Map(totals.map((total) => [total.id, total]));
    const sources = await this.sources();
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        service: row.service,
        env: row.env,
        state: row.state,
        version: row.version,
        severity: byId.get(row.id)?.critical ? 'critical' : 'warning',
        openedAt: row.openedAt,
        seenAt: row.seenAt,
        windows: byId.get(row.id)?.windows ?? 0,
        staleSource:
          row.state !== 'closed' &&
          sources.some(
            ({ status, scope }) =>
              status === 'stale' &&
              scope.env === row.env &&
              scope.services.includes(row.service),
          ),
      })),
      next:
        rows.length > take && last
          ? Buffer.from(`${last.openedAt.toISOString()}|${last.id}`).toString(
              'base64url',
            )
          : null,
    };
  }

  /** The services the list can filter by. */
  async services(): Promise<string[]> {
    const rows = await this.db.incident.groupBy({
      by: ['service'],
      orderBy: { service: 'asc' },
    });
    return rows.map(({ service }) => service);
  }

  async detail(id: string) {
    const incident = await this.db.incident.findUnique({
      where: { id },
      include: { audits: { orderBy: { id: 'asc' } } },
    });
    if (!incident) throw new RequestError(404, 'not_found');
    const { audits, ...fields } = incident;
    const { env, service } = incident;
    const findings = await this.latestFindings(id);
    const scan = await this.db.scan.findUnique({
      where: { env_service: { env, service } },
    });
    const lastEvent = await this.db.event.findFirst({
      where: { env, service },
      orderBy: { at: 'desc' },
      select: { at: true },
    });
    return {
      ...fields,
      evaluatedThrough: scan?.watermark ?? null,
      lastSampleAt: lastEvent?.at ?? null,
      suggestsClosing: await this.incidents.suggestsClosing(id),
      report: {
        mode: 'rules',
        items: findings.map(describe),
        unknown:
          scan && incident.state !== 'closed'
            ? await this.unknown({ env, service }, scan.watermark, findings)
            : [],
      },
      findings,
      history: audits.map(({ at, actor, action, detail }) => ({
        at,
        actor,
        action,
        detail: detail as Record<string, string | number | string[]>,
      })),
    };
  }

  async evidence(incidentId: string, eid: string) {
    // At most 18 digits, so it always fits the column.
    const row = /^\d{1,18}$/.test(eid)
      ? await this.db.evidence.findFirst({
          where: { id: BigInt(eid), finding: { incidentId } },
          include: { finding: true },
        })
      : null;
    if (!row) throw new RequestError(404, 'not_found');
    const { rule, resource, windowEnd } = row.finding;
    return { ...toEvidence(row), rule, resource, windowEnd };
  }

  async sources() {
    const now = this.clock().getTime();
    const rows = await this.db.source.findMany({
      omit: { tokenHash: true },
      orderBy: { id: 'asc' },
    });
    return rows.map(({ id, scopes, lastSeenAt, disabledAt }) => {
      const {
        env = '',
        services = [],
        kinds = [],
      } = scopes as unknown as Partial<Scope>;
      const age = now - (lastSeenAt?.getTime() ?? 0);
      const status = disabledAt
        ? 'disabled'
        : !kinds.some((kind) => REGULAR.includes(kind))
          ? 'irregular'
          : age > STALE_AFTER
            ? 'stale'
            : 'fresh';
      return { id, scope: { env, services, kinds }, lastSeenAt, status };
    });
  }

  /** How far detection has come for each service. */
  scans() {
    return this.db.scan.findMany({
      orderBy: [{ env: 'asc' }, { service: 'asc' }],
    });
  }

  /** The latest current finding for each problem, with how often it was seen. */
  private async latestFindings(incidentId: string) {
    const current = { incidentId, supersededAt: null };
    const problems = await this.db.finding.groupBy({
      by: ['rule', 'resource'],
      where: current,
      _count: true,
      _min: { windowEnd: true },
      orderBy: [{ rule: 'asc' }, { resource: 'asc' }],
    });
    return Promise.all(
      problems.map(async ({ rule, resource, _count, _min }) => {
        const latest = await this.db.finding.findFirstOrThrow({
          where: { ...current, rule, resource },
          orderBy: [{ windowEnd: 'desc' }, { id: 'desc' }],
          include: { evidence: { orderBy: { id: 'asc' } } },
        });
        return {
          rule: rule as Rule,
          resource,
          verdict: latest.verdict,
          severity: latest.severity,
          checkId: latest.checkId,
          ruleVersion: latest.ruleVersion,
          facts: latest.facts as unknown as Facts,
          windows: _count,
          firstWindowEnd: _min.windowEnd,
          windowEnd: latest.windowEnd,
          evidence: latest.evidence.map(toEvidence),
        };
      }),
    );
  }

  /** What cannot be judged in the last evaluated window, and why. */
  private async unknown(
    scope: { env: string; service: string },
    windowEnd: Date,
    findings: { rule: Rule; resource: string }[],
  ) {
    const { events } = await readEvents(
      this.db,
      scope,
      new Date(windowEnd.getTime() - 20 * MINUTE),
      windowEnd,
    );
    const mounts = events.flatMap((event) =>
      event.kind === 'disk' ? [event.data.mount] : [],
    );
    const reported = (rule: Rule) =>
      findings.filter((it) => it.rule === rule).map((it) => it.resource);
    const questions: Record<Rule, string[]> = {
      R1: [scope.service],
      R2: [scope.service],
      R3: reported('R3'),
      R4: [...new Set([...mounts, ...reported('R4')])].sort(),
      R5: [scope.service],
    };
    return (Object.keys(questions) as Rule[]).flatMap((rule) =>
      questions[rule].flatMap((resource) => {
        const question = [
          rule,
          resource,
          events,
          windowEnd,
          THRESHOLDS,
        ] as const;
        return verdict(...question) === 'unknown'
          ? [describeUnknown(rule, resource, completeness(...question))]
          : [];
      }),
    );
  }
}

export type IncidentList = Awaited<ReturnType<IncidentReader['list']>>;
export type IncidentDetail = Awaited<ReturnType<IncidentReader['detail']>>;
export type SourceStatus = Awaited<ReturnType<IncidentReader['sources']>>;
export type ScanStatus = Awaited<ReturnType<IncidentReader['scans']>>;
