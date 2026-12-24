import { readFileSync } from 'node:fs';
import { evaluate, THRESHOLDS } from '../src/detection/evaluate.js';
import type { Event } from '../src/events/event.js';
import { buildQuestion } from '../src/explanation/contract.js';
import { explain, fake, type Model } from '../src/explanation/model.js';
import { describe, describeCheck } from '../src/reports/report.js';

interface Case {
  case: string;
  windowEnd: string;
  events: Event[];
  expectedActive: string[];
}

export interface Compared {
  incident: string;
  mode: 'off' | 'on';
  modelVersion: string;
  truth: string[];
  predicted: string[];
  /** What the operator is told to check, in the order of the page. */
  steps: string[];
  fallback: string;
}

/** The report of every replay case with a problem, without and with a model. */
export async function compare(model: Model): Promise<Compared[]> {
  const cases: Case[] = JSON.parse(readFileSync('fixtures/cases.json', 'utf8'));
  const rows: Compared[] = [];
  for (const { case: incident, windowEnd, events, expectedActive } of cases) {
    const findings = evaluate(events, new Date(windowEnd), THRESHOLDS);
    if (!findings.length) continue;
    const base = {
      incident,
      truth: expectedActive,
      predicted: [...new Set(findings.map(({ rule }) => rule))],
    };
    const fixed = findings
      .map((it) => describe(it))
      .map(({ rule, next }) => `${rule}: ${next}`);
    rows.push({
      ...base,
      mode: 'off',
      modelVersion: '',
      steps: fixed,
      fallback: '',
    });

    const question = buildQuestion(findings);
    const signal = AbortSignal.timeout(10_000);
    const { items, reason } =
      typeof question === 'string'
        ? { reason: question }
        : await explain(model, question, signal);
    rows.push({
      ...base,
      mode: 'on',
      modelVersion: model.name,
      steps:
        items?.map(
          ({ rule, check }) => `${rule}: ${describeCheck(rule, check).text}`,
        ) ?? fixed,
      fallback: reason ?? '',
    });
  }
  return rows;
}

// The columns of the pilot scorecard. A person fills in the empty ones.
if (import.meta.main) {
  console.log(
    'incident_id,mode,rule_version,model_version,truth,predicted,coverage,seconds_to_evidence,first_check_helpful,evidence_error,fallback,cost,currency,reviewer,notes,data',
  );
  for (const row of await compare(fake)) {
    const cells = [
      row.incident,
      row.mode,
      THRESHOLDS.version,
      row.modelVersion,
      row.truth.join(' '),
      row.predicted.join(' '),
      ...['', '', '', ''],
      row.fallback,
      ...['', '', ''],
      `"${row.steps.join(' ')}"`,
      'synthetic',
    ];
    console.log(cells.join(','));
  }
}
