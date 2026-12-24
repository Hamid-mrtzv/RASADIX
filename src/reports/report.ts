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
/** A port or a status code is a name, not an amount. */
const plain = (value: unknown) =>
  Number(value).toLocaleString('fa-IR', { useGrouping: false });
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
  R9: 'پاسخ ندادن دامنه',
  R10: 'نزدیک بودن انقضای گواهی',
  R11: 'نبود بکاپ موفق در موعد',
};

/** What the last sample adds to "not ready". */
const NOT_READY: Record<string, string> = {
  crash_loop: ' و پیاپی از نو راه می‌افتد',
  unhealthy: ' و بررسی سلامت آن ناموفق است',
  image_pull: ' و image آن دریافت نمی‌شود',
  config: ' و با تنظیم آن نمی‌شود اجرایش کرد',
  unschedulable: ' و هیچ گره‌ای نمونهٔ دیگری از آن را نمی‌پذیرد',
};

/** What the platform says about a service that does not come up. */
const NO_START: Record<string, { shows: string; next: string }> = {
  crash_loop: {
    shows:
      'سرویس پیاپی از نو راه می‌افتد و بالا نمی‌ماند. علت آن از این داده معلوم نیست.',
    next: 'آخرین لاگ پیش از هر توقف را ببینید.',
  },
  image_pull: {
    shows:
      'سرویس اجرا نمی‌شود، چون image آن دریافت نمی‌شود. اینکه نام آن نادرست است یا دسترسی به مخزن نیست، از این داده معلوم نیست.',
    next: 'نام و برچسب image و دسترسی گره به مخزن آن را بررسی کنید.',
  },
  config: {
    shows:
      'سکو با تنظیم فعلی نمی‌تواند سرویس را اجرا کند. اینکه کدام تنظیم نادرست است، از این داده معلوم نیست.',
    next: 'وجود Secret و ConfigMap سرویس، و دستور اجرای آن را بررسی کنید.',
  },
  unschedulable: {
    shows:
      'هیچ گره‌ای این سرویس را نمی‌پذیرد. اینکه جا کم است یا شرط انتخاب گره برآورده نمی‌شود، از این داده معلوم نیست.',
    next: 'حافظه و پردازندهٔ درخواستی سرویس را با فضای آزاد گره‌ها مقایسه کنید و شرط‌های انتخاب گره را ببینید.',
  },
};

/** How the last check of a domain ended, when no answer came. */
const FAILURES: Record<string, string> = {
  dns: 'نام دامنه پیدا نشده است',
  refused: 'اتصال پذیرفته نشده است',
  closed: 'اتصال پیش از رسیدن پاسخ بسته شده است',
  timeout: 'در مهلت تعیین‌شده پاسخی نرسیده است',
  tls: 'ارتباط امن برقرار نشده است',
};

/** What the samples show about the cause, and what to look at. Never more than that. */
const CAUSES: Record<
  string,
  (port: string) => { shows: string; next: string }
