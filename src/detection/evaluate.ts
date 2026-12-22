import type { Event } from '../events/event.js';
import {
  connectionPressure,
  currentTraffic,
  diskSpace,
  errorsAfterRelease,
  GAPS,
  type Gap,
  noOriginAnswer,
  repeatedExits,
  type Signal,
  type Thresholds,
  view,
} from './rules.js';

export {
  type Facts,
  type Gap,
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
} as const;

export type Rule = keyof typeof RULES;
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
 *
 * An empty result does not mean healthy: ask `verdict` whether data was missing.
 */
export function evaluate(
  events: Event[],
  windowEnd: Date,
  thresholds: Thresholds,
  since?: Date,
): Finding[] {
  const input = view(events, windowEnd, thresholds, since);
  const traffic = currentTraffic(input);
  const manyErrors =
    traffic !== null &&
    traffic.total >= thresholds.requests &&
    traffic.errorRate >= thresholds.criticalErrorPct / 100;

  return (Object.keys(RULES) as Rule[]).flatMap((rule) => {
    const { find, verdict, checkId } = RULES[rule];
    const severity: Severity =
      manyErrors && (rule === 'R1' || rule === 'R2') ? 'critical' : 'warning';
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
  const active = evaluate(events, windowEnd, thresholds).find(
    (finding) => finding.rule === rule && finding.resource === resource,
  );
  if (active) return active.verdict;
  return completeness(...args).length ? 'unknown' : 'clear';
}

/**
 * False while requests are known to fail, or while traffic is absent or partly
 * unknown. A clear rule is not enough: below its minimum traffic a rule is
 * silent about a service that answers nothing. True without any proxy data,
 * because then only the other rules can speak.
 */
export function servesRequests(
  events: Event[],
  windowEnd: Date,
  thresholds: Thresholds,
): boolean {
  if (!events.some(({ kind }) => kind === 'proxy')) return true;
  const traffic = currentTraffic(view(events, windowEnd, thresholds));
  return (
    traffic !== null &&
    traffic.total > 0 &&
    traffic.errorRate < thresholds.releaseErrorPct / 100
  );
}
