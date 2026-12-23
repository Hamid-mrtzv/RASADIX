import type { Facts, Gap, Rule } from '../detection/evaluate.js';
import type { Kind } from '../events/event.js';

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

const NUMBER = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 2 });
const TIME = new Intl.DateTimeFormat('fa-IR', {
  dateStyle: 'short',
  timeStyle: 'medium',
  timeZone: 'Asia/Tehran',
});

/** Tehran time to read. */
export const localTime = (value: Date | string) => TIME.format(new Date(value));
const count = (value: unknown) => NUMBER.format(Number(value));
const percent = (value: unknown) => `${count(value)}٪`;
const rate = (value: unknown) => percent(Number(value) * 100);
const list = (value: unknown, format: (item: unknown) => string) =>
  [value].flat().map(format).join(' و ');
const atLeast = (value: string) => `حداقل ${value}`;

const TITLES: Record<Rule, string> = {
  R1: 'فشار ظرفیت اتصال بانک',
  R2: 'خطای دروازه بدون پاسخ مبدأ',
  R3: 'توقف پیاپی',
  R4: 'کمبود فضای دیسک',
  R5: 'افزایش خطا پس از انتشار',
  R6: 'خاموش بودن سرویس',
  R7: 'آماده نبودن سرویس',
  R8: 'توقف از کمبود حافظه',
};

/** What the last sample adds to "not ready". */
const NOT_READY: Record<string, string> = {
  crash_loop: ' و پیاپی از نو راه می‌افتد',
  unhealthy: ' و بررسی سلامت آن ناموفق است',
};

export const titleOf = (rule: Rule) => TITLES[rule];

type Words = Omit<ReportItem, 'rule' | 'resource' | 'title'>;

