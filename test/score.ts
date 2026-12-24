import { readFileSync } from 'node:fs';

/** What the operator states about the pilot. Empty until there is evidence. */
export interface Gates {
  environment: string;
  /** Who runs it, and who decides whether it goes on. */
  owner: string;
  decisionOwner: string;
  /** Days, as 2026-12-22. */
  start: string;
  end: string;
  serviceDays: number | null;
  accessViolations: number | null;
}

type Row = Record<string, string>;
export type Result = 'pending' | 'unknown' | 'met' | 'not met';
export interface Line {
  name: string;
  result?: Result;
  value: string;
}

const RULES = [
  'R1',
  'R2',
  'R3',
  'R4',
  'R5',
  'R6',
  'R7',
  'R8',
  'R9',
  'R10',
  'R11',
];
const MODES = ['manual', 'off', 'on'];
const DAY = 86_400_000;
const ENOUGH = 30;
/** Replay cases can never count as real incidents, whatever a row says. */
const REPLAYED = new Set<string>(
  ['cases', 'negative'].flatMap((name) =>
    JSON.parse(readFileSync(`fixtures/${name}.json`, 'utf8')).map(
      (item: { case?: string }) => String(item.case),
    ),
  ),
);

export function parseCsv(text: string): Row[] {
  const [header = [], ...rows] = text
    .split(/\r?\n/)
    .filter((line) => line.trim())
    .map((line) =>
      [...line.matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g)].map(
        ([, quoted, plain]) =>
          (quoted?.replaceAll('""', '"') ?? plain ?? '').trim(),
      ),
    );
  return rows.map((cells, index) => {
    if (cells.length !== header.length) {
      throw new Error(
        `Row ${index + 2} has ${cells.length} cells, not ${header.length}`,
      );
    }
    return Object.fromEntries(header.map((name, i) => [name, cells[i] ?? '']));
  });
}

