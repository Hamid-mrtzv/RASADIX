import type { Event } from '../src/events/event.js';
import { stableId, type Target } from './target.js';

/**
 * Summarizes one minute of a Traefik JSON access log, one event per target.
 *
 * Traefik writes OriginStatus 502 or 504 itself when no backend answers, so the
 * status alone cannot tell a dead backend from an app that returned 502. Only a
 * real answer carries response headers. Traefik must therefore run with
 * accesslog.fields.headers.names.Date=keep
 *
 * `routers` maps Traefik router names; requests to other routers are ignored.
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

  for (const [index, line] of log.split('\n').entries()) {
    if (!line.trim()) continue;
    const entry = parse(line, index + 1);
    if (String(entry.StartUTC).slice(0, 16) !== minute.slice(0, 16)) continue;
    const router = String(entry.RouterName);
    const target = Object.hasOwn(routers, router) && routers[router];
    if (!target) continue;

    const status = Number(entry.DownstreamStatus);
    const originStatus = Number(entry.OriginStatus ?? 0);
    const originAnswered = entry.origin_Date !== undefined;
    if (originStatus >= 200 && originStatus < 400 && !originAnswered) {
      throw new Error(
        'Cannot tell whether the origin answered: run Traefik with accesslog.fields.headers.names.Date=keep',
      );
    }
    // Redirects, logins and rate limits answered by Traefik on purpose.
    if (originStatus === 0 && status < 500) continue;

    const data = events.get(`${target.env}/${target.service}`)?.data;
    if (!data) continue;
    data.total += 1;
    if (status < 500) continue;
    data.errors += 1;
    if (originAnswered && originStatus >= 500) data.upstream5xx += 1;
    if (!originAnswered && [502, 503, 504].includes(status)) {
      data.gatewayNoOrigin += 1;
    }
  }
  return [...events.values()];
}

// JSON.parse quotes its input in errors, and log lines hold user data.
function parse(line: string, number: number): Record<string, unknown> {
  try {
    return Object(JSON.parse(line));
  } catch {
    throw new Error(`Traefik log line ${number} is not JSON`);
  }
}
