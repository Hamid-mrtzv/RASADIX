import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { evaluate, type Rule, THRESHOLDS } from '../src/detection/evaluate.js';
import type { Event } from '../src/events/event.js';
import { describe, describeUnknown } from '../src/reports/report.js';
import { html } from '../src/web/html.js';

const cases: { case: string; windowEnd: string; events: Event[] }[] =
  JSON.parse(readFileSync('fixtures/cases.json', 'utf8'));
const report = (name: string) => {
  const found = cases.find((item) => item.case === name);
  assert.ok(found);
  const end = new Date(found.windowEnd);
  return evaluate(found.events, end, THRESHOLDS).map(describe);
};

test('AT22 each finding becomes one fixed text with its own numbers', () => {
  const [r1, r5] = report('C01');
  assert.equal(
    r1?.observed,
    'در دو دقیقهٔ پیاپی، مصرف اتصال بانک به ۹۲٪ و ۹۶٪ ظرفیت رسیده و ۷ اتصال رد شده است.',
  );
  assert.ok(r5?.observed.includes('از ۵۰۰ درخواست، ۱۱۰ مورد خطا داشته‌اند'));
  const [, r2, r3, r4] = report('C23');
  for (const [item, part] of [
    [r2, 'پاسخی از مبدأ ثبت نشده است'],
    [r3, 'بدون برنامه متوقف شده است'],
    [r4, 'فضای آزاد پارتیشن'],
  ] as const) {
    assert.ok(item?.observed.includes(part), item?.observed);
  }
});

test('AT56 AT57 AT58 a state is told with its numbers and without a cause', () => {
  const told = (name: string) => report(name)[0];
  assert.equal(
    told('C29')?.observed,
    'در ۳ دقیقهٔ پیاپی هیچ نمونه‌ای از این سرویس در حال اجرا نبوده، در حالی که باید ۱ نمونه اجرا شود.',
  );
  assert.equal(
    told('C35')?.observed,
    'در ۶ بررسی پیاپی، هر دقیقه یکی، همهٔ نمونه‌های این سرویس آماده نبوده‌اند. در آخرین بررسی ۰ از ۱ نمونه آماده بوده و بررسی سلامت آن ناموفق است.',
  );
  assert.ok(told('C37')?.observed.includes('پیاپی از نو راه می‌افتد'));
  assert.ok(told('C37')?.observed.includes('۱ از ۲ نمونه'));
  assert.ok(told('C40')?.observed.includes('۱ بار به دلیل کمبود حافظه'));
  for (const name of ['C29', 'C35', 'C40']) {
    assert.match(told(name)?.caution ?? '', /معلوم نیست/);
  }
});

test('AT69 each reason why a service does not come up has its own words', () => {
  const [pull, config, room, down] = ['C61', 'C62', 'C64', 'C65'].map(
    (name) => report(name)[0],
  );
  assert.match(pull?.observed ?? '', /image آن دریافت نمی‌شود/);
  assert.match(config?.observed ?? '', /تنظیم آن/);
  assert.match(room?.observed ?? '', /هیچ گره‌ای/);
  assert.match(down?.caution ?? '', /image آن دریافت نمی‌شود/);
  const next = [pull, config, room, down].map((item) => item?.next);
  assert.equal(new Set(next.slice(0, 3)).size, 3);
  assert.equal(next[3], next[0]);
});

