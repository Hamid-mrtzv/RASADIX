import {
  completeness,
  type Facts,
  inOrder,
  isNotice,
  type Rule,
  THRESHOLDS,
  verdict,
} from '../detection/evaluate.js';
import { RequestError } from '../errors.js';
import type { Kind } from '../events/event.js';
import { readEvents } from '../events/history.js';
import { Rejections } from '../events/rejections.js';
import { type Item, startOfDay } from '../explanation/contract.js';
import type { ModelState } from '../explanation/model.js';
import type { Prisma, PrismaClient } from '../generated/prisma/client.js';
import type { Language } from '../language.js';
import { commandsFor } from '../reports/commands.js';
import { describe, describeCheck, describeUnknown } from '../reports/report.js';
import {
  CLUSTER,
  discovers,
  expected,
  NAME,
  type Scope,
  STALE_AFTER,
  sourcesOf,
} from '../sources/sources.js';
import { changesOf, logCodesOf } from './around.js';
import { disksOf } from './disks.js';
import { checkId, Incidents } from './incidents.js';
import { overview } from './overview.js';
import { trendsBehind } from './trends.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** Tehran is this far ahead of UTC, all year. */
const TEHRAN = 210 * MINUTE;
const PAGE = 25;
const STATES = ['open', 'acknowledged', 'closed'];
/**
 * A source that may send these and does not is stale. Domains are left out, because
 * a host may have none.
 */
const REGULAR: string[] = ['proxy', 'db', 'disk', 'state'] satisfies Kind[];
/** These describe a whole minute. */
const SAMPLES: string[] = [...REGULAR, 'route' satisfies Kind];
const HISTORY = 200;
/** Changes this long before an incident are shown beside it. */
const BEFORE = 60 * MINUTE;
const WAITING = { state: { in: ['queued', 'running'] } };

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
  const complete = Date.parse(at) + (SAMPLES.includes(kind) ? MINUTE : 0);
  // A collector looks once within the minute, so its sample may arrive before the end.
  const delaySeconds = Math.max(
    0,
    Math.round((Date.parse(receivedAt) - complete) / 1000),
  );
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
    (service && !NAME.test(service)) ||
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
    if (
      !NAME.test(id) ||
      !/^\d{4}-/.test(time) ||
      Number.isNaN(openedAt.getTime())
    ) {
      throw new RequestError(400, 'invalid_query');
    }
    where.OR = [{ openedAt: { lt: openedAt } }, { openedAt, id: { lt: id } }];
  }
  return { where, take };
}

interface Total {
  id: string;
  windows: number;
  rules: Rule[];
  critical: boolean;
  firstEvidenceAt: Date | null;
  lastEvidenceAt: Date | null;
}

/** The worst severity seen. Null when late data corrected every finding away. */
const summary = (total: Total | undefined) => ({
  severity: total ? (total.critical ? 'critical' : 'warning') : null,
  firstEvidenceAt: total?.firstEvidenceAt ?? null,
  lastEvidenceAt: total?.lastEvidenceAt ?? null,
  windows: total?.windows ?? 0,
  rules: total?.rules ?? [],
});

/** The latest current finding for each problem, with how often it was seen. */
export async function latestFindings(
  db: Prisma.TransactionClient,
  incidentId: string,
) {
  const problems = await db.$queryRaw<
    { id: bigint; windows: number; first: Date }[]
  >`
    SELECT DISTINCT ON (rule, resource) id,
      (count(*) OVER problem)::int AS windows,
      min(window_end) OVER problem AS first
    FROM finding
    WHERE incident_id = ${incidentId} AND superseded_at IS NULL
    WINDOW problem AS (PARTITION BY rule, resource)
    ORDER BY rule, resource, window_end DESC, id DESC`;
  const rows = await db.finding.findMany({
    where: { id: { in: problems.map(({ id }) => id) } },
    orderBy: [{ rule: 'asc' }, { resource: 'asc' }],
    include: { evidence: { orderBy: { id: 'asc' } } },
  });
  const byId = new Map(problems.map((problem) => [problem.id, problem]));
  return rows.sort(inOrder).map((row) => ({
    rule: row.rule as Rule,
    resource: row.resource,
    verdict: row.verdict,
    severity: row.severity,
    checkId: row.checkId,
    ruleVersion: row.ruleVersion,
    facts: row.facts as unknown as Facts,
    windows: byId.get(row.id)?.windows ?? 0,
    firstWindowEnd: byId.get(row.id)?.first ?? row.windowEnd,
    windowEnd: row.windowEnd,
    evidence: row.evidence.map(toEvidence),
  }));
}

