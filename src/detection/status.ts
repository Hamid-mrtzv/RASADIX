import type { Event } from '../events/event.js';
import { evaluate, type Finding } from './evaluate.js';
import { domainAnswers, stateSamples, type Thresholds, view } from './rules.js';

/** In the order in which they are decided. The first one that holds wins. */
export const STATES = ['broken', 'unknown', 'off', 'healthy'] as const;

export interface ServiceStatus {
  state: (typeof STATES)[number];
  /** Why it is unknown. */
  reason:
    | null
    | 'no_samples'
    | 'few_samples'
    | 'desired_unknown'
    | 'not_ready_yet'
    | 'domain_missing'
    | 'domain_failing';
  /** Why it is broken. */
  findings: Finding[];
}

const MINUTES = 3;

/**
 * What can be said about one service at the end of a window. Healthy only means
 * that in the last three minutes every instance ran and passed its own check, and
 * that every known domain answered.
 */
export function serviceStatus(
  events: Event[],
  windowEnd: Date,
  thresholds: Thresholds,
): ServiceStatus {
  const findings = evaluate(events, windowEnd, thresholds).filter(
    ({ verdict }) => verdict === 'strong',
  );
  if (findings.length) return { state: 'broken', reason: null, findings };

  const input = view(events, windowEnd, thresholds);
  const { samples, gaps } = stateSamples(input, MINUTES);
  const unknown = (reason: ServiceStatus['reason']) =>
    ({ state: 'unknown', reason, findings }) as const;
  const last = samples.at(-1);
  if (!last) return unknown('no_samples');
  if (gaps.some(({ reason }) => reason === 'missing_samples')) {
    return unknown('few_samples');
  }
  if (last.data.desired === null) return unknown('desired_unknown');
  if (last.data.desired === 0) return { state: 'off', reason: null, findings };
  const ready =
    !gaps.length &&
    samples.every(({ data }) => data.ready >= Number(data.desired));
  if (!ready) return unknown('not_ready_yet');
  const domains = domainAnswers(input);
  return domains === 'all'
    ? { state: 'healthy', reason: null, findings }
    : unknown(`domain_${domains}`);
}
