import type { Facts, Gap, Rule } from '../detection/evaluate.js';
import type { Kind } from '../events/event.js';
import type { Language } from '../language.js';
import { en } from './en.js';
import { fa } from './fa.js';
import { TITLES } from './titles.js';

/** One finding in words. Every number comes from the finding itself. */
export interface ReportItem {
  rule: Rule;
  resource: string;
  title: string;
  observed: string;
  /** What the finding does not prove. */
  caution: string;
  /** The next check for the operator. */
  next: string;
  table: { label: string; value: string; limit: string }[];
}

interface Missing {
  text: string;
  next: string;
}

/** Everything a report says, in one language. */
export interface ReportWords {
  findings: Record<
    Rule,
    (
      facts: Facts,
      resource: string,
    ) => Omit<ReportItem, 'rule' | 'resource' | 'title'>
  >;
  checks: Record<string, string>;
  kinds: Record<Kind, string>;
  reasons: Record<Exclude<Gap['reason'], 'missing_samples'>, Missing>;
  missing(amount: number, kind: Kind, sources: string[]): Missing;
}

export const REPORTS: Record<Language, ReportWords> = { fa, en };

/** The fixed report: no network, no model, the same words for the same finding. */
export const describe = (
  { rule, resource, facts }: { rule: Rule; resource: string; facts: Facts },
  language: Language = 'fa',
): ReportItem => ({
  rule,
  resource,
  title: TITLES[language][rule],
  ...REPORTS[language].findings[rule](facts, resource),
});

/** One step of an explanation in the server's words. The model writes none. */
export const describeCheck = (
  rule: Rule,
  check: string,
  language: Language = 'fa',
) => ({
  rule,
  check,
  title: TITLES[language][rule],
  text: REPORTS[language].checks[check] ?? check,
});

/** Says which data is missing before a rule can be judged, and what to do. */
export function describeUnknown(
  rule: Rule,
  resource: string,
  gaps: Gap[],
  /** The active sources that should send each kind. */
  sources: Partial<Record<Kind, string[]>>,
  language: Language = 'fa',
) {
  const { reasons, missing } = REPORTS[language];
  const told = gaps.map(({ reason, kind, minutes }) =>
    reason === 'missing_samples'
      ? missing(minutes?.length ?? 0, kind, sources[kind] ?? [])
      : reasons[reason],
  );
  return {
    rule,
    resource,
    title: TITLES[language][rule],
    text: told.map(({ text }) => text).join(' '),
    next: [...new Set(told.map(({ next }) => next))].join(' '),
  };
}