> = {
  off: () => ({
    shows:
      'هیچ نمونه‌ای از سرویس اجرا نمی‌شود، پس کسی نیست که پاسخ بدهد. علت خاموشی از این بررسی معلوم نیست.',
    next: 'کد خروج و آخرین لاگ پیش از توقف را ببینید.',
  }),
  not_ready: () => ({
    shows:
      'سرویس اجرا می‌شود، ولی همهٔ نمونه‌های آن آماده نیستند. علت آماده نشدن معلوم نیست.',
    next: 'نتیجهٔ بررسی سلامت و لاگ نمونه‌ای را که آماده نیست ببینید.',
  }),
  refused: (port) => ({
    // Without one shared port the number is 0.
    shows: `روی پورت ${port === plain(0) ? 'تنظیم‌شدهٔ' : port} سرویس چیزی گوش نمی‌دهد. شاید پورت دامنه نادرست تنظیم شده باشد، یا برنامه فقط روی نشانی داخلی خودش گوش بدهد؛ کدام‌یک، از این داده معلوم نیست.`,
    next: 'پورت تنظیم‌شده برای دامنه را با پورت و نشانی‌ای که برنامه در لاگ خود می‌نویسد مقایسه کنید.',
  }),
  no_address: () => ({
    shows: 'پراکسی برای این دامنه هیچ مقصدی ندارد.',
    next: 'تنظیم دامنه، شبکهٔ مشترک سرویس با پراکسی و سلامت سرویس را بررسی کنید.',
  }),
  timeout: () => ({
    shows: 'اتصال به مقصد بی‌پاسخ مانده است. علت آن معلوم نیست.',
    next: 'شبکهٔ میان پراکسی و سرویس و دیوار آتش را بررسی کنید.',
  }),
  open: () => ({
    shows:
      'اتصال به مقصد برقرار می‌شود. پس خطا از خود برنامه یا از مهلت پراکسی می‌آید؛ کدام‌یک، معلوم نیست.',
    next: 'لاگ برنامه را در زمان همین بررسی‌ها ببینید و زمان پاسخ آن را با مهلت پراکسی مقایسه کنید.',
  }),
  dns: () => ({
    shows:
      'این نام از روی این سرور پیدا نمی‌شود. اینکه در جای دیگر هم پیدا نشود، بررسی نشده است.',
    next: 'رکورد نام دامنه و تاریخ انقضای آن را بررسی کنید.',
  }),
  tls: () => ({
    shows:
      'ارتباط امن این دامنه برقرار نشده است. مشکل گواهی یا چیز دیگری، از این داده معلوم نیست.',
    next: 'گواهی دامنه و لاگ صدور آن در پراکسی را بررسی کنید.',
  }),
  cert_expired: () => ({
    shows:
      'زمان گواهی این دامنه تمام شده است و مرورگرها آن را نمی‌پذیرند. علت تمدید نشدن از این بررسی معلوم نیست.',
    next: 'لاگ تمدید گواهی در پراکسی، و رسیدن درخواست‌های تأیید دامنه به این سرور را بررسی کنید.',
  }),
  cert_early: () => ({
    shows: 'زمان اعتبار گواهی این دامنه هنوز شروع نشده است.',
    next: 'ساعت همین سرور و تاریخ شروع گواهی را بررسی کنید.',
  }),
  cert_name: () => ({
    shows:
      'گواهی‌ای که برای این دامنه داده می‌شود، برای نام دیگری است. ممکن است گواهی خود دامنه هنوز صادر نشده باشد؛ این از این بررسی معلوم نیست.',
    next: 'تنظیم گواهی همین دامنه در پراکسی و لاگ صدور آن را بررسی کنید.',
  }),
  cert_chain: () => ({
    shows:
      'امضاکنندهٔ گواهی این دامنه شناخته‌شده نیست، یا زنجیرهٔ آن کامل نیست. گواهی خودساختهٔ پراکسی هم همین‌طور دیده می‌شود.',
    next: 'کامل بودن زنجیرهٔ گواهی و لاگ صدور آن در پراکسی را بررسی کنید.',
  }),
  proxy: () => ({
    shows:
      'خود پراکسی اتصال را نپذیرفته است، پس این خطا چیزی دربارهٔ برنامه نمی‌گوید.',
    next: 'ببینید پراکسی اجرا می‌شود و روی پورت این دامنه گوش می‌دهد یا نه.',
  }),
};
const NO_CAUSE = {
  shows:
    'علت معلوم نیست: وضعیت مقصد در این دقیقه‌ها دیده نشده یا یکسان نبوده است.',
  next: 'سلامت سرویس، پورت دامنه و لاگ پراکسی را جداگانه بررسی کنید.',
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
      NO_START[String(observed.reason)]?.shows ??
      'علت خاموشی از این داده معلوم نیست. نشانه‌ای هم نیست که کسی آن را عمداً متوقف کرده باشد.',
    next:
      NO_START[String(observed.reason)]?.next ??
      'کد خروج، آخرین لاگ پیش از توقف و آخرین تغییر سرویس را بررسی کنید.',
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
      next:
        NO_START[String(observed.reason)]?.next ??
        'نتیجهٔ بررسی سلامت و آخرین لاگ نمونه‌ای را که آماده نیست ببینید.',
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
  R9: ({ observed, limits }, domain) => {
    const answer =
      FAILURES[String(observed.failure)] ??
      `کد ${plain(observed.status)} برگشته است`;
    const { shows, next } =
      CAUSES[String(observed.cause)]?.(plain(observed.port)) ??
      NO_START[String(observed.cause)] ??
      NO_CAUSE;
    return {
      observed: `دامنهٔ ${domain} در ${count(observed.minutes)} بررسی پیاپی، هر دقیقه یکی، پاسخی از برنامه نداده است. در آخرین بررسی ${answer}.`,
      caution: shows,
      next,
      table: [
        {
          label: 'بررسی ناموفق پیاپی',
          value: count(observed.minutes),
          limit: atLeast(count(limits.domainMinutes)),
        },
      ],
    };
  },
  R10: ({ observed, limits }, domain) => ({
    observed: `گواهی دامنهٔ ${domain} تا ${localTime(String(observed.until))} به وقت تهران اعتبار دارد. در آخرین بررسی ${Number(observed.daysLeft) < 1 ? 'کمتر از یک روز' : `${count(observed.daysLeft)} روز`} از آن مانده بود.`,
    caution:
      'دامنه هنوز کار می‌کند. اینکه تمدید خودکار شکست خورده یا فقط هنوز انجام نشده، از این داده معلوم نیست.',
    next: 'لاگ تمدید گواهی در پراکسی، و رسیدن درخواست‌های تأیید دامنه به این سرور را بررسی کنید.',
    table: [
      {
        label: 'روز کامل مانده تا انقضا',
        value: count(observed.daysLeft),
        limit: `کمتر از ${count(limits.days)}`,
      },
    ],
  }),
  R11: ({ observed, limits }, backup) => {
    const succeeded = observed.succeeded === 1;
    const failed = observed.failed === 1;
    const last = succeeded
      ? `آخرین بکاپ موفق ${backup} در ${localTime(String(observed.lastSuccess))} به وقت تهران بوده است.`
      : `هیچ بکاپ موفقی از ${backup} گزارش نشده است.`;
    const now =
      observed.status === 'late'
        ? `از موعد بکاپ بعدی گذشته${failed ? ' و آخرین اجرا هم شکست خورده است' : ' و خبری از آن نرسیده است'}.`
        : 'آخرین اجرا شکست خورده است.';
    return {
      observed: `${last} ${now}`,
      caution: failed
        ? 'علت شکست از این داده معلوم نیست. سالم بودن بکاپ‌های قبلی هم بررسی نشده است.'
        : 'ممکن است بکاپ گرفته نشده باشد، یا گرفته شده و خبر آن نرسیده باشد. کدام‌یک، از این داده معلوم نیست.',
      next: failed
        ? 'لاگ آخرین اجرای بکاپ و فضای مقصد آن را بررسی کنید.'
        : 'ببینید اجرای زمان‌بندی‌شدهٔ بکاپ روشن است، و فایل تازه‌ای در مقصد هست یا نه.',
      table: [
        {
          label: succeeded
            ? 'ساعت گذشته از آخرین بکاپ موفق'
            : 'ساعت گذشته از آخرین شکست',
          value: count(observed.hours),
          limit: `کمتر از ${count(limits.dueHours)}`,
        },
      ],
    };
  },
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
  CERT_RENEWAL: 'لاگ تمدید گواهی این دامنه را در پراکسی ببینید.',
  BACKUP_RUN: 'لاگ آخرین اجرای بکاپ و فضای مقصد آن را بررسی کنید.',
  BACKUP_SCHEDULE:
    'ببینید زمان‌بندی بکاپ روشن است و با موعد ثبت‌شده می‌خواند یا نه.',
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
  route: 'دامنه',
  storage: 'مصرف دیسک',
  backup: 'بکاپ',
  log: 'لاگ',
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
  not_checked: {
    text: 'بررسی این دامنه ممکن نشده است.',
    next: 'ببینید جمع‌کننده می‌تواند نام دامنه‌ها را پیدا کند یا نه.',
  },
  refusals_unknown: {
    text: 'اتصال‌های بانک نزدیک سقف‌اند، ولی معلوم نیست اتصالی رد شده باشد.',
    next: 'در لاگ بانک دنبال رد شدن اتصال بگردید.',
  },
  no_certificate: {
    text: 'گواهی این دامنه در این دقیقه‌ها دیده نشده است.',
    next: 'اول مشکل خود دامنه را بررسی کنید.',
  },
  no_backup_report: {
    text: 'هیچ خبری از این بکاپ نرسیده است.',
    next: 'ببینید اجرای بکاپ نتیجهٔ خود را به رصدیکس می‌فرستد یا نه.',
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
