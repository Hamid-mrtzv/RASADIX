import assert from 'node:assert/strict';
import { test } from 'node:test';
import { timeToFull } from '../src/detection/disk.js';

const HOUR = 3_600_000;
const NOW = Date.parse('2026-12-01T12:00:00Z');
/** One sample a minute for so many hours until now. `free` gets the hours passed. */
const hours = (count: number, free: (hour: number) => number, until = NOW) =>
  Array.from({ length: count * 60 + 1 }, (_, i) => ({
    at: new Date(until - count * HOUR + i * 60_000),
    freePct: Math.round(free(i / 60) * 100) / 100,
  }));
const judge = (samples: ReturnType<typeof hours>) => {
  const full = timeToFull(samples, new Date(NOW));
  if (full.state === 'unknown') return full.reason;
  if (full.state !== 'filling') return full.state;
  return Math.round((full.at.getTime() - NOW) / HOUR);
};

test('AT75 six hours of a steady trend give a time, less does not', () => {
  // 30 percent at first, and 2 less every hour: 18 are left after six hours.
  const filling = (hour: number) => 30 - 2 * hour;
  assert.equal(judge(hours(6, filling)), 9);
  assert.equal(judge(hours(5.9, filling)), 'short');
  assert.equal(judge([]), 'old');
  assert.equal(judge(hours(8, filling, NOW - HOUR)), 'old');
  // A gap in the middle leaves only what came after it.
  const late = NOW - 5 * HOUR;
  const gap = hours(8, filling).filter(
    ({ at }) => at.getTime() < late || at.getTime() > late + 0.6 * HOUR,
  );
  assert.equal(judge(gap), 'short');
});

test('AT75 a disk that is full or nearly so is not called steady', () => {
  assert.equal(judge(hours(6, () => 0)), 'full');
  // It would last three days, but this is too little movement for a time.
  assert.equal(judge(hours(12, (hour) => 1 - hour / 64)), 'unstable');
  assert.equal(judge(hours(12, (hour) => 60 - hour / 64)), 'steady');
  assert.equal(judge(hours(6, () => 1)), 'steady');
});

test('AT75 what does not go down steadily gets no time', () => {
  assert.equal(judge(hours(6, () => 40)), 'steady');
  assert.equal(judge(hours(6, (hour) => 40 + hour)), 'steady');
  assert.equal(judge(hours(12, (hour) => 40 - hour / 24)), 'far');
  // A cleanup every two hours.
  assert.equal(judge(hours(6, (hour) => 40 - 5 * (hour % 2))), 'unstable');
  // One large file, and nothing after it.
  assert.equal(judge(hours(6, (hour) => (hour < 3 ? 40 : 20))), 'unstable');
  // It stopped an hour ago, or began to.
  assert.equal(
    judge(hours(6, (hour) => 40 - 3 * Math.min(hour, 4.4))),
    'unstable',
  );
});