/** Everything the pages and the API show. Nothing here writes. */
export class IncidentReader {
  private readonly incidents: Incidents;

  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
    private readonly modelState: ModelState,
    private readonly notifies = false,
    private readonly rejections = new Rejections(clock),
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
    const totals = await this.totals(page.map(({ id }) => id));
    const silent = await this.silentServices(
      page.filter(({ state }) => state !== 'closed'),
    );
    const last = page.at(-1);
    return {
      items: page.map((row) => ({
        id: row.id,
        service: row.service,
        env: row.env,
        state: row.state,
        version: row.version,
        openedAt: row.openedAt,
        ...summary(totals.get(row.id)),
        staleSource:
          row.state !== 'closed' && silent.has(`${row.env}/${row.service}`),
      })),
      next:
        rows.length > take && last
          ? Buffer.from(`${last.openedAt.toISOString()}|${last.id}`).toString(
              'base64url',
            )
          : null,
    };
  }

  /** What every service looks like now. */
  overview() {
    return overview(this.db, this.clock());
  }

  trends(incident: Parameters<typeof trendsBehind>[1]) {
    return trendsBehind(this.db, incident);
  }

  /**
   * How many incidents opened on each of the last 30 days in Tehran, from the first
   * one on. Before it there may be no records, and that is not a zero.
   */
  async days(query: Record<string, unknown>) {
    const { where } = parseQuery({ ...query, cursor: '' });
    const dayOf = (at: Date) => Math.floor((at.getTime() + TEHRAN) / DAY);
    const today = dayOf(this.clock());
    const rows = await this.db.incident.findMany({
      where: {
        ...where,
        openedAt: { gte: new Date((today - 29) * DAY - TEHRAN) },
      },
      orderBy: { openedAt: 'asc' },
      select: { openedAt: true },
    });
    const opened = Map.groupBy(rows, ({ openedAt }) => dayOf(openedAt));
    const [first] = opened.keys();
    if (first === undefined || opened.size < 2) return [];
    return Array.from({ length: today - first + 1 }, (_, index) => ({
      at: new Date((first + index) * DAY - TEHRAN),
      count: opened.get(first + index)?.length ?? 0,
    }));
  }

  /** The services the list can filter by. */
  async services(): Promise<string[]> {
    const rows = await this.db.incident.groupBy({
      by: ['service'],
      orderBy: { service: 'asc' },
    });
    return rows.map(({ service }) => service);
  }

  /** Counts only current findings. Evidence times come from the first and last window. */
  private async totals(ids: string[]) {
    const rows = await this.db.$queryRaw<Total[]>`
      WITH total AS (
        SELECT incident_id, count(DISTINCT window_end)::int AS windows,
          array_agg(DISTINCT rule) AS rules,
          bool_or(severity = 'critical') AS critical,
          min(window_end) AS first, max(window_end) AS last
        FROM finding
        WHERE superseded_at IS NULL AND incident_id = ANY(${ids})
        GROUP BY incident_id
      )
      SELECT incident_id AS id, windows, rules, critical,
        (SELECT min((e.snapshot_json->>'at')::timestamptz)
          FROM finding f JOIN evidence e ON e.finding_id = f.id
          WHERE f.incident_id = total.incident_id AND f.superseded_at IS NULL
            AND f.window_end = total.first) AS "firstEvidenceAt",
        (SELECT max((e.snapshot_json->>'at')::timestamptz)
          FROM finding f JOIN evidence e ON e.finding_id = f.id
          WHERE f.incident_id = total.incident_id AND f.superseded_at IS NULL
            AND f.window_end = total.last) AS "lastEvidenceAt"
      FROM total`;
    return new Map(rows.map((row) => [row.id, row]));
  }

  /**
   * Services whose minute samples stopped. A source may cover several services
   * and still report for one, so the events of each service count too.
   */
  private async silentServices(rows: { env: string; service: string }[]) {
    const sources = await this.sources();
    const seen = await this.arriving(rows.map(({ service }) => service));
    const silent = sources.flatMap(({ scope, missing }) => {
      const { env, services, kinds } = scope;
      // It names no services, so its own silence is all there is to see.
      if (discovers(scope)) {
        return missing.length
          ? rows
              .filter((row) => row.env === env)
              .map(({ service }) => `${env}/${service}`)
          : [];
      }
      return services
        .filter((service) =>
          kinds.some(
            (kind) =>
              REGULAR.includes(kind) && !seen.has(`${env}/${service}/${kind}`),
          ),
        )
        .map((service) => `${env}/${service}`);
    });
    return new Set(silent);
  }

  /**
   * The samples that still arrive, for each service, and for each source of it.
   * '*' asks for every service, and stands for any of them in the answer.
   */
  private async arriving(services: string[]) {
    const since = new Date(this.clock().getTime() - STALE_AFTER);
    const rows = await this.db.event.groupBy({
      by: ['sourceId', 'env', 'service', 'kind'],
      where: {
        ...(services.includes('*') ? {} : { service: { in: services } }),
        kind: { in: REGULAR },
        // Intake refuses events older than 30 minutes.
        at: { gte: new Date(since.getTime() - 30 * MINUTE) },
        receivedAt: { gte: since },
      },
    });
    return new Set(
      rows.flatMap(({ sourceId, env, service, kind }) => {
        const key = `${env}/${service}/${kind}`;
        return [key, `${sourceId}/${key}`, `${sourceId}/${env}/*/${kind}`];
      }),
    );
  }

  /** What the platform calls a service, null when nothing says so any more. */
  private async object(
    env: string,
    service: string,
    findings: { evidence: { data: unknown }[] }[],
  ) {
    const last = await this.db.event.findFirst({
      where: { env, service, kind: 'state' },
      orderBy: { at: 'desc' },
      select: { payload: true },
    });
    if (last) return Object(last.payload).object as string | undefined;
    // The evidence is kept longer than the events.
    const kept = findings
      .flatMap(({ evidence }) => evidence)
      .map(({ data }) => Object(data).object as string | undefined)
      .find(Boolean);
    const event = await this.db.event.findFirst({ where: { env, service } });
    return kept ?? (event && service !== CLUSTER ? undefined : null);
  }

  /** Reads again when a scan changed the result in between, so the parts agree. */
  async detail(id: string, language: Language = 'fa') {
    checkId(id);
    for (;;) {
      const detail = await this.readDetail(id, language);
      const { revision } = await this.db.incident.findUniqueOrThrow({
        where: { id },
        select: { revision: true },
      });
      if (revision === detail.revision) return detail;
    }
  }

  private async readDetail(id: string, language: Language) {
    const incident = await this.db.incident.findUnique({
      where: { id },
    });
    if (!incident) throw new RequestError(404, 'not_found');
    const audits = await this.db.audit.findMany({
      where: { incidentId: id },
      orderBy: { id: 'desc' },
      take: HISTORY + 1,
    });
    const { env, service } = incident;
    const findings = await latestFindings(this.db, id);
    const scan = await this.db.scan.findUnique({
      where: { env_service: { env, service } },
    });
    const lastEvent = await this.db.event.findFirst({
      where: { env, service },
      orderBy: { at: 'desc' },
      select: { at: true },
    });
    const deploy = await this.db.event.findFirst({
      where: {
        env,
        service,
        kind: 'deploy',
        at: { lte: incident.seenAt },
        payload: { path: ['status'], equals: 'success' },
      },
      orderBy: { at: 'desc' },
    });
    const object = await this.object(env, service, findings);
    const beside = await this.beside(incident, findings);
    const explanation = await this.explanation(id, incident.revision, language);
    return {
      ...incident,
      ...beside,
      ...summary((await this.totals([id])).get(id)),
      lastRelease: deploy && {
        release: String(Object(deploy.payload).release),
        at: deploy.at,
      },
      evaluatedThrough: scan?.watermark ?? null,
      lastSampleAt: lastEvent?.at ?? null,
      suggestsClosing: await this.incidents.suggestsClosing(id),
      report: {
        mode: explanation?.state === 'accepted' ? 'model' : 'rules',
        items: findings.map((finding) => ({
          ...describe(finding, language),
          commands: commandsFor(finding, service, object, language),
        })),
        unknown:
          scan && incident.state !== 'closed'
            ? await this.unknown(
                { env, service },
                scan.watermark,
                findings,
                language,
              )
            : [],
        explanation,
      },
      findings,
      historyCut: audits.length > HISTORY,
      history: audits
        .slice(0, HISTORY)
        .reverse()
        .map(({ at, actor, action, detail }) => ({
          at,
          actor,
          action,
          detail: detail as Record<string, string | number | string[]>,
        })),
    };
  }

  /**
   * What an operator wants to know next to the findings. It is context: no rule uses it
   * and no model gets it.
   */
  private async beside(
    incident: { env: string; service: string; openedAt: Date; seenAt: Date },
    findings: { rule: Rule }[],
  ) {
    const { env, service, openedAt, seenAt } = incident;
    const span = [new Date(openedAt.getTime() - BEFORE), seenAt] as const;
    const scope = { env, service };
    const broken = findings.some((it) => !isNotice(it));
    return {
      changes: broken ? await changesOf(this.db, scope, ...span) : null,
      logCodes: broken ? await logCodesOf(this.db, scope, ...span) : [],
      disks: findings.some(({ rule }) => rule === 'R4')
        ? await disksOf(this.db, this.clock(), scope)
        : null,
    };
  }

  /** Kept apart from the facts. Switching the model off hides it at once. */
  private async explanation(
    incidentId: string,
    revision: number,
    language: Language,
  ) {
    if (!this.modelState.name) return null;
    const row = await this.db.explanation.findFirst({
      where: { incidentId },
      orderBy: { revision: 'desc' },
    });
    if (!row) return null;
    // A corrected result is not asked about again, and the old answer is void.
    if (row.revision !== revision) {
      return { state: 'fallback', reason: 'stale', model: null, items: [] };
    }
    const { state, reason, model, items } = row;
    return {
      state,
      reason,
      model,
      items: ((items ?? []) as unknown as Item[]).map(
        ({ rule, check, evidence }) => ({
          ...describeCheck(rule, check, language),
          evidence,
        }),
      ),
    };
  }

  /** Everything about the system itself, for the sources page and for scripts. */
  async status() {
    return {
      at: this.clock(),
      sources: await this.sources(),
      silences: await this.db.silence.findMany({
        // The one that still lasts comes first, however old it is.
        orderBy: [
          { endedAt: { sort: 'desc', nulls: 'first' } },
          { id: 'desc' },
        ],
        take: 10,
        select: { sourceId: true, startedAt: true, endedAt: true },
      }),
      scans: await this.scans(),
      rejected: {
        since: this.rejections.since,
        items: this.rejections.list(),
      },
      notifications: await this.notifications(),
      model: await this.model(),
    };
  }

  private async notifications() {
    const [waiting, failed, problems] = await Promise.all([
      this.db.notification.aggregate({
        where: WAITING,
        _count: true,
        _min: { createdAt: true },
      }),
      this.db.notification.count({ where: { state: 'failed' } }),
      this.db.notification.findMany({
        where: { error: { not: null }, state: { in: ['queued', 'failed'] } },
        orderBy: { id: 'desc' },
        take: 10,
        select: { incidentId: true, state: true, attempts: true, error: true },
      }),
    ]);
    return {
      on: this.notifies,
      waiting: waiting._count,
      oldest: waiting._min.createdAt,
      failed,
      problems,
    };
  }

  /** Whether the model is on, what waits for it and how much of the day is left. */
  private async model() {
    const [waiting, usedToday, last] = await Promise.all([
      this.db.explanation.aggregate({
        where: WAITING,
        _count: true,
        _min: { createdAt: true },
      }),
      this.db.explanation.count({
        where: { reservedAt: { gte: startOfDay(this.clock()) } },
      }),
      this.db.explanation.findFirst({
        where: { finishedAt: { not: null } },
        orderBy: { finishedAt: 'desc' },
        select: { state: true, reason: true, finishedAt: true },
      }),
    ]);
    return {
      ...this.modelState,
      waiting: waiting._count,
      oldest: waiting._min.createdAt,
      usedToday,
      last,
    };
  }

  async evidence(incidentId: string, eid: string) {
    checkId(incidentId);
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
    const rows = await this.db.source.findMany({
      omit: { tokenHash: true },
      orderBy: { id: 'asc' },
    });
    const seen = await this.arriving(
      rows.flatMap(
        ({ scopes }) => (scopes as unknown as Partial<Scope>).services ?? [],
      ),
    );
    return rows.map(({ id, scopes, lastSeenAt, disabledAt }) => {
      const {
        env = '',
        services = [],
        kinds = [],
      } = scopes as unknown as Partial<Scope>;
      const missing = disabledAt
        ? []
        : services.flatMap((service) =>
            expected({ services, kinds })
              .filter(
                (kind) =>
                  REGULAR.includes(kind) &&
                  !seen.has(`${id}/${env}/${service}/${kind}`),
              )
              .map((kind) => ({ service, kind })),
          );
      const status = disabledAt
        ? 'disabled'
        : !kinds.some((kind) => REGULAR.includes(kind))
          ? 'irregular'
          : missing.length
            ? 'stale'
            : 'fresh';
      const scope = { env, services, kinds };
      return { id, scope, lastSeenAt, status, missing };
    });
  }

  /** How far detection has come for each service. */
  scans() {
    return this.db.scan.findMany({
      orderBy: [{ env: 'asc' }, { service: 'asc' }],
    });
  }

  /** What cannot be judged in the last evaluated window, and why. */
  private async unknown(
    scope: { env: string; service: string },
    windowEnd: Date,
    findings: { rule: Rule; resource: string }[],
    language: Language,
  ) {
    const { events } = await readEvents(
      this.db,
      scope,
      new Date(windowEnd.getTime() - 20 * MINUTE),
      windowEnd,
    );
    const sources: Partial<Record<Kind, string[]>> = {};
    for (const { id, kinds, disabled } of await sourcesOf(this.db, scope)) {
      for (const kind of disabled ? [] : (kinds as Kind[])) {
        sources[kind] = [...(sources[kind] ?? []), id];
      }
    }
    const mounts = events.flatMap((event) =>
      event.kind === 'disk' ? [event.data.mount] : [],
    );
    const domains = events.flatMap((event) =>
      event.kind === 'route' ? [event.data.route] : [],
    );
    const watched = events.some(({ kind }) => kind === 'state');
    const reported = (rule: Rule) =>
      findings.filter((it) => it.rule === rule).map((it) => it.resource);
    const questions: Record<Rule, string[]> = {
      R1: [scope.service],
      R2: [scope.service],
      R3: reported('R3'),
      R4: [...new Set([...mounts, ...reported('R4')])].sort(),
      R5: [scope.service],
      // Asked only of what a collector watches, or of what was already found.
      R6: watched ? [scope.service] : reported('R6'),
      R7: watched ? [scope.service] : reported('R7'),
      R8: reported('R8'),
      R9: [...new Set([...domains, ...reported('R9')])].sort(),
      R10: reported('R10'),
      R11: reported('R11'),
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
          ? [
              describeUnknown(
                rule,
                resource,
                completeness(...question),
                sources,
                language,
              ),
            ]
          : [];
      }),
    );
  }
}

export type IncidentList = Awaited<ReturnType<IncidentReader['list']>>;
export type IncidentDetail = Awaited<ReturnType<IncidentReader['detail']>>;
export type Status = Awaited<ReturnType<IncidentReader['status']>>;
