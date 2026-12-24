import { type Finding, THRESHOLDS } from '../detection/evaluate.js';
import { Prisma, type PrismaClient } from '../generated/prisma/client.js';

const MINUTE = 60_000;
/** More points than this do not show more on a page. */
const POINTS = 120;

/** What is drawn, always as a percentage, so each chart has the same axis. */
const DRAWN = {
  // Of several samples in one step the worst is drawn, so no peak is lost.
  db: {
    value: Prisma.sql`max(100 * (payload_json->>'used')::float8
      / nullif((payload_json->>'capacity')::float8, 0))`,
    gap: MINUTE,
    limit: THRESHOLDS.usedPct,
  },
  disk: {
    value: Prisma.sql`min((payload_json->>'freePct')::float8)`,
    // A disk is measured less often.
    gap: 30 * MINUTE,
    limit: THRESHOLDS.freePct,
  },
  // No rule compares this share with one number, so it has no limit to draw.
  proxy: {
    value: Prisma.sql`100 * sum((payload_json->>'errors')::float8)
      / nullif(sum((payload_json->>'total')::float8), 0)`,
    gap: MINUTE,
    limit: null,
  },
};
type Drawn = keyof typeof DRAWN;

export interface Trend {
  env: string;
  service: string;
  kind: Drawn;
  mount: string | null;
  from: Date;
  to: Date;
  limit: number | null;
  /** Null where samples are missing or nothing was asked. It is never a zero. */
  points: { at: Date; value: number | null }[];
}

/** How a value went in [from, to). One line for a service, or for each of its disks. */
export async function trendsOf(
  db: PrismaClient,
  { env, service }: { env: string; service: string },
  kind: Drawn,
  from: Date,
  to: Date,
): Promise<Trend[]> {
  const { value, gap, limit } = DRAWN[kind];
  const span = to.getTime() - from.getTime();
  const step = Math.max(1, Math.ceil(span / MINUTE / POINTS)) * MINUTE;
  const rows = await db.$queryRaw<
    { mount: string | null; slot: number; value: number | null }[]
  >`
    SELECT payload_json->>'mount' AS mount,
      floor(extract(epoch FROM at) * 1000 / ${step}::float8)::float8 AS slot,
      ${value} AS value
    FROM event
    WHERE env = ${env} AND service = ${service} AND kind = ${kind}
      AND at >= ${from} AND at < ${to}
    GROUP BY 1, 2 ORDER BY 1, 2`;
  return [...Map.groupBy(rows, ({ mount }) => mount)].flatMap(
    ([mount, samples]) => {
      const points: Trend['points'] = [];
      let last = Number.NaN;
      for (const { slot, value } of samples) {
        const at = slot * step;
        if (at - last > Math.max(gap, step)) {
          points.push({ at: new Date(last + step), value: null });
        }
        points.push({ at: new Date(at), value });
        last = at;
      }
      // One value is a number, not a trend.
      const known = points.filter((point) => point.value !== null).length;
      return known > 1
        ? [{ env, service, kind, mount, from, to, limit, points }]
        : [];
    },
  );
}

const CAUSES: Partial<Record<Finding['rule'], Drawn>> = {
  R1: 'db',
  R2: 'proxy',
  R4: 'disk',
  R5: 'proxy',
};

/** The values behind the findings of an incident, from an hour before it opened. */
export async function trendsBehind(
  db: PrismaClient,
  incident: {
    env: string;
    service: string;
    openedAt: Date;
    seenAt: Date;
    findings: Pick<Finding, 'rule' | 'resource'>[];
  },
) {
  const { openedAt, seenAt, findings } = incident;
  const from = new Date(openedAt.getTime() - 60 * MINUTE);
  const kinds = new Set(findings.flatMap(({ rule }) => CAUSES[rule] ?? []));
  const found = await Promise.all(
    [...kinds].map((kind) => trendsOf(db, incident, kind, from, seenAt)),
  );
  // Only the disks that a finding is about.
  const named = ({ mount }: Trend) =>
    mount === null ||
    findings.some((it) => it.rule === 'R4' && it.resource === mount);
  return found.flat().filter(named);
}