test('AT22 every item has a next check and no broken value', () => {
  for (const { case: name } of cases) {
    for (const item of report(name)) {
      const text = JSON.stringify(item);
      assert.doesNotMatch(text, /undefined|null|NaN|ناعدد|\[object/, name);
      assert.ok(item.next.length > 20 && item.table.length > 0, name);
    }
  }
});

test('a release is never named as the cause', () => {
  for (const name of ['C01', 'C18', 'C27']) {
    const item = report(name).find(({ rule }) => rule === 'R5');
    assert.ok(item?.caution.includes('نزدیکی زمانی'));
    assert.ok(item?.caution.includes('ثابت نشده'));
  }
});

test('every kind of missing data has its own words', () => {
  const texts = (
    [
      ['R1', { reason: 'missing_samples', kind: 'db', minutes: [1, 2] }],
      ['R3', { reason: 'no_heartbeat', kind: 'exit' }],
      ['R3', { reason: 'intent_unknown', kind: 'exit' }],
      ['R6', { reason: 'desired_unknown', kind: 'state' }],
      ['R5', { reason: 'no_recent_deploy', kind: 'deploy' }],
      ['R5', { reason: 'deploy_too_recent', kind: 'deploy' }],
      ['R5', { reason: 'overlapping_deploys', kind: 'deploy' }],
      ['R5', { reason: 'low_baseline_traffic', kind: 'proxy' }],
    ] as [Rule, Parameters<typeof describeUnknown>[2][number]][]
  ).map(([rule, gap]) => {
    const item = describeUnknown(rule, 'orders', [gap], { db: ['pg-1'] });
    assert.ok(item.next.length > 20);
    return item.text;
  });
  assert.equal(texts[0], '۲ نمونهٔ دقیقه‌ای بانک از منبع pg-1 نرسیده است.');
  assert.equal(new Set(texts).size, 8);
  assert.ok(texts.every((text) => text.length > 20));
});

test('html escapes every value except finished markup', () => {
  const attack = `<img src=x onerror="a('&')">`;
  assert.equal(
    html`<p title="${attack}">${[attack, html`<b>${1}</b>`, null, false, undefined]}</p>`
      .markup,
    '<p title="&lt;img src=x onerror=&quot;a(&#39;&amp;&#39;)&quot;&gt;">&lt;img src=x onerror=&quot;a(&#39;&amp;&#39;)&quot;&gt;<b>1</b></p>',
  );
});

test('AT64 a broken domain is told with its cause, and with what stays unknown', () => {
  const told = (name: string) => report(name).find(({ rule }) => rule === 'R9');
  assert.equal(
    told('C46')?.observed,
    'دامنهٔ shop.example.com در ۳ بررسی پیاپی، هر دقیقه یکی، پاسخی از برنامه نداده است. در آخرین بررسی کد ۵۰۲ برگشته است.',
  );
  // A port has no thousands separator, and a wrong port is a guess, not a fact.
  assert.match(told('C46')?.caution ?? '', /روی پورت ۳۰۰۰ .*شاید.*معلوم نیست/);
  assert.match(told('C51')?.observed ?? '', /نام دامنه پیدا نشده است/);
  const cautions = cases
    .flatMap(({ case: name }) => told(name) ?? [])
    .map(({ caution }) => caution);
  // Sixteen causes, and "refused" twice, each with its own port.
  assert.equal(new Set(cautions).size, 17);
  for (const name of ['C43', 'C44', 'C45', 'C46', 'C48', 'C49', 'C50', 'C52']) {
    assert.match(told(name)?.caution ?? '', /معلوم نیست/, name);
  }
});

test('AT76 the certificate errors are told apart', () => {
  const told = (name: string) =>
    report(name).find(({ rule }) => rule === 'R9')?.caution ?? '';
  assert.match(told('C70'), /زمان گواهی .* تمام شده/);
  assert.match(told('C71'), /برای نام دیگری/);
  assert.match(told('C72'), /امضاکننده.* شناخته‌شده نیست/);
  const [soon] = report('C68');
  assert.match(soon?.observed ?? '', /۹ روز از آن مانده/);
  assert.match(soon?.caution ?? '', /هنوز کار می‌کند.*معلوم نیست/);
});

test('AT77 a late backup and a failed one are told apart', () => {
  const [late] = report('C74');
  assert.match(
    late?.observed ?? '',
    /آخرین بکاپ موفق orders-db .*خبری از آن نرسیده/,
  );
  assert.match(late?.caution ?? '', /خبر آن نرسیده باشد.*معلوم نیست/);
  const [failed] = report('C75');
  assert.match(failed?.observed ?? '', /آخرین اجرا شکست خورده است/);
  assert.doesNotMatch(failed?.observed ?? '', /موعد/);
});
