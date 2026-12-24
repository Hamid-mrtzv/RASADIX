import { type Rule, THRESHOLDS } from '../detection/evaluate.js';
import { backupsOf, view } from '../detection/rules.js';
import {
  type ServiceStatus,
  STATES,
  serviceStatus,
} from '../detection/status.js';
import type { Event } from '../events/event.js';
import { lastBackups, lastWindowEnd, toEvent } from '../events/history.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { collectors } from '../sources/sources.js';
import { disksOf } from './disks.js';
import { trendsOf } from './trends.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

interface Row {
  env: string;
  service: string;
  state: ServiceStatus['state'];
  /** Why it is unknown. */
  reason: ServiceStatus['reason'] | 'source_silent' | 'removed';
  /** Why it is broken. */
  rules: Rule[];
  /** What needs attention although the service works. */
  notices: Rule[];
  incidentId: string | null;
  ready: number | null;
  desired: number | null;
  lastSampleAt: Date | null;
}

const keyOf = ({ env, service }: { env: string; service: string }) =>
  `${env}/${service}`;

/**
 * The last state of each service, whoever sent it. It steps from one service to
 * the next in the index. Grouping would read the whole table for every view.
 */
const lastStates = (db: PrismaClient, before: Date) =>
  db.$queryRaw<{ env: string; service: string; at: Date; sourceId: string }[]>`
    WITH RECURSIVE scope AS (
      (SELECT env, service FROM event ORDER BY env, service LIMIT 1)
      UNION ALL
      SELECT following.env, following.service
      FROM scope CROSS JOIN LATERAL (
        SELECT env, service FROM event
        WHERE (env, service) > (scope.env, scope.service)
        ORDER BY env, service LIMIT 1) following)
    SELECT scope.env, scope.service, latest.at, latest.source_id AS "sourceId"
    FROM scope CROSS JOIN LATERAL (
      SELECT at, source_id FROM event
      WHERE env = scope.env AND service = scope.service
        AND kind = 'state' AND at < ${before}
      ORDER BY at DESC LIMIT 1) latest`;

/**
 * What every service looks like now, read from the events themselves. So it is
 * the same whether or not detection runs, and nothing old is shown as current.
 */
export async function overview(db: PrismaClient, now: Date) {
  const windowEnd = lastWindowEnd(now);
  const since = (span: number) => ({
    gte: new Date(windowEnd.getTime() - span),
    lt: windowEnd,
  });
  const [sources, known, reporting, recent, incidents, runs, disks] =
    await Promise.all([
      collectors(db, now),
      lastStates(db, windowEnd),
      db.event.groupBy({
        by: ['env', 'service'],
        where: { at: since(HOUR), kind: { not: 'backup' } },
      }),
      // The rules that make a service broken look back six minutes at most.
      db.event.findMany({
        where: { at: since(6 * MINUTE) },
        orderBy: { at: 'asc' },
      }),
      db.incident.findMany({
        where: { state: { not: 'closed' } },
        select: { id: true, env: true, service: true },
      }),
      lastBackups(db, windowEnd),
      disksOf(db, now),
    ]);

  const seen = new Map(sources.map(({ id, lastSeenAt }) => [id, lastSeenAt]));
  const reports = new Set(
    recent
      .filter(({ at }) => at >= since(3 * MINUTE).gte)
      .map(({ sourceId }) => sourceId),
  );
  // A service that is gone for a day leaves the page. It is counted in the time
  // of its source, so a silent source removes nothing.
  const states = known.filter(({ sourceId, at }) => {
    const until = seen.get(sourceId);
    return !until || until.getTime() - at.getTime() <= DAY;
  });
  const last = new Map(states.map((it) => [keyOf(it), it]));
  const events = Map.groupBy(recent, keyOf);
  const backups = Map.groupBy(runs, keyOf);
  const active = new Map(incidents.map((it) => [keyOf(it), it.id]));

  const services: Row[] = [];
  const unwatched: { env: string; service: string }[] = [];
  const scopes = new Map(
    [...states, ...reporting].map((it) => [keyOf(it), it]),
  );
  for (const [key, { env, service }] of scopes) {
    const own = (events.get(key) ?? []).map(toEvent);
    const { state, reason, findings, notices } = serviceStatus(
      // Those of the last minutes are in both, and count once.
      [...own, ...(backups.get(key) ?? []).map(toEvent)],
      windowEnd,
      THRESHOLDS,
    );
    const sample = last.get(key);
    if (!sample && state !== 'broken') {
      unwatched.push({ env, service });
      continue;
    }
    const silence =
      sample && reports.has(sample.sourceId) ? 'removed' : 'source_silent';
    const counts = own.findLast((event) => event.kind === 'state')?.data;
    services.push({
      env,
      service,
      state,
      reason: reason === 'no_samples' ? silence : reason,
      rules: [...new Set(findings.map(({ rule }) => rule))],
      notices: [...new Set(notices.map(({ rule }) => rule))],
      incidentId: active.get(key) ?? null,
      ready: counts?.ready ?? null,
      desired: counts?.desired ?? null,
      lastSampleAt: sample?.at ?? null,
    });
  }
  const order = (row: Row) => `${STATES.indexOf(row.state)}/${keyOf(row)}`;
  services.sort((a, b) => (order(a) < order(b) ? -1 : 1));
  unwatched.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
  const databases = databasesOf(recent.map(toEvent));
  const measured = new Map(disks.mounts.map((it) => [keyOf(it), it]));
  const trends = await Promise.all([
    ...databases.map((it) =>
      trendsOf(db, it, 'db', new Date(now.getTime() - 6 * HOUR), now),
    ),
    ...[...measured.values()].map((it) =>
      trendsOf(db, it, 'disk', new Date(now.getTime() - 12 * HOUR), now),
    ),
  ]);
  return {
    ...{ at: now, windowEnd, collectors: sources, services, unwatched, disks },
    trends: trends.flat(),
    certificates: certificatesOf(recent.map(toEvent)),
    databases,
    backups: [...backups.values()]
      .flatMap((rows) =>
        backupsOf(view(rows.map(toEvent), windowEnd, THRESHOLDS)).map(
          ({ backup, state, lastSuccessAt, lastFailureAt, dueAt }) => ({
            ...{ env: rows[0]?.env ?? '', service: rows[0]?.service ?? '' },
            ...{ backup, state, lastSuccessAt, lastFailureAt, dueAt },
          }),
        ),
      )
      .filter(({ state }) => state !== 'retired')
      .sort((a, b) => (a.dueAt < b.dueAt ? -1 : 1)),
  };
}

/** What the last check of each domain said about its certificate, the next end first. */
function certificatesOf(events: Event[]) {
  const last = new Map(
    events.flatMap((event) =>
      event.kind === 'route' && event.data.cert
        ? [[`${keyOf(event)}/${event.data.route}`, event] as const]
        : [],
    ),
  );
  return [...last.values()]
    .map(({ env, service, at, data: { route, cert, certTo = null } }) => ({
      ...{ env, service, at, route, cert, until: certTo },
    }))
    .sort((a, b) => ((a.until ?? '') < (b.until ?? '') ? -1 : 1));
}

/** The last connection counts of each database. */
function databasesOf(events: Event[]) {
  const last = new Map(
    events.flatMap((event) =>
      event.kind === 'db' ? [[keyOf(event), event] as const] : [],
    ),
  );
  return [...last]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([, { env, service, at, data }]) => ({
      ...{ env, service, at: new Date(at), ...data },
    }));
}

export type Overview = Awaited<ReturnType<typeof overview>>;