const WORDS: Record<Rule, (facts: Facts, resource: string) => Words> = {
  R1: ({ observed, limits }) => ({
    observed: `در دو دقیقهٔ پیاپی، مصرف اتصال بانک به ${list(observed.usedRatios, rate)} ظرفیت رسیده و ${count(observed.rejected)} اتصال رد شده است.`,
    caution:
      'فشار ظرفیت محتمل است. نشت اتصال، یا اینکه همین سرویس مقصر باشد، ثابت نشده است.',
    next: 'تعداد نمونه‌های برنامه و سقف استخر هر نمونه را با ظرفیت بانک مقایسه کنید.',
    table: [
      {
        label: 'مصرف ظرفیت در دو دقیقه',
        value: list(observed.usedRatios, rate),
        limit: atLeast(percent(limits.usedPct)),
      },
      {
        label: 'اتصال ردشده',
        value: count(observed.rejected),
        limit: atLeast(count(limits.rejected)),
      },
    ],
  }),
  R2: ({ observed, limits }) => ({
    observed: `از ${count(observed.total)} درخواست، ${count(observed.gatewayNoOrigin)} مورد (${rate(observed.gatewayRate)}) خطای دروازه گرفته‌اند و پاسخی از مبدأ ثبت نشده است.`,
    caution:
      'ناسالم بودن مبدأ، نگاشت اشتباه مسیر و تمام شدن مهلت ارتباط، هر سه ممکن‌اند و هیچ‌کدام ثابت نشده است.',
    next: 'سلامت مبدأ، نگاشت مسیر به سرویس و مهلت ارتباط را جداگانه بررسی کنید.',
    table: [
      {
        label: 'درخواست',
        value: count(observed.total),
        limit: atLeast(count(limits.requests)),
      },
      {
        label: 'خطای بدون پاسخ مبدأ',
        value: count(observed.gatewayNoOrigin),
        limit: atLeast(count(limits.gatewayErrors)),
      },
      {
        label: 'سهم از کل',
        value: rate(observed.gatewayRate),
        limit: atLeast(percent(limits.gatewayPct)),
      },
    ],
  }),
  R3: ({ observed, limits }, workload) => ({
    observed: `بار کاری ${workload} در پنج دقیقه ${count(observed.exits)} بار بدون برنامه متوقف شده است. کد خروج: ${list(observed.exitCodes, count)}.`,
    caution:
      'کد خروج به‌تنهایی علت را ثابت نمی‌کند. برای نمونه، کد ۱۳۷ لزوماً کمبود حافظه نیست.',
    next: 'تاریخچهٔ خروج و آخرین لاگ پیش از هر توقف را بررسی کنید.',
    table: [
      {
        label: 'خروج بدون برنامه',
        value: count(observed.exits),
        limit: atLeast(count(limits.exits)),
      },
    ],
  }),
  R4: ({ observed, limits }, mount) => ({
    observed: `فضای آزاد پارتیشن ${mount} در سه دقیقهٔ پیاپی ${list(observed.freePct, percent)} بوده است.`,
    caution: 'اینکه چه چیزی فضا را پر کرده، از این داده معلوم نیست.',
    next: 'رشد مصرف دیسک و سیاست چرخش لاگ را بررسی کنید.',
    table: [
      {
        label: 'فضای آزاد',
        value: list(observed.freePct, percent),
        limit: `حداکثر ${percent(limits.freePct)}`,
      },
    ],
  }),
  R5: ({ observed, limits }) => ({
    observed: `پس از انتشار ${observed.release}، از ${count(observed.total)} درخواست، ${count(observed.errors)} مورد خطا داشته‌اند. نرخ خطا از ${rate(observed.baselineErrorRate)} به ${rate(observed.errorRate)} رسیده است.`,
    caution:
      'این فقط نزدیکی زمانی است. رابطهٔ مستقیم خطا با این انتشار ثابت نشده است.',
    next: 'تفاوت این انتشار با نسخهٔ قبل، تغییر حجم ترافیک و وابستگی‌ها را بررسی کنید.',
    table: [
      {
        label: 'نرخ خطا پیش از انتشار',
        value: `${rate(observed.baselineErrorRate)} (${count(observed.baselineErrors)} از ${count(observed.baselineTotal)})`,
        limit: `${atLeast(count(limits.requests))} درخواست`,
      },
      {
        label: 'نرخ خطا پس از انتشار',
        value: `${rate(observed.errorRate)} (${count(observed.errors)} از ${count(observed.total)})`,
        limit: atLeast(percent(limits.releaseErrorPct)),
      },
      {
        label: 'افزایش',
        value: `${count((Number(observed.errorRate) - Number(observed.baselineErrorRate)) * 100)} واحد درصد`,
        limit: `${atLeast(count(limits.releaseIncreasePoints))} واحد و ${count(limits.releaseIncreaseFactor)} برابر`,
      },
    ],
  }),
  R6: ({ observed, limits }) => ({
    observed: `در ${count(observed.minutes)} دقیقهٔ پیاپی هیچ نمونه‌ای از این سرویس در حال اجرا نبوده، در حالی که باید ${count(observed.desired)} نمونه اجرا شود.`,
    caution:
      'علت خاموشی از این داده معلوم نیست. نشانه‌ای هم نیست که کسی آن را عمداً متوقف کرده باشد.',
    next: 'کد خروج، آخرین لاگ پیش از توقف و آخرین تغییر سرویس را بررسی کنید.',
    table: [
      {
        label: 'دقیقهٔ بدون نمونهٔ در حال اجرا',
        value: count(observed.minutes),
        limit: atLeast(count(limits.downMinutes)),
      },
    ],
  }),
  R7: ({ observed, limits }) => {
    const ready = [observed.ready].flat();
    return {
      observed: `در ${count(ready.length)} بررسی پیاپی، هر دقیقه یکی، همهٔ نمونه‌های این سرویس آماده نبوده‌اند. در آخرین بررسی ${count(ready.at(-1))} از ${count(observed.desired)} نمونه آماده بوده${NOT_READY[String(observed.reason)] ?? ' است'}.`,
      caution:
        'علت آماده نشدن معلوم نیست. ممکن است سرویس هنوز به بخشی از درخواست‌ها پاسخ بدهد.',
      next: 'نتیجهٔ بررسی سلامت و آخرین لاگ نمونه‌ای را که آماده نیست ببینید.',
      table: [
        {
          label: 'بررسی ناآمادهٔ پیاپی',
          value: count(ready.length),
          limit: atLeast(count(limits.samples)),
        },
        {
          label: 'نمونهٔ آماده در هر بررسی',
          value: list(ready, count),
          limit: count(observed.desired),
        },
      ],
    };
  },
  R8: ({ observed, limits }, workload) => ({
    observed: `بار کاری ${workload} در پنج دقیقه ${count(observed.exits)} بار به دلیل کمبود حافظه متوقف شده است.`,
    caution:
      'معلوم نیست سقف حافظه کم است یا مصرف برنامه بیش از حد رشد کرده است.',
    next: 'سقف حافظهٔ سرویس را با مصرف آن پیش از توقف مقایسه کنید.',
    table: [
      {
        label: 'توقف با گزارش کمبود حافظه',
        value: count(observed.exits),
        limit: atLeast(count(limits.oomExits)),
      },
    ],
  }),
};

/** The fixed report: no network, no model, the same words for the same finding. */
export const describe = ({
  rule,
  resource,
  facts,
}: {
  rule: Rule;
  resource: string;
  facts: Facts;
}): ReportItem => ({
  rule,
  resource,
  title: TITLES[rule],
  ...WORDS[rule](facts, resource),
});

