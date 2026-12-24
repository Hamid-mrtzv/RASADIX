export type Filling =
  | { state: 'filling'; at: Date }
  /** Slower than anyone has to plan for. */
  | { state: 'far' }
  | { state: 'steady' }
  | { state: 'full' }
  | { state: 'unknown'; reason: 'old' | 'short' | 'unstable' };

export interface FreeSpace {
  at: Date;
  freePct: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Less data than this is no trend. */
const ENOUGH = 6 * HOUR;
/** Samples further apart than this do not belong to one trend. */
const GAP = 30 * MINUTE;
const FAR = 30 * DAY;
/** Changes below this share of the disk are no movement. */
const STILL = 0.2;

/** A straight line through the samples, and how well it fits: 1 is exactly. */
function line(samples: FreeSpace[]) {
  const from = samples[0]?.at.getTime() ?? 0;
  const points = samples.map(({ at, freePct }) => [
    at.getTime() - from,
    freePct,
  ]) as [number, number][];
  const mean = (index: 0 | 1) =>
    points.reduce((sum, point) => sum + point[index], 0) / points.length;
  const [x, y] = [mean(0), mean(1)];
  let [xx, xy, yy] = [0, 0, 0];
  for (const [a, b] of points) {
    xx += (a - x) ** 2;
    xy += (a - x) * (b - y);
    yy += (b - y) ** 2;
  }
  return { slope: xy / xx, fit: yy === 0 ? 1 : xy ** 2 / (xx * yy) };
}

/** When a disk is full if it goes on like in the last hours. Never a guess. */
export function timeToFull(all: FreeSpace[], now: Date): Filling {
  const samples = all.toSorted((a, b) => a.at.getTime() - b.at.getTime());
  const last = samples.at(-1);
  const unknown = (reason: 'old' | 'short' | 'unstable') =>
    ({ state: 'unknown', reason }) as const;
  if (!last || now.getTime() - last.at.getTime() > GAP) return unknown('old');
  if (last.freePct === 0) return { state: 'full' };
  const broken = samples.findLastIndex(
    ({ at }, i) =>
      i > 0 && at.getTime() - Number(samples[i - 1]?.at.getTime()) > GAP,
  );
  const run = samples.slice(Math.max(0, broken));
  const start = run[0]?.at.getTime() ?? 0;
  if (last.at.getTime() - start < ENOUGH) return unknown('short');

  const free = run.map(({ freePct }) => freePct);
  const { slope, fit } = line(run);
  const left = slope < 0 ? last.freePct / -slope : Number.POSITIVE_INFINITY;
  if (Math.max(...free) - Math.min(...free) <= STILL) {
    // On a disk that is almost full, even this little may be all there is.
    return left > FAR ? { state: 'steady' } : unknown('unstable');
  }
  if (fit < 0.9) return unknown('unstable');
  if (slope > 0) return { state: 'steady' };
  // One that slowed down or sped up on the way has no stable end.
  const part = (last.at.getTime() - start) / 4;
  const steady = [0, 1, 2, 3].every((index) => {
    const from = start + index * part;
    const some = run.filter(
      ({ at }) => at.getTime() >= from && at.getTime() <= from + part,
    );
    const share = line(some).slope / slope;
    return share > 0.5 && share < 2;
  });
  if (!steady) return unknown('unstable');
  if (left > FAR) return { state: 'far' };
  return { state: 'filling', at: new Date(last.at.getTime() + left) };
}
