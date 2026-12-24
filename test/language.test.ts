import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import {
  evaluate,
  type Finding,
  THRESHOLDS,
} from '../src/detection/evaluate.js';
import type { Gap } from '../src/detection/rules.js';
import type { Event } from '../src/events/event.js';
import { ABOUT } from '../src/reports/about.js';
import { commandsFor } from '../src/reports/commands.js';
import {
  describe,
  describeCheck,
  describeUnknown,
  REPORTS,
} from '../src/reports/report.js';
import { TITLES } from '../src/reports/titles.js';

const cases: { case: string; windowEnd: string; events: Event[] }[] =
  JSON.parse(readFileSync('fixtures/cases.json', 'utf8'));
const findings = cases.flatMap(({ case: name, windowEnd, events }) =>
  evaluate(events, new Date(windowEnd), THRESHOLDS).map(
    (finding) => [name, finding] as const,
  ),
);

const PERSIAN = /[\u0600-\u06ff]/;
const TIMES =
  /\d{4}\/\d+\/\d+، \d\d:\d\d:\d\d|\d+ [A-Z][a-z]+ \d{4}, \d\d:\d\d:\d\d/g;
/** The numbers of a text, in order of size. The calendars differ, so times are counted. */
function numbersOf(text: string) {
  const latin = text
    .replace(/[۰-۹]/g, (digit) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(digit)))
    .replaceAll('٫', '.')
    .replace(/[٬](?=\d)|(?<=\d),(?=\d{3})/g, '');
  const times = latin.match(TIMES)?.length ?? 0;
  const rest = latin.replace(TIMES, '').match(/\d+(\.\d+)?/g) ?? [];
  return { times, numbers: rest.map(Number).sort((a, b) => a - b) };
}

test('AT94 every finding says the same numbers in English as in Persian', () => {
  assert.equal(
    new Set(findings.map(([, { rule }]) => rule)).size,
    Object.keys(TITLES.en).length,
  );
  for (const [name, finding] of findings) {
    const fa = describe(finding, 'fa');
    const en = describe(finding, 'en');
    assert.doesNotMatch(JSON.stringify(en), PERSIAN, name);
    assert.doesNotMatch(JSON.stringify(en), /undefined|null|NaN|\[object/);
    assert.deepEqual(numbersOf(en.observed), numbersOf(fa.observed), name);
    assert.deepEqual(numbersOf(en.caution), numbersOf(fa.caution), name);
    assert.equal(en.table.length, fa.table.length, name);
    for (const [index, row] of en.table.entries()) {
      const same = fa.table[index];
      assert.deepEqual(numbersOf(row.value), numbersOf(same?.value ?? ''));
      assert.deepEqual(numbersOf(row.limit), numbersOf(same?.limit ?? ''));
    }
  }
});

test('AT94 missing data, checks and commands have English words', () => {
  const [, { rule }] = findings[0] as readonly [string, Finding];
  const told = (gap: Gap, language: 'fa' | 'en') =>
    describeUnknown(rule, 'orders', [gap], { db: ['pg-1'] }, language);
  const reasons = Object.keys(REPORTS.fa.reasons) as Gap['reason'][];
  const gaps = [
    { reason: 'missing_samples', kind: 'db', minutes: [1, 2] },
    ...reasons.map((reason) => ({ reason, kind: 'db' })),
  ] as Gap[];
  const texts = gaps.map((gap) => {
    const { text, next, title } = told(gap, 'en');
    assert.doesNotMatch(text + next + title, PERSIAN);
    assert.ok(next.length > 20 && text.length > 20);
    assert.deepEqual(numbersOf(text), numbersOf(told(gap, 'fa').text));
    return text;
  });
  assert.equal(new Set(texts).size, gaps.length);
  assert.match(texts[0] ?? '', /^2 .*pg-1/);

  assert.deepEqual(
    Object.keys(REPORTS.en.checks),
    Object.keys(REPORTS.fa.checks),
  );
  for (const check of Object.keys(REPORTS.fa.checks)) {
    const { text } = describeCheck(rule, check, 'en');
    assert.ok(text !== check && !PERSIAN.test(text), check);
  }

  for (const text of Object.values(ABOUT.en))
    assert.doesNotMatch(text, PERSIAN);
  for (const [name, finding] of findings) {
    const [fa, en] = (['fa', 'en'] as const).map((language) =>
      commandsFor(finding, 'shop', undefined, language),
    );
    assert.deepEqual(
      en?.map(({ command }) => command),
      fa?.map(({ command }) => command),
      name,
    );
  }
});
