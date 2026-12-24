import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Finding } from '../src/detection/evaluate.js';
import { merge } from '../src/incidents/merge.js';

const finding = {
  rule: 'R4',
  resource: 'main',
  verdict: 'strong',
  severity: 'warning',
  checkId: 'DISK_GROWTH',
  facts: { observed: { freePct: [5, 5, 5] }, limits: { freePct: 10 } },
  evidence: [{ id: '1' }, { id: '2' }],
} as unknown as Finding;
const active = (evidence: string[], ruleVersion = 1) => ({
  known: [finding],
  window: [{ ...finding, id: 7n, ruleVersion, evidence }],
});

test('the same result again changes nothing', () => {
  assert.deepEqual(merge(active(['1', '2']), [finding], 1), {
    action: 'update',
    add: [],
    supersede: [],
    news: false,
    fresh: false,
    alert: false,
  });
});

test('equal numbers from other evidence or rules are another result', () => {
  for (const old of [active(['1', '3']), active(['1', '2'], 0)]) {
    assert.deepEqual(merge(old, [finding], 1), {
      action: 'update',
      add: [finding],
      supersede: [7n],
      news: true,
      fresh: false,
      alert: false,
    });
  }
});

test('a real problem is announced although a notice is open', () => {
  const notice = { ...finding, rule: 'R10', resource: 'a.example.com' };
  const known = [notice, { ...notice, rule: 'R11' }];
  assert.equal(merge({ known, window: [] }, [finding], 1).alert, true);
  const other = { ...notice, rule: 'R11', resource: 'dump' } as Finding;
  assert.equal(merge({ known, window: [] }, [other], 1).alert, false);
  const both = { known: [...known, finding], window: [] };
  assert.equal(merge(both, [finding], 1).alert, false);
});
