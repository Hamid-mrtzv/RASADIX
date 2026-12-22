import type { Event } from '../src/events/event.js';
import { stableId, type Target } from './target.js';

const NEEDS_DATE =
  'cannot tell whether the origin answered: run Traefik with accesslog.fields.headers.names.Date=keep';

// Statuses Traefik writes itself when a client leaves or no backend answers.
const TRAEFIK_STATUSES = [499, 500, 502, 504];

/**
 * Summarizes one minute of a Traefik JSON access log, one event per target.
 * `routers` maps Traefik router names; requests to other routers are ignored.
 *
 * Traefik writes OriginStatus 502 or 504 itself when no backend answers, so the
 * status alone cannot tell a dead backend from an app that returned 502. Only a
 * real answer carries response headers. Traefik must therefore run with
 * accesslog.fields.headers.names.Date=keep, and `log` should reach back far
 * enough to hold one answered request. Without that proof this throws.
 *
 * The caller must know the log covers the whole minute: an empty log reads as no
 * traffic. Call once per minute, after slow requests had time to finish, because
 * a later summary with other counts has the same ID and is refused as a conflict.
 *
 * An open circuit breaker or a failing auth service also logs 503 without an
 * origin, and counts as gatewayNoOrigin. The log does not tell them apart.
 */
export function summarizeTraefik(
  log: string,
  minute: string,
  routers: Record<string, Target>,
): Event[] {
  const events = new Map<string, Event & { kind: 'proxy' }>();
  for (const { service, env } of Object.values(routers)) {
    events.set(`${env}/${service}`, {
      v: 1,
      id: stableId('px', env, service, minute),
      kind: 'proxy',
      service,
      env,
      at: minute,
      data: { total: 0, errors: 0, upstream5xx: 0, gatewayNoOrigin: 0 },
    });
  }

  let headerSeen = false;
  let headerNeeded = false;
  for (const [index, line] of log.split('\n').entries()) {
    if (!line.trim()) continue;
    // Never quote the line itself: it holds user data.
    const refuse = (reason: string) =>
      new Error(`Traefik log line ${index + 1} ${reason}`);

    const entry = parse(line);
    if (!entry) throw refuse('is not a JSON object');
    const { StartUTC, RouterName, OriginStatus, DownstreamStatus } = entry;
    const originAnswered = entry.origin_Date !== undefined;
    headerSeen ||= originAnswered;

    if (typeof StartUTC !== 'string') throw refuse('has no StartUTC');
    if (StartUTC.slice(0, 16) !== minute.slice(0, 16)) continue;
    if (typeof OriginStatus !== 'number') throw refuse('has no OriginStatus');
    if (typeof DownstreamStatus !== 'number') {
      throw refuse('has no DownstreamStatus');
    }
    // Requests that matched no router have no name, and reach no origin.
    if (typeof RouterName !== 'string') {
      if (OriginStatus !== 0) throw refuse('has no RouterName');
      continue;
    }
    const target = Object.hasOwn(routers, RouterName) && routers[RouterName];
    if (!target) continue;

    if (!originAnswered && OriginStatus >= 200) {
      if (!TRAEFIK_STATUSES.includes(OriginStatus)) throw refuse(NEEDS_DATE);
      headerNeeded = true;
    }
    // Redirects, logins and rate limits answered by Traefik on purpose.
    if (OriginStatus === 0 && DownstreamStatus < 500) continue;

    const data = events.get(`${target.env}/${target.service}`)?.data;
    if (!data) continue;
    data.total += 1;
    if (DownstreamStatus < 500) continue;
    data.errors += 1;
    if (originAnswered && OriginStatus >= 500) data.upstream5xx += 1;
    if (!originAnswered && [502, 503, 504].includes(DownstreamStatus)) {
      data.gatewayNoOrigin += 1;
    }
  }
  if (headerNeeded && !headerSeen) {
    throw new Error(`Traefik log ${NEEDS_DATE}`);
  }
  return [...events.values()];
}

function parse(line: string): Record<string, unknown> | null {
  try {
    const value = JSON.parse(line);
    return typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}
