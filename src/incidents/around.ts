import type { LogCode } from '../events/event.js';
import type { PrismaClient } from '../generated/prisma/client.js';

interface Scope {
  env: string;
  service: string;
}

/** A version by the name its owner gave it, or by the start of its hash. */
interface Version {
  image: string;
  tag: string | null;
}

export type Change = { at: Date } & (
  | { type: 'image'; before: Date; from: Version; to: Version }
  | { type: 'count'; before: Date; from: number; to: number }
  | {
      type: 'stops';
      workload: string;
      exitCode: number;
      /** Null when nobody knows whether somebody asked for it. */
      planned: boolean | null;
      count: number;
      last: Date;
    }
  | { type: 'deploy'; release: string; success: boolean }
);

/** More than these do not explain more. */
const MOST = 30;

/**
 * What changed in a service in [from, to), the oldest first. Being close in time does
 * not make any of it the cause.
 */
export async function changesOf(
  db: PrismaClient,
  { env, service }: Scope,
  from: Date,
  to: Date,
) {
  const [states, stops, deploys, [known]] = await Promise.all([
    // Each sample beside the one before it, from the same source.
    db.$queryRaw<
      {
        at: Date;
        before: Date;
        countBefore: Date;
        image: string | null;
        oldImage: string | null;
        tag: string | null;
        oldTag: string | null;
        desired: number | null;
        oldDesired: number | null;
      }[]
    >`
      WITH sample AS (
        SELECT at, source_id, payload_json->>'image' AS image,
          payload_json->>'tag' AS tag,
          (payload_json->>'desired')::int AS desired
        FROM event
        WHERE env = ${env} AND service = ${service} AND kind = 'state'
          AND at >= ${from} AND at < ${to}
      ), pair AS (
        -- Either may be unknown for a while, so each has its own samples to compare.
        SELECT at, image, tag, desired, lag(at) OVER version AS before,
          lag(image) OVER version AS "oldImage", lag(tag) OVER version AS "oldTag",
          lag(at) OVER number AS "countBefore", lag(desired) OVER number AS "oldDesired"
        FROM sample
        WINDOW version AS (PARTITION BY source_id, image IS NULL ORDER BY at),
          number AS (PARTITION BY source_id, desired IS NULL ORDER BY at)
      )
      SELECT * FROM pair
      WHERE image <> "oldImage" OR desired <> "oldDesired"
      ORDER BY at LIMIT ${MOST + 1}`,
    db.$queryRaw<
      {
        workload: string;
        exitCode: number;
        planned: boolean | null;
        count: number;
        at: Date;
        last: Date;
      }[]
    >`
      SELECT payload_json->>'workload' AS workload,
        (payload_json->>'exitCode')::int AS "exitCode",
        (payload_json->>'planned')::boolean AS planned,
        count(*)::int AS count, min(at) AS at, max(at) AS last
      FROM event
      WHERE env = ${env} AND service = ${service} AND kind = 'exit'
        AND at >= ${from} AND at < ${to}
      GROUP BY 1, 2, 3 ORDER BY min(at) LIMIT ${MOST + 1}`,
    db.event.findMany({
      where: { env, service, kind: 'deploy', at: { gte: from, lt: to } },
      orderBy: { at: 'asc' },
      take: MOST + 1,
    }),
    db.$queryRaw<{ version: Date | null; count: Date | null }[]>`
      SELECT min(at) FILTER (WHERE payload_json->>'image' IS NOT NULL) AS version,
        min(at) FILTER (WHERE payload_json->>'desired' IS NOT NULL) AS count
      FROM event
      WHERE env = ${env} AND service = ${service} AND kind = 'state'
        AND at >= ${from} AND at < ${to}`,
  ]);
  const changes: Change[] = [
    ...states.flatMap((it): Change[] => {
      const { at, before, countBefore, image, oldImage, desired, oldDesired } =
        it;
      const found: Change[] = [];
      if (image && oldImage && image !== oldImage) {
        const old = { image: oldImage, tag: it.oldTag };
        const now = { image, tag: it.tag };
        found.push({ type: 'image', at, before, from: old, to: now });
      }
      if (desired !== null && oldDesired !== null && desired !== oldDesired) {
        found.push({
          type: 'count',
          at,
          before: countBefore,
          from: oldDesired,
          to: desired,
        });
      }
      return found;
    }),
    ...stops.map((it): Change => ({ type: 'stops', ...it })),
    ...deploys.map(({ at, payload }): Change => {
      const { release, status } = Object(payload);
      return { type: 'deploy', at, release, success: status === 'success' };
    }),
  ].sort((a, b) => a.at.getTime() - b.at.getTime());
  return {
    from,
    to,
    /** From when on each is known. Before it, a change would not be seen. */
    knownFrom: known ?? { version: null, count: null },
    items: changes.slice(0, MOST),
    cut: changes.length > MOST,
  };
}

/** The known errors in the logs of a service. No code does not mean a clean log. */
export const logCodesOf = (
  db: PrismaClient,
  { env, service }: Scope,
  from: Date,
  to: Date,
) =>
  db.$queryRaw<{ code: LogCode; count: number; first: Date; last: Date }[]>`
    SELECT payload_json->>'code' AS code,
      sum((payload_json->>'count')::bigint)::float8 AS count,
      min(at) AS first, max(at) AS last
    FROM event
    WHERE env = ${env} AND service = ${service} AND kind = 'log'
      AND at >= ${from} AND at < ${to}
    GROUP BY 1 ORDER BY 2 DESC, 1`;