/** Every number comes with its numerator and denominator. Nothing is ever "verified" here. */
export function score(rows: Row[], gates: Gates, now: Date): Line[] {
  const real = rows.filter(({ data }) => data === 'real');
  const seen = new Set<string>();
  for (const { incident_id: id = '', mode = '' } of real) {
    if (!id || REPLAYED.has(id.toUpperCase())) {
      throw new Error(`"${id}" is not a real incident`);
    }
    if (!MODES.includes(mode)) throw new Error(`${id}: unknown mode "${mode}"`);
    if (seen.has(`${id}/${mode}`))
      throw new Error(`${id} ${mode} is there twice`);
    seen.add(`${id}/${mode}`);
  }
  const names = (text = '') => text.split(/\s+/).filter(Boolean);
  for (const row of real) {
    const refuse = (column: string) => {
      throw new Error(
        `${row.incident_id}: ${column} "${row[column]}" is not valid`,
      );
    };
    for (const column of ['truth', 'predicted']) {
      const known = [...RULES, 'none', 'unknown'];
      const values = names(row[column]);
      const mixed =
        values.length > 1 && values.some((it) => !RULES.includes(it));
      if (mixed || values.some((it) => !known.includes(it))) refuse(column);
    }
    if (!['', 'yes', 'no'].includes(row.first_check_helpful ?? '')) {
      refuse('first_check_helpful');
    }
    for (const column of ['seconds_to_evidence', 'cost']) {
      if (!(Number(row[column] ?? '') >= 0)) refuse(column);
    }
  }
  const of = (mode: string) => real.filter((row) => row.mode === mode);
  const people = (text = '') =>
    new Set(
      text
        .toLowerCase()
        .split(/[;+]/)
        .map((name) => name.trim())
        .filter(Boolean),
    );
  const judged = of('off').filter(({ truth }) => truth && truth !== 'unknown');
  const reviewed = judged.filter(({ reviewer }) => people(reviewer).size >= 2);
  const reviewedIds = new Set(reviewed.map((row) => row.incident_id));
  const quiet = reviewed.filter(({ truth }) => truth === 'none');

  const ratio = (part: number, whole: number) =>
    whole
      ? `${part}/${whole} = ${((100 * part) / whole).toFixed(0)}%`
      : `${part}/0 = unknown`;
  const enough = reviewed.length >= ENOUGH && quiet.length > 0;
  /** Too few incidents say nothing, however good the number looks. */
  const verdict = (known: boolean, good: boolean): Result =>
    !real.length
      ? 'pending'
      : !enough || !known
        ? 'unknown'
        : good
          ? 'met'
          : 'not met';

  const hits = (rule?: string) => {
    let right = 0;
    let predicted = 0;
    let present = 0;
    for (const row of reviewed) {
      const found = names(row.predicted).filter((it) => RULES.includes(it));
      const truth = names(row.truth);
      for (const it of rule ? [rule] : RULES) {
        if (found.includes(it)) predicted += 1;
        if (truth.includes(it)) present += 1;
        if (found.includes(it) && truth.includes(it)) right += 1;
      }
    }
    return { right, predicted, present };
  };
  const all = hits();

  const secondsOf = (mode: string) =>
    new Map(
      of(mode)
        .filter((row) => reviewedIds.has(row.incident_id))
        .filter(({ seconds_to_evidence: it }) => it)
        .map((row) => [row.incident_id, Number(row.seconds_to_evidence)]),
    );
  const paired = (first: string, second: string) => {
    const a = secondsOf(first);
    const b = secondsOf(second);
    const ids = [...a.keys()].filter((id) => b.has(id));
    return {
      count: ids.length,
      first: median(ids.map((id) => a.get(id) ?? 0)),
      second: median(ids.map((id) => b.get(id) ?? 0)),
    };
  };
  const times = paired('manual', 'off');
  const saved = times.first ? 1 - times.second / times.first : Number.NaN;

  // Only incidents where both modes were judged, so both are asked the same.
  const helpfulIn = (mode: string) =>
    new Map(
      of(mode)
        .filter((row) => reviewedIds.has(row.incident_id))
        .filter(({ first_check_helpful: it }) => it)
        .map((row) => [row.incident_id, row.first_check_helpful === 'yes']),
    );
  const answers = { off: helpfulIn('off'), on: helpfulIn('on') };
  const both = [...answers.off.keys()].filter((id) => answers.on.has(id));
  const helpful = (mode: 'off' | 'on') => ({
    yes: both.filter((id) => answers[mode].get(id)).length,
    asked: both.length,
  });
  const base = helpful('off');
  const model = helpful('on');
  const gain = model.yes / model.asked - base.yes / base.asked;
  const wrong = of('on').filter(
    ({ evidence_error: it }) => it && !['0', 'no'].includes(it),
  ).length;
  const fallbacks = of('on').filter(({ fallback }) => fallback).length;
  const cost: Record<string, number> = {};
  for (const row of of('on')) {
    if (!row.cost) continue;
    const currency = row.currency || 'no currency';
    cost[currency] = (cost[currency] ?? 0) + Number(row.cost);
  }

  const from = Date.parse(gates.start);
  const to = Date.parse(gates.end);
  const days = Math.floor((Math.min(to, now.getTime()) - from) / DAY);
  const stated = (value: string) => ({
    result: (value ? 'met' : 'pending') as Result,
    value: value || 'not stated',
  });
  const { serviceDays, accessViolations } = gates;
  const wrongAlerts = all.predicted - all.right;
  const partial = of('off').filter(({ coverage }) => coverage !== 'complete');

  return [
    {
      name: 'Rows that count',
      value: `${real.length} real, ${rows.length - real.length} synthetic or unmarked are ignored`,
    },
    { name: 'Separate environment', ...stated(gates.environment) },
    { name: 'Operations owner', ...stated(gates.owner) },
    { name: 'Decision owner', ...stated(gates.decisionOwner) },
    {
      name: 'Shadow mode for 7 days',
      result: Number.isNaN(days) ? 'pending' : days >= 7 ? 'met' : 'pending',
      value: Number.isNaN(days)
        ? 'not stated'
        : `${Math.max(0, days)} days so far`,
    },
    {
      name: '30 real incidents, two reviewers each, some without a problem',
      result: enough ? 'met' : real.length ? 'unknown' : 'pending',
      value: `${reviewed.length} reviewed, ${quiet.length} without a problem`,
    },
    {
      name: 'Correct findings, at least 90%',
      result: verdict(all.predicted > 0, all.right / all.predicted >= 0.9),
      value: ratio(all.right, all.predicted),
    },
    ...RULES.map((rule) => {
      const { right, predicted, present } = hits(rule);
      return {
        name: `  ${rule}`,
        value: `correct ${ratio(right, predicted)}, detected ${ratio(right, present)}`,
      };
    }),
    {
      name: 'Missed problems',
      value: `${all.present - all.right} of ${all.present}`,
    },
    {
      name: 'False alarms per service day',
      value: serviceDays
        ? `${wrongAlerts}/${serviceDays} = ${(wrongAlerts / serviceDays).toFixed(2)}`
        : `${wrongAlerts}/unknown`,
    },
    {
      name: 'Median time to evidence, at least 20% shorter',
      result: verdict(
        times.count >= ENOUGH && !Number.isNaN(saved),
        saved >= 0.2,
      ),
      value: times.count
        ? `manual ${times.first} s, rules ${times.second} s, ${times.count} pairs`
        : '0 pairs',
    },
    {
      name: 'No access violation',
      result:
        accessViolations === null
          ? 'pending'
          : accessViolations === 0
            ? 'met'
            : 'not met',
      value: accessViolations === null ? 'not stated' : `${accessViolations}`,
    },
    {
      name: 'Model: first check 10 points more helpful, no wrong evidence',
      result: verdict(both.length >= ENOUGH, gain >= 0.1 - 1e-9 && wrong === 0),
      value: `rules ${ratio(base.yes, base.asked)}, model ${ratio(model.yes, model.asked)}, ${wrong} wrong`,
    },
    {
      name: 'Model: fallbacks and cost',
      value: `${ratio(fallbacks, of('on').length)}, ${
        Object.entries(cost)
          .map(([currency, sum]) => `${sum.toFixed(4)} ${currency}`)
          .join(' + ') || 'cost unknown'
      }`,
    },
    { name: 'Incomplete data', value: ratio(partial.length, of('off').length) },
    {
      name: 'Unknown truth',
      value: `${of('off').filter(({ truth }) => !truth || truth === 'unknown').length} of ${of('off').length}`,
    },
  ];
}

function median(values: number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const middle = sorted.length / 2;
  return (
    ((sorted[Math.ceil(middle) - 1] ?? Number.NaN) +
      (sorted[Math.floor(middle)] ?? Number.NaN)) /
    2
  );
}

if (import.meta.main) {
  const [table, gates = 'docs/pilot-gates.json'] = process.argv.slice(2);
  if (!table) {
    console.error('Usage: pnpm score <scorecard.csv> [gates.json]');
    process.exit(1);
  }
  const lines = score(
    parseCsv(readFileSync(table, 'utf8')),
    JSON.parse(readFileSync(gates, 'utf8')),
    new Date(),
  );
  for (const { name, result, value } of lines) {
    console.log(`${(result ?? '').padEnd(8)} ${name}: ${value}`);
  }
  console.log('Decision: open. The decision owner takes it, not this script.');
}
