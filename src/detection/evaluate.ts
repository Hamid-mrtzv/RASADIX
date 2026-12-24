import type { Event } from '../events/event.js';
import {
  backupMissing,
  certificateEnding,
  connectionPressure,
  currentTraffic,
  diskSpace,
  domainDown,
  errorsAfterRelease,
  GAPS,
  type Gap,
  noOriginAnswer,
  outOfMemory,
  repeatedExits,
  type Settled,
  type Signal,
  serviceDown,
  serviceNotReady,
  type Thresholds,
  view,
} from './rules.js';

export {
  type Facts,
  type Gap,
  type Settled,
  THRESHOLDS,
  type Thresholds,
} from './rules.js';

// In display order. The check is the first step contracts/checks.json allows.
const RULES = {
  R1: { find: connectionPressure, verdict: 'strong', checkId: 'DB_CAPACITY' },
  R2: { find: noOriginAnswer, verdict: 'strong', checkId: 'ROUTE_HEALTH' },
  R3: { find: repeatedExits, verdict: 'strong', checkId: 'EXIT_HISTORY' },
  R4: { find: diskSpace, verdict: 'strong', checkId: 'DISK_GROWTH' },
  R5: { find: errorsAfterRelease, verdict: 'context', checkId: 'RELEASE_DIFF' },
  R6: { find: serviceDown, verdict: 'strong', checkId: 'EXIT_HISTORY' },
  R7: { find: serviceNotReady, verdict: 'strong', checkId: 'HEALTH_CHECK' },
  R8: { find: outOfMemory, verdict: 'strong', checkId: 'MEMORY_LIMIT' },
  R9: { find: domainDown, verdict: 'strong', checkId: 'ROUTE_HEALTH' },
  R10: { find: certificateEnding, verdict: 'strong', checkId: 'CERT_RENEWAL' },
  R11: { find: backupMissing, verdict: 'strong', checkId: 'BACKUP_RUN' },
} as const;

export type Rule = keyof typeof RULES;
/** What will become a problem. The service itself works. */
const NOTICES: string[] = ['R10', 'R11'] satisfies Rule[];
export const isNotice = ({ rule }: { rule: string }) => NOTICES.includes(rule);
/** R10 comes after R9, not after R1. */
export const inOrder = (a: { rule: string }, b: { rule: string }) =>
  Number(a.rule.slice(1)) - Number(b.rule.slice(1));
export type Severity = 'warning' | 'critical';
export type Verdict = 'strong' | 'context' | 'unknown' | 'clear';

export interface Finding extends Signal {
  rule: Rule;
  verdict: 'strong' | 'context';
  severity: Severity;
  checkId: string;
}

/**
 * The active findings for the five minutes before `windowEnd`, in display order.
 * The events must belong to one service in one environment and reach back 20
 * minutes. Nothing before `since` raises a signal; it only serves as a baseline.
 * A notice in `settled` stays quiet until there is something new to say.
 *
 * An empty result does not mean healthy: ask `verdict` whether data was missing.
 */
export function evaluate(
  events: Event[],
  windowEnd: Date,
  thresholds: Thresholds,
  since?: Date,
  settled?: Settled[],
): Finding[] {
  const input = view(events, windowEnd, thresholds, since, settled);
  const traffic = currentTraffic(input);
  const manyErrors =
    traffic !== null &&
    traffic.total >= thresholds.requests &&
    traffic.errorRate >= thresholds.criticalErrorPct / 100;

  const down = serviceDown(input).length > 0;

  return (Object.keys(RULES) as Rule[]).flatMap((rule) => {
    // What is down is not ready either. Saying both would hide the point.
    if (rule === 'R7' && down) return [];
    const { find, verdict, checkId } = RULES[rule];
    const severity: Severity =
      rule === 'R6' ||
      rule === 'R9' ||
      (manyErrors && (rule === 'R1' || rule === 'R2'))
        ? 'critical'
        : 'warning';
    return find(input)
      .sort((a, b) => (a.resource < b.resource ? -1 : 1))
      .map((signal) => ({ rule, verdict, severity, checkId, ...signal }));
  });
}

/** What is missing before one rule can call one resource clear. */
export function completeness(
  rule: Rule,
  resource: string,
  events: Event[],
  windowEnd: Date,
  thresholds: Thresholds,
): Gap[] {
  return GAPS[rule](view(events, windowEnd, thresholds), resource);
}

export function verdict(...args: Parameters<typeof completeness>): Verdict {
  const [rule, resource, events, windowEnd, thresholds] = args;
  const { find, verdict } = RULES[rule];
  const signals = find(view(events, windowEnd, thresholds));
  if (signals.some((signal) => signal.resource === resource)) return verdict;
  return completeness(...args).length ? 'unknown' : 'clear';
}

/**
 * False while requests are known to fail, or while traffic is absent or partly
 * unknown. A clear rule is not enough: below its minimum traffic a rule is
 * silent about a service that answers nothing.
 */
export function servesRequests(
  events: Event[],
  windowEnd: Date,
  thresholds: Thresholds,
): boolean {
  const traffic = currentTraffic(view(events, windowEnd, thresholds));
  return (
    traffic !== null &&
    traffic.total > 0 &&
    traffic.errorRate < thresholds.releaseErrorPct / 100
  );
}
