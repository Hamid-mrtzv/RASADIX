import type { ReactNode } from 'react';
import { FORMAT } from '../../../language.js';

const { count } = FORMAT.fa;
type Node = ReactNode;

/** Every word of the pages in Persian. The shape of this is the shape of each language. */
export const fa = {
  brand: 'رصدیکس',
  /** Between two items of a list. */
  comma: '، ',
  of: (some: string, all: string) => `${some} از ${all}`,
  unknown: 'معلوم نیست',
  shell: {
    skip: 'رفتن به محتوای اصلی',
    main: 'اصلی',
    services: 'سرویس‌ها',
    incidents: 'رخدادها',
    sources: 'منابع',
    logout: 'خروج',
    operator: 'اپراتور',
    viewer: 'مشاهده‌گر',
    light: 'حالت روشن',
    dark: 'حالت تیره',
    tehran: 'همهٔ زمان‌ها به وقت تهران است.',
  },
  login: {
    title: 'ورود',
    user: 'نام کاربری',
    password: 'گذرواژه',
    show: 'نمایش گذرواژه',
    hide: 'پنهان کردن گذرواژه',
    submit: 'ورود',
    failed: 'نام یا گذرواژه درست نیست.',
  },
  states: { open: 'باز', acknowledged: 'تصدی‌شده', closed: 'بسته' },
  severities: { critical: 'بحرانی', warning: 'هشدار' },
  verdicts: { strong: 'شاهد قوی', context: 'زمینه' },
  opinions: { right: 'درست', wrong: 'نادرست', unsure: 'نامطمئن' },
  subjects: { rules: 'قاعده‌ها', model: 'ترتیب پیشنهادی مدل' },
  actions: {
    opened: 'رخداد باز شد',
    revised: 'نتیجه تغییر کرد',
    acknowledged: 'تصدی',
    closed: 'بستن',
    feedback: 'بازخورد',
  },
  kinds: {
    proxy: 'پراکسی',
    db: 'بانک',
    exit: 'خروج',
    disk: 'دیسک',
    deploy: 'انتشار',
    state: 'وضعیت',
    route: 'دامنه',
    storage: 'مصرف Docker',
    backup: 'بکاپ',
    log: 'کد خطای لاگ',
  },
  fields: {
    total: 'درخواست',
    errors: 'خطا',
    upstream5xx: 'خطای مبدأ',
    gatewayNoOrigin: 'بدون پاسخ مبدأ',
    used: 'اتصال مصرفی',
    capacity: 'ظرفیت',
    rejected: 'اتصال ردشده',
    workload: 'بار کاری',
    exitCode: 'کد خروج',
    planned: 'برنامه‌ریزی‌شده',
    oom: 'کمبود حافظه',
    mount: 'پارتیشن',
    freePct: 'درصد فضای آزاد',
    release: 'انتشار',
    status: 'نتیجه',
    desired: 'نمونهٔ لازم',
    running: 'در حال اجرا',
    ready: 'آماده',
    reason: 'نشانه',
    app: 'نوع برنامه',
    object: 'نشانی در Kubernetes',
    route: 'دامنه',
    tls: 'رمزنگاری‌شده',
    failure: 'علت بی‌پاسخی',
    backend: 'مقصد',
    port: 'پورت',
    image: 'اثر image',
    tag: 'نسخه',
    cert: 'گواهی',
    certFrom: 'آغاز اعتبار گواهی',
    certTo: 'پایان اعتبار گواهی',
    backup: 'بکاپ',
    dueHours: 'مهلت بکاپ بعدی به ساعت',
    endedAt: 'زمان پایان',
  },
  values: {
    true: 'بله',
    false: 'خیر',
    null: 'نامعلوم',
    success: 'موفق',
    failed: 'ناموفق',
    none: 'ندارد',
    crash_loop: 'راه‌اندازی پیاپی',
    image_pull: 'image دریافت نمی‌شود',
    config: 'با این تنظیم اجرا نمی‌شود',
    unschedulable: 'هیچ گره‌ای نمی‌پذیرد',
    unhealthy: 'بررسی سلامت ناموفق',
    unknown: 'نامعلوم',
    other: 'دیگر',
    dns: 'نام پیدا نشد',
    refused: 'اتصال رد شد',
    closed: 'اتصال بی‌پاسخ بسته شد',
    timeout: 'بی‌پاسخ',
    tls: 'ارتباط امن برقرار نشد',
    open: 'اتصال برقرار شد',
    no_address: 'بدون مقصد',
    retired: 'کنار گذاشته شد',
    valid: 'معتبر',
    expired: 'منقضی‌شده',
    early: 'هنوز آغاز نشده',
    name: 'برای نام دیگری صادر شده',
    chain: 'زنجیرهٔ نامعتبر',
  },
  incidents: {
    all: 'همه',
    state: 'وضعیت',
    service: 'سرویس',
    allServices: 'همهٔ سرویس‌ها',
    show: 'نمایش',
    severity: 'شدت',
    problem: 'مشکل',
    last: 'آخرین مدرک',
    staleSource: 'منبع کهنه',
    corrected: 'اصلاح‌شده',
    noMatch: (all: (text: string) => Node) => (
      <>رخدادی با این فیلتر پیدا نشد. {all('نمایش همه')}</>
    ),
    none: (sources: (text: string) => Node) => (
      <>
        رخدادی ثبت نشده است. این به معنی سالم بودن نیست؛ {sources('منابع')} را
        هم ببینید.
      </>
    ),
    older: 'قدیمی‌ترها',
  },
  incident: {
    title: (service: string) => `رخداد ${service}`,
    opened: 'باز شدن',
    lastRelease: 'آخرین انتشار',
    lastSample: 'آخرین نمونه',
    closedAt: 'بسته شدن',
    closeReason: 'علت بستن',
    suggestsClosing:
      'این مشکل‌ها در سه پنجرهٔ آخر دیده نشده‌اند. اگر حل شده‌اند، رخداد را ببندید.',
    seen: 'آنچه دیده شده',
    corrected:
      'دادهٔ دیررس، یافته‌های این رخداد را اصلاح کرد و هیچ‌کدام دیگر برقرار نیست.',
    windows: (windows: number, last: Node) => (
      <>
        {`${count(windows)} بار دیده شده، آخرین `}
        {last}
      </>
    ),
    value: 'مقدار',
    observed: 'مشاهده‌شده',
    limit: 'آستانه',
    next: 'قدم بعدی',
    commands: 'دستورها',
    commandsNote:
      'فقط می‌خوانند. RASADIX آن‌ها را اجرا نمی‌کند؛ خودتان روی سرور اجرا کنید. اگر نام کانتینر فرق دارد، عوضش کنید.',
    copy: 'کپی دستور',
    copied: 'کپی شد',
    evidence: (amount: number) => `${count(amount)} مدرک`,
    eventTime: 'زمان رویداد',
    kind: 'نوع',
    source: 'منبع',
    delay: 'تأخیر ورود',
    seconds: (amount: number) => `${count(amount)} ثانیه`,
    data: 'داده',
    disk: 'وضع دیسک',
    history: 'سابقه',
    historyCut: (amount: number) =>
      `فقط ${count(amount)} مورد آخر نشان داده شده است.`,
    superseded: (amount: number) =>
      `${count(amount)} نتیجهٔ پیشین با دادهٔ دیررس کنار گذاشته شد`,
  },
  trends: {
    gap: 'جای خالی: چیزی اندازه‌گیری نشده است.',
    kinds: {
      db: 'اتصال‌های در حال استفاده',
      disk: 'فضای خالی دیسک',
      proxy: 'درخواست‌های ناموفق',
    },
    needsScript: 'نمودار به جاوااسکریپت نیاز دارد.',
    days: 'رخدادهای ثبت‌شده در هر روز',
    opened: 'باز شده',
  },
  changes: {
    title: 'چه چیزی عوض شده؟',
    note: 'نزدیکی زمانی نشان نمی‌دهد که یکی از این‌ها علت بوده است. ',
    cut: (amount: number) =>
      `فقط ${count(amount)} مورد اول نشان داده شده است. `,
    nothingKnown:
      'نسخه و تعداد نمونهٔ این سرویس در این بازه معلوم نیست. نمونه‌ها فقط چند روز نگه داشته می‌شوند.',
    nothing: (from: Node) => <>از {from} چیزی پیدا نشد. </>,
    versionFrom: (from: Node) => <>نسخه از {from} معلوم است. </>,
    countFrom: (from: Node) => <>تعداد نمونهٔ لازم از {from} معلوم است. </>,
    versionUnknown: 'نسخه در این بازه معلوم نیست. ',
    countUnknown: 'تعداد نمونهٔ لازم در این بازه معلوم نیست. ',
    settings: 'تغییر تنظیم‌ها دیده نمی‌شود.',
    between: (from: Node, to: Node) => (
      <>
        بین {from} و {to}
      </>
    ),
    image: (from: Node, to: Node) => (
      <>
        نسخه از {from} به {to} رسید.
      </>
    ),
    count: (from: number, to: number) =>
      `تعداد نمونهٔ لازم از ${count(from)} به ${count(to)} رسید.`,
    stopped: (workload: Node, code: Node) => (
      <>
        {workload} با کد {code} متوقف شد
      </>
    ),
    times: (amount: number, last: Node) => (
      <>
        {`، ${count(amount)} بار تا `}
        {last}
      </>
    ),
    intentUnknown: '. معلوم نیست کسی آن را خواسته باشد.',
    intended: '. کسی آن را خواسته بود.',
    unintended: '.',
    deploy: (release: Node, success: boolean) => (
      <>
        انتشار {release}
        {success ? ' موفق بود.' : ' ناموفق بود.'}
      </>
    ),
  },
  logs: {
    title: 'خطاهای آشنا در لاگ',
    note: 'فقط کد و تعداد از سرور بیرون می‌آید، نه متن لاگ. این‌ها علت را ثابت نمی‌کنند.',
    line: (label: string, amount: number) => `${label}: ${count(amount)} بار`,
    span: (from: Node, to: Node) => (
      <>
        {from} تا {to}
      </>
    ),
    codes: {
      connection_refused: 'اتصال رد شد',
      too_many_connections: 'اتصال‌ها بیش از ظرفیت بود',
      auth_failed: 'ورود به بانک یا سرویس دیگر پذیرفته نشد',
      disk_full: 'فضای دیسک تمام شد',
      out_of_memory: 'حافظه کم آمد',
      port_in_use: 'پورت از پیش اشغال بود',
      dns: 'نام مقصد پیدا نشد',
      timeout: 'مهلت پاسخ تمام شد',
      permission_denied: 'اجازهٔ دسترسی نبود',
      module_missing: 'ماژول یا کتابخانه‌ای پیدا نشد',
    },
  },
  explanation: {
    title: 'ترتیب پیشنهادی بررسی',
    note: (model: Node) => (
      <>فقط ترتیب از مدل {model} است؛ یافته‌ها و عددها از آن نیامده‌اند.</>
    ),
    none: (reason: string) => `مدل ترتیبی پیشنهاد نداد: ${reason}.`,
    waiting: 'مدل هنوز ترتیبی پیشنهاد نداده است.',
    /** Why the fixed report stands alone. */
    fallbacks: {
      stale: 'نتیجه در این میان تغییر کرد',
      closed: 'رخداد پیش از پاسخ مدل بسته شد',
      no_findings: 'یافته‌ای برای پرسیدن نبود',
      invalid_input: 'دادهٔ یافته برای مدل مناسب نبود',
      too_large: 'مدرک‌ها بیش از حد مجاز بودند',
      quota: 'سقف روزانهٔ درخواست پر شده است',
      model_off: 'مدل خاموش شد',
      timeout: 'مدل به‌موقع پاسخ نداد',
      interrupted: 'درخواست نیمه‌کاره ماند',
      service_error: 'سرویس مدل خطا داد',
      incomplete: 'پاسخ مدل کامل نبود',
      invalid_json: 'پاسخ مدل خوانا نبود',
      invalid_schema: 'پاسخ مدل با قرارداد نمی‌خواند',
      wrong_rules: 'پاسخ مدل با یافته‌ها نمی‌خواند',
      wrong_evidence: 'پاسخ مدل با مدرک‌ها نمی‌خواند',
    },
  },
  act: {
    acknowledge: 'تصدی می‌کنم',
    close: 'بستن رخداد',
    closeReason: 'علت بستن',
    feedback: 'بازخورد',
    legend: {
      rules: 'این تشخیص چطور بود؟',
      model: 'این ترتیب بررسی چطور بود؟',
    },
    note: 'یادداشت (اختیاری)',
    send: 'ثبت بازخورد',
  },
  disks: {
    free: 'فضای آزاد',
    filling: (at: Node) => <>با همین روند، حدود {at} پر می‌شود</>,
    far: 'با همین روند، تا سی روز دیگر پر نمی‌شود',
    full: 'پر شده است',
    steady: 'رو به پر شدن نیست',
    noEstimate: {
      old: 'زمان پر شدن نامعلوم؛ نمونهٔ تازه‌ای نرسیده است',
      short: 'زمان پر شدن نامعلوم؛ هنوز شش ساعت دادهٔ پیوسته نیست',
      unstable: 'زمان پر شدن نامعلوم؛ روند ثابتی ندارد',
    },
    storage: 'مصرف Docker',
    parts: {
      images: 'همهٔ imageها',
      containers: 'لایهٔ نوشتنی کانتینرها',
      volumes: 'فضاهای ماندگار',
      buildCache: 'حافظهٔ ساخت',
    },
    note: 'لاگ کانتینرها در هیچ‌کدام نیست.',
    gigabytes: (amount: number) => `${count(amount)} گیگابایت`,
    megabytes: (amount: number) => `${count(amount)} مگابایت`,
  },
  services: {
    states: {
      broken: 'خراب',
      unknown: 'نامعلوم',
      off: 'خاموش عمدی',
      healthy: 'سالم',
    },
    /** Why nothing certain can be said about a service. */
    reasons: {
      source_silent: 'دادهٔ تازه‌ای از منبع این سرویس نرسیده است',
      removed: 'جمع‌کننده دیگر آن را نمی‌بیند؛ شاید حذف شده باشد',
      few_samples: 'سه دقیقهٔ کامل اخیر آن دیده نشده است',
      desired_unknown: 'معلوم نیست باید در حال اجرا باشد یا نه',
      not_ready_yet: 'در سه دقیقهٔ اخیر همیشه آماده نبوده است',
      domain_missing: 'نتیجهٔ بررسی یکی از دامنه‌های آن کامل نیست',
      refusals_unknown:
        'اتصال‌های بانک نزدیک سقف است و معلوم نیست اتصالی رد شده باشد',
      domain_failing:
        'یکی از دامنه‌های آن در سه دقیقهٔ اخیر همیشه پاسخ نداده است',
    },
    silent: (collector: Node, since: Node) =>
      since ? (
        <>
          جمع‌کنندهٔ {collector} از {since} ساکت است؛ وضعیت سرویس‌هایش نامعلوم است.
        </>
      ) : (
        <>
          جمع‌کنندهٔ {collector} هنوز چیزی نفرستاده است؛ وضعیت سرویس‌هایش نامعلوم
          است.
        </>
      ),
    checkedUntil: (at: Node) => <>بررسی‌شده تا {at}</>,
    filter: 'نمایش بر اساس وضعیت',
    all: 'همه',
    noneInState: 'هیچ سرویسی در این وضعیت نیست.',
    service: 'سرویس',
    state: 'وضعیت',
    why: 'توضیح',
    ready: 'نمونهٔ آماده',
    last: 'آخرین خبر',
    openIncident: 'رخداد باز',
    desiredUnknown: 'نامعلوم',
    none: (sources: (text: string) => Node) => (
      <>
        هیچ سرویسی وضعیت خود را نفرستاده است. این به معنی سالم بودن نیست؛{' '}
        {sources('منابع')} را ببینید.
      </>
    ),
    unwatched: 'بدون گزارش وضعیت اجرا:',
    disk: 'دیسک',
    noDisk: 'نامعلوم؛ در دوازده ساعت اخیر دادهٔ دیسک نرسیده است.',
    backup: 'بکاپ',
    noBackup: 'نامعلوم؛ هیچ بکاپی خبر خود را نفرستاده است.',
    backupStates: {
      succeeded: 'موفق',
      failed: 'آخرین اجرا ناموفق',
      late: 'از موعد گذشته',
    },
    lastSuccess: (at: Node) => <>آخرین موفق {at}</>,
    noSuccess: 'هیچ اجرای موفقی گزارش نشده',
    due: (at: Node) => <>موعد بعدی {at}</>,
    databases: 'اتصال‌های بانک',
    used: 'در حال استفاده',
    connections: (of: string) => `${of} اتصال`,
    refused: (amount: string | null) =>
      amount === null ? 'اتصال ردشده: معلوم نیست' : `اتصال ردشده: ${amount}`,
    certificates: 'گواهی دامنه‌ها',
    until: (at: Node) => <>تا {at}</>,
    checked: 'چه چیزی بررسی می‌شود؟',
    rules: [
      [
        'سالم',
        ': در سه دقیقهٔ کامل اخیر همهٔ نمونه\u200cهای لازم اجرا شده\u200cاند، بررسی سلامت ناموفق نبوده و دامنه\u200cهای شناخته\u200cشده پاسخ داده\u200cاند.',
      ],
      [
        'خراب',
        ': یکی از قاعده\u200cها شاهد قوی دارد. هشدار گواهی و بکاپ، سرویس را خراب نشان نمی\u200cدهند.',
      ],
      ['خاموش عمدی', ': کسی آن را متوقف کرده یا کارش تمام شده است.'],
      [
        'دامنه',
        ': هر دقیقه صفحهٔ اول از همین سرور خواسته می\u200cشود. دامنه\u200cای که جمع\u200cکننده نمی\u200cشناسد بررسی نمی\u200cشود. درستی محتوا و پاسخ ۴۰۴ یا ۵۰۰ خود برنامه هم سنجیده نمی\u200cشود.',
      ],
      [
        'گواهی',
        ': از چهارده روز مانده به انقضا هشدار داده می\u200cشود؛ برای گواهی\u200cهای کوتاه\u200cعمر دیرتر.',
      ],
      [
        'بکاپ',
        ': فقط بکاپی شناخته می\u200cشود که یک بار خبر داده باشد. سالم بودن فایل بررسی نمی\u200cشود.',
      ],
      [
        'بانک',
        ': PostgreSQL نمی\u200cگوید چند اتصال را رد کرده است؛ فقط رد شدن اتصال خود جمع\u200cکننده شمرده می\u200cشود.',
      ],
    ] as [bold: string, text: string][],
  },
  sources: {
    states: {
      fresh: 'تازه',
      stale: 'کهنه',
      irregular: 'بدون نمونهٔ منظم',
      disabled: 'غیرفعال',
    },
    none: 'هنوز هیچ منبعی ثبت نشده است.',
    source: 'منبع',
    state: 'وضعیت',
    last: 'آخرین دریافت',
    never: 'هرگز',
    services: 'سرویس‌ها',
    discovers: 'همه، با کشف خودکار',
    kinds: 'نوع داده',
    missing: (kind: string) => `بدون ${kind}`,
    silences: 'سکوت جمع‌کننده',
    silent: (from: Node, to: Node) => (
      <>
        {from} تا {to}
      </>
    ),
    stillSilent: (from: Node) => <>ساکت از {from}</>,
    scans: 'آخرین ارزیابی',
    noScans: 'هنوز هیچ سرویسی ارزیابی نشده است.',
    service: 'سرویس',
    evaluated: 'ارزیابی‌شده تا',
    rejected: 'ورودی‌های ردشده',
    rejectedNote: (since: Node) => <>شمارش از {since}</>,
    noRejected: (since: Node) => <>از {since} هیچ ورودی‌ای رد نشده است.</>,
    anonymous: 'ناشناس',
    reason: 'علت',
    amount: 'تعداد',
    rejections: {
      unauthorized: 'کلید نامعتبر یا باطل‌شده',
      rate_limited: 'بیش از ده رویداد در ثانیه',
      invalid_event: 'رویداد با قرارداد نمی‌خواند',
      invalid_json: 'متن خوانا نیست',
      too_large: 'بزرگ‌تر از حد مجاز',
      out_of_scope: 'خارج از دامنهٔ منبع',
      too_many_services: 'بیش از ۲۰۰ سرویس در یک ساعت',
      time_range: 'زمان خارج از سی دقیقهٔ اخیر',
      not_minute_start: 'نمونه از ابتدای دقیقه نیست',
      inconsistent_counts: 'شمارش‌ها با هم نمی‌خوانند',
      slot_conflict: 'این دقیقه پیش‌تر گزارش شده است',
      id_conflict: 'شناسهٔ تکراری با محتوای دیگر',
      unavailable: 'بانک اطلاعاتی پاسخ نداد',
    },
    notifications: 'اعلان',
    on: 'روشن',
    off: 'خاموش',
    waiting: 'در صف',
    oldest: 'قدیمی‌ترین در صف',
    failed: 'ناموفق',
    incident: 'رخداد',
    attempts: 'تلاش',
    lastError: 'آخرین خطا',
    deliveries: { queued: 'تلاش دوباره', failed: 'ناموفق' },
    deliveryErrors: {
      timeout: 'مقصد به‌موقع پاسخ نداد',
      unreachable: 'مقصد در دسترس نبود',
      interrupted: 'ارسال نیمه‌کاره ماند',
    },
    model: 'مدل',
    modes: {
      off: 'خاموش',
      fake: 'آزمایشی، بدون شبکه',
      claude: 'روشن',
      ollama: 'روشن (محلی)',
    },
    noKey: 'خاموش، چون کلید آن تنظیم نشده است',
    noOllamaUrl: 'خاموش، چون نشانی آن تنظیم نشده است',
    today: 'درخواست‌های امروز',
    lastResult: 'آخرین نتیجه',
    accepted: 'پذیرفته شد',
  },
  error: {
    title: 'انجام نشد',
    other: 'خطایی پیش آمد. دوباره تلاش کنید.',
    toIncident: 'بازگشت به رخداد',
    toList: 'بازگشت به فهرست',
    request: 'شناسهٔ درخواست',
    messages: {
      forbidden: 'نقش شما اجازهٔ این کار را ندارد.',
      bad_csrf:
        'این فرم دیگر معتبر نیست. صفحه را دوباره باز کنید و تکرار کنید.',
      not_found: 'چیزی با این نشانی پیدا نشد.',
      stale_version:
        'این رخداد پس از باز شدن صفحهٔ شما تغییر کرده و کار شما ثبت نشد. نسخهٔ تازه را ببینید و دوباره تصمیم بگیرید.',
      reason_required: 'برای بستن رخداد، علت را بنویسید.',
      invalid_verdict: 'یکی از سه گزینهٔ بازخورد را انتخاب کنید.',
      no_explanation: 'مدل برای این رخداد پیشنهادی نداده است که ارزیابی شود.',
      invalid_text: 'متن نویسه‌ای دارد که قابل ذخیره نیست.',
      text_too_long: 'متن بلندتر از ۵۰۰ نویسه است.',
      invalid_query: 'فیلتر یا نشانی صفحه معتبر نیست.',
      unavailable: 'بانک اطلاعاتی پاسخ نمی‌دهد. کمی بعد دوباره تلاش کنید.',
    },
  },
};

export type Words = typeof fa;