/** Every check in contracts/checks.json. A model may only pick one of these. */
const CHECKS: Record<string, string> = {
  DB_CAPACITY: 'ظرفیت بانک و اتصال‌های باز آن را ببینید.',
  POOL_BUDGET:
    'جمع سقف استخر همهٔ نمونه‌های برنامه را با ظرفیت بانک مقایسه کنید.',
  ROUTE_HEALTH: 'نگاشت مسیر به سرویس و مهلت ارتباط دروازه را بررسی کنید.',
  BACKEND_READINESS: 'ببینید سرویس مبدأ بالا و آمادهٔ پاسخ هست یا نه.',
  EXIT_HISTORY: 'تاریخچهٔ خروج و آخرین لاگ پیش از هر توقف را بررسی کنید.',
  MEMORY_EVENTS:
    'مصرف حافظه و رویدادهای کمبود حافظه را در زمان هر توقف ببینید.',
  DISK_GROWTH: 'ببینید کدام مسیر فضا را می‌گیرد و با چه سرعتی رشد می‌کند.',
  ROTATION_POLICY: 'سیاست چرخش و نگه‌داری لاگ را بررسی کنید.',
  RELEASE_DIFF: 'تفاوت این انتشار با نسخهٔ قبل را بررسی کنید.',
  HEALTH_CHECK: 'دستور بررسی سلامت سرویس و آخرین نتیجهٔ آن را ببینید.',
  MEMORY_LIMIT: 'سقف حافظهٔ سرویس را با مصرف آن پیش از توقف مقایسه کنید.',
  TRAFFIC_SHIFT: 'تغییر حجم و نوع ترافیک را پیش و پس از انتشار مقایسه کنید.',
};

/** One step of an explanation in the server's words. The model writes none. */
export const describeCheck = (rule: Rule, check: string) => ({
  rule,
  check,
  title: TITLES[rule],
  text: CHECKS[check] ?? check,
});

const KINDS: Record<Gap['kind'], string> = {
  proxy: 'پراکسی',
  db: 'بانک',
  exit: 'خروج',
  disk: 'دیسک',
  deploy: 'انتشار',
  state: 'وضعیت',
};

const REASONS: Record<
  Exclude<Gap['reason'], 'missing_samples'>,
  { text: string; next: string }
> = {
  no_heartbeat: {
    text: 'سکوت منبع خروج نشان نمی‌دهد که توقفی رخ نداده است.',
    next: 'وضعیت فعلی بار کاری را مستقیم در داکر ببینید.',
  },
  intent_unknown: {
    text: 'معلوم نیست خروج‌ها برنامه‌ریزی‌شده بوده‌اند یا نه.',
    next: 'از تیم بپرسید این توقف‌ها برنامه‌ریزی‌شده بوده‌اند یا نه.',
  },
  desired_unknown: {
    text: 'معلوم نیست این سرویس باید در حال اجرا باشد یا نه.',
    next: 'وضعیت سرویس را در داکر ببینید و از تیم بپرسید باید روشن باشد یا نه.',
  },
  no_recent_deploy: {
    text: 'خطا زیاد است و انتشار موفقی در بازهٔ مقایسه ثبت نشده است.',
    next: 'تغییرهای دیگر، مانند پیکربندی و وابستگی‌ها، را بررسی کنید.',
  },
  deploy_too_recent: {
    text: 'از آخرین انتشار هنوز پنج دقیقه نگذشته است.',
    next: 'چند دقیقه صبر کنید و این صفحه را دوباره باز کنید.',
  },
  overlapping_deploys: {
    text: 'چند انتشار نزدیک به هم، مقایسه را مبهم کرده است.',
    next: 'زمان شروع خطا را با زمان هر انتشار جداگانه مقایسه کنید.',
  },
  low_baseline_traffic: {
    text: 'ترافیک پیش از انتشار برای مقایسه کافی نیست.',
    next: 'خود خطاها را در لاگ برنامه ببینید؛ مقایسهٔ نرخ‌ها قابل اتکا نیست.',
  },
};

/** Says which data is missing before a rule can be judged, and what to do. */
export function describeUnknown(
  rule: Rule,
  resource: string,
  gaps: Gap[],
  /** The active sources that should send each kind. */
  sources: Partial<Record<Kind, string[]>>,
) {
  const reasons = gaps.map(({ reason, kind, minutes }) => {
    if (reason !== 'missing_samples') return REASONS[reason];
    const names = sources[kind] ?? [];
    const samples = `${count(minutes?.length)} نمونهٔ دقیقه‌ای ${KINDS[kind]}`;
    return names.length
      ? {
          text: `${samples} از منبع ${names.join(' و ')} نرسیده است.`,
          next: 'اجرای فرستنده و آخرین دریافت آن در صفحهٔ منابع را بررسی کنید.',
        }
      : {
          text: `${samples} نرسیده است و منبع فعالی برای آن ثبت نشده است.`,
          next: 'برای این داده یک منبع ثبت کنید.',
        };
  });
  return {
    rule,
    resource,
    title: TITLES[rule],
    text: reasons.map(({ text }) => text).join(' '),
    next: [...new Set(reasons.map(({ next }) => next))].join(' '),
  };
}
