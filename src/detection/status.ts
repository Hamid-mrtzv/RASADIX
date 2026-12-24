import type { Event } from '../events/event.js';
import { evaluate, type Finding, isNotice } from './evaluate.js';
import {
  domainAnswers,
  GAPS,
  stateSamples,
  type Thresholds,
  view,
} from './rules.js';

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
    | 'domain_failing'
    | 'refusals_unknown';
  /** Why it is broken. */
  findings: Finding[];
  /** What needs attention although it breaks nothing yet. */
  notices: Finding[];
}

const MINUTES = 3;

/**
 * What can be said about one service at the end of a window. Healthy only means
 * that in the last three minutes every instance ran and passed its own check, and
 * that every known domain answered. A database without a free connection is not.
 */
export function serviceStatus(
  events: Event[],
  windowEnd: Date,
  thresholds: Thresholds,
): ServiceStatus {
  const strong = evaluate(events, windowEnd, thresholds).filter(
    ({ verdict }) => verdict === 'strong',
  );
  const notices = strong.filter(isNotice);
  const findings = strong.filter((it) => !isNotice(it));
  const is = (state: ServiceStatus['state']) => ({
    ...{ state, reason: null, findings, notices },
  });
  if (findings.length) return is('broken');

  const input = view(events, windowEnd, thresholds);
  const { samples, gaps } = stateSamples(input, MINUTES);
  const unknown = (reason: ServiceStatus['reason']) =>
    ({ ...is('unknown'), reason }) as const;
  const last = samples.at(-1);
  if (!last) return unknown('no_samples');
  if (gaps.some(({ reason }) => reason === 'missing_samples')) {
    return unknown('few_samples');
  }
  if (last.data.desired === null) return unknown('desired_unknown');
  if (last.data.desired === 0) return is('off');
  const ready =
    !gaps.length &&
    samples.every(({ data }) => data.ready >= Number(data.desired));
  if (!ready) return unknown('not_ready_yet');
  if (GAPS.R1(input).some(({ reason }) => reason === 'refusals_unknown')) {
    return unknown('refusals_unknown');
  }
  const domains = domainAnswers(input);
  return domains === 'all' ? is('healthy') : unknown(`domain_${domains}`);
}
