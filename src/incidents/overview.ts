import { type Rule, THRESHOLDS } from '../detection/evaluate.js';
import {
  type ServiceStatus,
  STATES,
  serviceStatus,
} from '../detection/status.js';
import { lastWindowEnd, toEvent } from '../events/history.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { collectors } from '../sources/sources.js';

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
  incidentId: string | null;
  ready: number | null;
  desired: number | null;
  lastSampleAt: Date | null;
}

const keyOf = ({ env, service }: { env: string; service: string }) =>
  `${env}/${service}`;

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
  const [sources, known, reporting, recent, incidents] = await Promise.all([
    collectors(db, now),
    db.event.groupBy({
      by: ['sourceId', 'env', 'service'],
      where: { kind: 'state', at: { lt: windowEnd } },
      _max: { at: true },
    }),
    db.event.groupBy({ by: ['env', 'service'], where: { at: since(HOUR) } }),
    // The rules that make a service broken look back five minutes.
    db.event.findMany({
      where: { at: since(5 * MINUTE) },
      orderBy: { at: 'asc' },
    }),
    db.incident.findMany({
      where: { state: { not: 'closed' } },
      select: { id: true, env: true, service: true },
    }),
  ]);

  const seen = new Map(sources.map(({ id, lastSeenAt }) => [id, lastSeenAt]));
  const reports = new Set(
    recent
      .filter(({ at }) => at >= since(3 * MINUTE).gte)
      .map(({ sourceId }) => sourceId),
  );
  /** The last state of each service, whoever sent it. */
  const last = new Map<string, { at: Date; sourceId: string }>();
  for (const { sourceId, _max, ...scope } of known) {
    const { at } = _max;
    const other = last.get(keyOf(scope));
    if (at && (!other || other.at < at))
      last.set(keyOf(scope), { at, sourceId });
  }
  const events = Map.groupBy(recent, keyOf);
  const active = new Map(incidents.map((it) => [keyOf(it), it.id]));

  const services: Row[] = [];
  const unwatched: { env: string; service: string }[] = [];
  const scopes = new Map([...known, ...reporting].map((it) => [keyOf(it), it]));
  for (const [key, { env, service }] of scopes) {
    const own = (events.get(key) ?? []).map(toEvent);
    const { state, reason, findings } = serviceStatus(
      own,
      windowEnd,
      THRESHOLDS,
    );
    const sample = last.get(key);
    if (!sample && state !== 'broken') {
      unwatched.push({ env, service });
      continue;
    }
    // Counted in the time of its source, so a silent source removes nothing.
    const until = sample && seen.get(sample.sourceId);
    if (sample && until && until.getTime() - sample.at.getTime() > DAY)
      continue;
    const silence =
      sample && reports.has(sample.sourceId) ? 'removed' : 'source_silent';
    const counts = own.findLast((event) => event.kind === 'state')?.data;
    services.push({
      env,
      service,
      state,
      reason: reason === 'no_samples' ? silence : reason,
      rules: [...new Set(findings.map(({ rule }) => rule))],
      incidentId: active.get(key) ?? null,
      ready: counts?.ready ?? null,
      desired: counts?.desired ?? null,
      lastSampleAt: sample?.at ?? null,
    });
  }
  const order = (row: Row) => `${STATES.indexOf(row.state)}/${keyOf(row)}`;
  services.sort((a, b) => (order(a) < order(b) ? -1 : 1));
  unwatched.sort((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));
  return { at: now, windowEnd, collectors: sources, services, unwatched };
}

export type Overview = Awaited<ReturnType<typeof overview>>;
