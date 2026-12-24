import { isDeepStrictEqual } from 'node:util';
import { type Finding, isNotice } from '../detection/evaluate.js';

/** The parts of a stored finding that make it the same result or another one. */
export type Recorded = Pick<
  Finding,
  'rule' | 'resource' | 'verdict' | 'severity' | 'checkId' | 'facts'
> & { id: bigint; ruleVersion: number; evidence: string[] };

export interface ActiveIncident {
  /** Every rule, resource and severity the incident has shown so far. */
  known: { rule: string; resource: string; severity: string }[];
  /** Current results for the window that was just evaluated. */
  window: Recorded[];
}

export interface EpisodeDecision {
  action: 'none' | 'open' | 'update';
  add: Finding[];
  supersede: bigint[];
  /** Something an operator has not seen: a new problem, worse, or corrected. */
  news: boolean;
  /** A new problem or a worse one. Only this is worth asking a model about. */
  fresh: boolean;
  /**
   * A new incident, or one that just became critical or more than a notice. Only this
   * notifies. A certificate that runs out must not hide what breaks meanwhile.
   */
  alert: boolean;
}

/** Decides what one evaluated window means for the active incident. */
export function merge(
  active: ActiveIncident | null,
  findings: Finding[],
  ruleVersion: number,
): EpisodeDecision {
  if (!active) {
    const news = findings.length > 0;
    const action = news ? 'open' : 'none';
    return {
      action,
      add: findings,
      supersede: [],
      news,
      fresh: news,
      alert: news,
    };
  }
  const same = (old: Recorded, finding: Finding) =>
    isDeepStrictEqual(
      [...result(old), old.ruleVersion, old.evidence],
      [...result(finding), ruleVersion, finding.evidence.map(({ id }) => id)],
    );
  const add = findings.filter(
    (finding) => !active.window.some((old) => same(old, finding)),
  );
  const supersede = active.window
    .filter((old) => !findings.some((finding) => same(old, finding)))
    .map(({ id }) => id);
  const isNew = ({ rule, resource, severity }: Finding) =>
    !active.known.some(
      (old) =>
        old.rule === rule &&
        old.resource === resource &&
        (old.severity === 'critical' || severity === 'warning'),
    );
  const fresh = add.some(isNew);
  return {
    action: findings.length || supersede.length ? 'update' : 'none',
    add,
    supersede,
    news: supersede.length > 0 || fresh,
    fresh,
    alert:
      (add.some(({ severity }) => severity === 'critical') &&
        !active.known.some(({ severity }) => severity === 'critical')) ||
      (add.some((it) => !isNotice(it)) && active.known.every(isNotice)),
  };
}

const result = (item: Finding | Recorded) => [
  item.rule,
  item.resource,
  item.verdict,
  item.severity,
  item.checkId,
  item.facts,
];
