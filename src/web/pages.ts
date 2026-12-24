import type { Filling } from '../detection/disk.js';
import type { LogCode } from '../events/event.js';
import type { Change } from '../incidents/around.js';
import type { Disks, Storage } from '../incidents/disks.js';
import type { Overview } from '../incidents/overview.js';
import type {
  IncidentDetail,
  IncidentList,
  Status,
} from '../incidents/read.js';
import { titleOf } from '../reports/report.js';
import { type Html, html } from './html.js';
import { csrfField, layout, number, time, type Viewer } from './layout.js';

const STATES: Record<string, string> = {
  open: 'باز',
  acknowledged: 'تصدی‌شده',
  closed: 'بسته',
};
const SEVERITIES: Record<string, string> = {
  critical: 'بحرانی',
  warning: 'هشدار',
};
const VERDICTS: Record<string, string> = {
  strong: 'شاهد قوی',
  context: 'زمینه',
};
const OPINIONS: Record<string, string> = {
  right: 'درست',
  wrong: 'نادرست',
  unsure: 'نامطمئن',
};
const SUBJECTS: Record<string, string> = {
  rules: 'قاعده‌ها',
  model: 'ترتیب پیشنهادی مدل',
};
const MODES: Record<string, string> = {
  off: 'خاموش',
  fake: 'آزمایشی، بدون شبکه',
  claude: 'روشن',
};
/** Why the fixed report stands alone. */
const FALLBACKS: Record<string, string> = {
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
};
const ACTIONS: Record<string, string> = {
  opened: 'رخداد باز شد',
  revised: 'نتیجه تغییر کرد',
  acknowledged: 'تصدی',
  closed: 'بستن',
  feedback: 'بازخورد',
};
const KINDS: Record<string, string> = {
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
};
const SOURCE_STATES: Record<string, string> = {
  fresh: 'تازه',
  stale: 'کهنه',
  irregular: 'بدون نمونهٔ منظم',
  disabled: 'غیرفعال',
};
const SERVICE_STATES: Record<string, string> = {
  broken: 'خراب',
  unknown: 'نامعلوم',
  off: 'خاموش عمدی',
  healthy: 'سالم',
};
/** Why nothing certain can be said about a service. */
const UNKNOWN: Record<string, string> = {
  source_silent: 'دادهٔ تازه‌ای از منبع این سرویس نرسیده است',
  removed: 'جمع‌کننده دیگر آن را نمی‌بیند؛ شاید حذف شده باشد',
  few_samples: 'سه دقیقهٔ کامل اخیر آن دیده نشده است',
  desired_unknown: 'معلوم نیست باید در حال اجرا باشد یا نه',
  not_ready_yet: 'در سه دقیقهٔ اخیر همیشه آماده نبوده است',
  domain_missing: 'نتیجهٔ بررسی یکی از دامنه‌های آن کامل نیست',
  refusals_unknown:
    'اتصال‌های بانک نزدیک سقف است و معلوم نیست اتصالی رد شده باشد',
  domain_failing: 'یکی از دامنه‌های آن در سه دقیقهٔ اخیر همیشه پاسخ نداده است',
};
const REJECTIONS: Record<string, string> = {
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
};
const DELIVERIES: Record<string, string> = {
  queued: 'تلاش دوباره',
  failed: 'ناموفق',
};
const DELIVERY_ERRORS: Record<string, string> = {
  timeout: 'مقصد به‌موقع پاسخ نداد',
  unreachable: 'مقصد در دسترس نبود',
  interrupted: 'ارسال نیمه‌کاره ماند',
};
const FIELDS: Record<string, string> = {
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
};
const VALUES: Record<string, string> = {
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
};
/** Known errors in a log. The log itself never leaves its server. */
const LOG_CODES: Record<LogCode, string> = {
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
};
const BACKUP_STATES: Record<string, string> = {
  succeeded: 'موفق',
  failed: 'آخرین اجرا ناموفق',
  late: 'از موعد گذشته',
};
const NO_ESTIMATE: Record<string, string> = {
  old: 'نامعلوم؛ نمونهٔ تازه‌ای نرسیده است',
  short: 'نامعلوم؛ هنوز شش ساعت دادهٔ پیوسته نیست',
  unstable: 'نامعلوم؛ روند ثابتی ندارد',
};

const tag = (kind: string, words: Record<string, string>) =>
  html`<span class="tag ${kind}">${words[kind] ?? kind}</span>`;

const options = (choices: [value: string, label: string][], selected: string) =>
  choices.map(([value, label]) =>
    value === selected
      ? html`<option value="${value}" selected>${label}</option>`
      : html`<option value="${value}">${label}</option>`,
  );

export function loginPage(csrf: string, failed = false): string {
  return layout(
    'ورود',
    html`<section class="card login"><h1>ورود</h1>
${failed && html`<p role="alert">نام یا گذرواژه درست نیست.</p>`}
<form class="stack" method="post" action="/session">${csrfField(csrf)}
<label>نام کاربری<input name="login" dir="ltr" autocomplete="username" required autofocus></label>
<label>گذرواژه<input name="password" type="password" dir="ltr" autocomplete="current-password" required></label>
<button>ورود</button></form></section>`,
  );
}

export function listPage(
  { items, next }: IncidentList,
  services: string[],
  filter: { state: string; service: string },
  viewer: Viewer,
): string {
  const { state, service } = filter;
  const more =
    next && new URLSearchParams({ state, service, cursor: next }).toString();
  return layout(
    'رخدادها',
    html`<h1>رخدادها</h1>
<form class="row" method="get" action="/">
<label>وضعیت<select name="state">${options([['', 'همه'], ...Object.entries(STATES)], state)}</select></label>
<label>سرویس<select name="service">${options([['', 'همه'], ...services.map((name): [string, string] => [name, name])], service)}</select></label>
<button>نمایش</button></form>
${
  items.length
    ? html`<div class="scroll"><table>
<thead><tr><th scope="col">سرویس</th><th scope="col">شدت</th><th scope="col">وضعیت</th><th scope="col">اولین مدرک</th><th scope="col">آخرین مدرک</th><th scope="col">تکرار</th></tr></thead>
<tbody>${items.map(
        (item) => html`<tr>
<th scope="row"><a href="/incidents/${item.id}"><bdi>${item.service}</bdi></a> <span class="muted"><bdi>${item.env}</bdi></span>
${item.staleSource && html`<br><span class="tag stale">منبع کهنه</span>`}</th>
<td>${item.severity ? tag(item.severity, SEVERITIES) : 'اصلاح‌شده'}</td><td>${STATES[item.state]}</td>
<td>${item.firstEvidenceAt && time(item.firstEvidenceAt)}</td><td>${item.lastEvidenceAt && time(item.lastEvidenceAt)}</td><td>${number(item.windows)}</td></tr>`,
      )}</tbody></table></div>`
    : state || service
      ? html`<p class="card">رخدادی با این فیلتر پیدا نشد. <a href="/">نمایش همه</a></p>`
      : html`<p class="card">رخدادی ثبت نشده است. این به معنی سالم بودن سرویس‌ها نیست؛ <a href="/sources">رسیدن داده از منابع</a> را هم ببینید.</p>`
}
${more && html`<p><a href="/?${more}">قدیمی‌ترها</a></p>`}`,
    viewer,
  );
}

export function incidentPage(incident: IncidentDetail, viewer: Viewer): string {
  const { id, report, findings } = incident;
  return layout(
    `رخداد ${incident.service}`,
    html`<h1>رخداد <bdi>${incident.service}</bdi> <span class="muted"><bdi>${incident.env}</bdi></span></h1>
<dl class="card facts">
${fact('وضعیت', STATES[incident.state])}
${fact('نسخه', number(incident.version))}
${incident.severity && fact('بیشترین شدت', tag(incident.severity, SEVERITIES))}
${fact('زمان باز شدن', time(incident.openedAt))}
${incident.firstEvidenceAt && fact('اولین مدرک', time(incident.firstEvidenceAt))}
${incident.lastEvidenceAt && fact('آخرین مدرک', time(incident.lastEvidenceAt))}
${incident.lastRelease && fact('آخرین انتشار', html`<bdi>${incident.lastRelease.release}</bdi>، ${time(incident.lastRelease.at)}`)}
${incident.lastSampleAt && fact('آخرین نمونهٔ رسیده', time(incident.lastSampleAt))}
${incident.evaluatedThrough && fact('ارزیابی‌شده تا', time(incident.evaluatedThrough))}
${incident.closedAt && fact('زمان بستن', time(incident.closedAt))}
${incident.closeReason && fact('علت بستن', html`<bdi>${incident.closeReason}</bdi>`)}
</dl>
${incident.suggestsClosing && html`<p class="card" role="status">مشکل‌های این رخداد در سه پنجرهٔ آخر دیده نشده‌اند. اگر مشکل حل شده، می‌توانید رخداد را ببندید.</p>`}
<h2>آنچه دیده شده</h2>
${findings.length === 0 && html`<p class="card">دادهٔ دیررس، یافته‌های این رخداد را اصلاح کرد و هیچ‌کدام دیگر برقرار نیست.</p>`}
${report.items.map((item, index) => problem(item, findings[index]))}
${incident.changes && timeline(incident.changes)}
${incident.logCodes.length > 0 && logCodes(incident.logCodes)}
${incident.disks && html`<h2>وضع دیسک</h2>${disks(incident.disks)}`}
${
  report.unknown.length > 0 &&
  html`<h2>آنچه معلوم نیست</h2><ul class="card">${report.unknown.map(
    ({ title, resource, text, next }) =>
      html`<li><strong>${title}</strong> (<bdi>${resource}</bdi>): ${text}<br><strong>بررسی بعدی:</strong> ${next}</li>`,
  )}</ul>`
}
${report.explanation && explanation(report.explanation)}
${viewer.user.role === 'operator' && actions(id, incident, viewer.csrf)}
<h2>سابقه</h2>
${incident.historyCut && html`<p>فقط ${number(incident.history.length)} مورد آخر نشان داده شده است.</p>`}
<div class="scroll"><table><thead><tr><th scope="col">زمان</th><th scope="col">عامل</th><th scope="col">کار</th><th scope="col">توضیح</th></tr></thead>
<tbody>${incident.history.map(
      ({ at, actor, action, detail }) => html`<tr><td>${time(at)}</td>
<td>${actor === 'system' ? 'سامانه' : html`<bdi>${actor}</bdi>`}</td><td>${ACTIONS[action] ?? action}</td>
<td>${detail.about && `${SUBJECTS[String(detail.about)]}: `}${OPINIONS[String(detail.verdict)]} <bdi>${detail.reason ?? detail.note}</bdi>${Number(detail.superseded) > 0 && html` ${number(Number(detail.superseded))} نتیجهٔ پیشین با دادهٔ دیررس کنار گذاشته شد`}</td></tr>`,
    )}</tbody></table></div>`,
    viewer,
  );
}

/** Said beside an incident, never as its cause. */
const timeline = ({
  from,
  to,
  knownFrom,
  items,
  cut,
}: NonNullable<IncidentDetail['changes']>) => html`<h2>چه چیزی عوض شده؟</h2>
<section class="card" data-changes="${items.length}">
<p>از ${time(from)} تا ${time(to)}. نزدیکی زمانی نشان نمی‌دهد که یکی از این‌ها علت بوده است.</p>
${items.length > 0 && html`<ul>${items.map((item) => html`<li data-change="${item.type}">${when(item)}: ${change(item)}</li>`)}</ul>`}
${cut && html`<p>فقط ${number(items.length)} مورد اول نشان داده شده است.</p>`}
<p class="muted">${
  !knownFrom.version && !knownFrom.count
    ? 'نسخه و تعداد نمونهٔ این سرویس در این بازه معلوم نیست. نمونه‌ها فقط چند روز نگه داشته می‌شوند.'
    : html`${items.length === 0 && 'چیزی پیدا نشد. '}${known('نسخه', knownFrom.version)} ${known('تعداد نمونهٔ لازم', knownFrom.count)} تغییر تنظیم‌ها دیده نمی‌شود.`
}</p></section>`;

const known = (what: string, from: Date | null) =>
  from
    ? html`${what} از ${time(from)} معلوم است.`
    : html`${what} در این بازه معلوم نیست.`;

/** Samples come every minute. After a longer silence nobody knows when it changed. */
const when = (it: Change) =>
  'before' in it && it.at.getTime() - it.before.getTime() > 2 * 60_000
    ? html`بین ${time(it.before)} و ${time(it.at)}`
    : time(it.at);

const change = (it: Change) => {
  switch (it.type) {
    case 'image': {
      // One tag may name two builds. Only then the image itself has to be shown.
      const same = it.from.tag === it.to.tag;
      const name = ({ tag, image }: typeof it.from) =>
        html`<bdi>${tag && !same ? tag : tag ? `${tag} (${image})` : image}</bdi>`;
      return html`نسخه از ${name(it.from)} به ${name(it.to)} رسید.`;
    }
    case 'count':
      return html`تعداد نمونهٔ لازم از ${number(it.from)} به ${number(it.to)} رسید.`;
    case 'stops':
      return html`<bdi>${it.workload}</bdi> با کد <bdi>${it.exitCode}</bdi> متوقف شد${it.count > 1 && html`، ${number(it.count)} بار تا ${time(it.last)}`}. ${it.planned === null ? 'معلوم نیست کسی آن را خواسته باشد.' : it.planned && 'کسی آن را خواسته بود.'}`;
    case 'deploy':
      return html`انتشار <bdi>${it.release}</bdi> ${it.success ? 'موفق' : 'ناموفق'} بود.`;
  }
};

const logCodes = (
  codes: IncidentDetail['logCodes'],
) => html`<h2>خطاهای آشنا در لاگ</h2>
<section class="card"><p>فقط کد و تعداد خطا از سرور بیرون آمده است، نه متن لاگ. این‌ها زمینه‌اند و علت را ثابت نمی‌کنند.</p>
<ul>${codes.map(
  ({ code, count, first, last }) =>
    html`<li data-log="${code}">${LOG_CODES[code] ?? code}: ${number(count)} بار، از ${time(first)} تا ${time(last)}</li>`,
)}</ul>
<p class="muted">فقط چند خطای آشنا شمرده می‌شوند، آن هم در پانصد خط آخر هر دقیقه‌ای که سرویس مشکل داشته است.</p></section>`;

const GB = 1_000_000_000;
const size = (bytes: number) =>
  bytes >= GB || bytes === 0
    ? `${number(bytes / GB)} گیگابایت`
    : `${number(bytes / 1_000_000)} مگابایت`;
const STORAGE: Record<keyof Storage, string> = {
  images: 'همهٔ imageها',
  containers: 'لایهٔ نوشتنی کانتینرها',
  volumes: 'فضاهای ماندگار',
  buildCache: 'حافظهٔ ساخت',
};

const full = (it: Filling) => {
  switch (it.state) {
    case 'filling':
      return html`با همین روند، حدود ${time(it.at)}`;
    case 'far':
      return 'با همین روند، بیش از سی روز دیگر';
    case 'full':
      return 'پر شده است';
    case 'steady':
      return 'در ساعت‌های اخیر تغییر محسوسی به سوی پر شدن نداشته است';
    case 'unknown':
      return NO_ESTIMATE[it.reason];
  }
};

const disks = ({ mounts, storage }: Disks) => html`${
  mounts.length > 0 &&
  html`<div class="scroll"><table>
<thead><tr><th scope="col">پارتیشن</th><th scope="col">فضای آزاد</th><th scope="col">چه وقت پر می‌شود؟</th><th scope="col">آخرین نمونه</th></tr></thead>
<tbody>${mounts.map(
    ({ env, service: name, mount, freePct, at, full: when }) =>
      html`<tr data-disk="${mount}" data-full="${when.state}"><th scope="row"><bdi>${mount}</bdi> <span class="muted"><bdi>${name}</bdi> <bdi>${env}</bdi></span></th><td>${number(freePct)}٪</td><td>${full(when)}</td><td>${time(at)}</td></tr>`,
  )}</tbody></table></div>`
}
${storage.map(
  (it) => html`<section class="card" data-storage="${it.service}">
<h3>سهم Docker از دیسک <bdi>${it.service}</bdi> <span class="muted"><bdi>${it.env}</bdi></span></h3>
<dl class="facts">${(Object.keys(STORAGE) as (keyof Storage)[]).map((part) => fact(STORAGE[part], size(it[part])))}${fact('زمان اندازه‌گیری', time(it.at))}</dl>
<p class="muted">این عددها را خود Docker می‌دهد. لاگ کانتینرها در هیچ‌کدام نیست و جدا دیسک می‌گیرد.</p></section>`,
)}`;

export function statusPage(
  {
    services,
    collectors,
    unwatched,
    windowEnd,
    disks: space,
    certificates,
    backups,
    databases,
  }: Overview,
  viewer: Viewer,
): string {
  const count = (state: string) =>
    services.filter((service) => service.state === state).length;
  return layout(
    'سرویس‌ها',
    html`<h1>سرویس‌ها</h1>
${collectors
  .filter(({ silent }) => silent)
  .map(
    ({ id, lastSeenAt }) =>
      html`<p class="card" role="alert">جمع‌کنندهٔ <bdi>${id}</bdi> ${lastSeenAt ? html`از ${time(lastSeenAt)} ساکت است` : 'هنوز چیزی نفرستاده است'}. تا وقتی برنگردد، وضعیت سرویس‌های آن نامعلوم است.</p>`,
  )}
${
  services.length
    ? html`<dl class="card facts">${Object.entries(SERVICE_STATES).map(
        ([state]) => fact(tag(state, SERVICE_STATES), number(count(state))),
      )}
${fact('بررسی‌شده تا', time(windowEnd))}</dl>
<div class="scroll"><table>
<thead><tr><th scope="col">سرویس</th><th scope="col">وضعیت</th><th scope="col">توضیح</th><th scope="col">نمونهٔ آماده</th><th scope="col">آخرین خبر</th></tr></thead>
<tbody>${services.map(service)}</tbody></table></div>`
    : html`<p class="card">هیچ سرویسی وضعیت خود را نفرستاده است. این به معنی سالم بودن نیست؛ <a href="/sources">منابع</a> را ببینید.</p>`
}
${unwatched.length > 0 && html`<p class="muted">از این‌ها دادهٔ دیگری می‌رسد، ولی وضعیت اجرایشان گزارش نمی‌شود: ${unwatched.map(({ env, service: name }) => html`<bdi>${name}</bdi> <span class="muted"><bdi>${env}</bdi></span> `)}</p>`}
<h2>دیسک</h2>
${space.mounts.length + space.storage.length ? disks(space) : html`<p class="card">در دوازده ساعت اخیر دادهٔ دیسک نرسیده است؛ پس وضع آن نامعلوم است.</p>`}
<h2>بکاپ</h2>
${
  backups.length
    ? html`<div class="scroll"><table>
<thead><tr><th scope="col">بکاپ</th><th scope="col">وضعیت</th><th scope="col">آخرین موفق</th><th scope="col">آخرین ناموفق</th><th scope="col">موعد موفق بعدی</th></tr></thead>
<tbody>${backups.map(
        (it) =>
          html`<tr data-backup="${it.backup}" data-state="${it.state}"><th scope="row"><bdi>${it.backup}</bdi> <span class="muted"><bdi>${it.service}</bdi> <bdi>${it.env}</bdi></span></th><td>${tag(it.state, BACKUP_STATES)}</td><td>${it.lastSuccessAt ? time(it.lastSuccessAt) : 'گزارش نشده'}</td><td>${it.lastFailureAt ? time(it.lastFailureAt) : 'گزارش نشده'}</td><td>${time(it.dueAt)}</td></tr>`,
      )}</tbody></table></div>`
    : html`<p class="card">هیچ بکاپی خبر خود را نفرستاده است. این یعنی معلوم نیست بکاپی گرفته می‌شود یا نه.</p>`
}
${
  databases.length > 0 &&
  html`<h2>اتصال‌های بانک</h2><div class="scroll"><table>
<thead><tr><th scope="col">بانک</th><th scope="col">اتصال باز</th><th scope="col">اتصال ردشده در آن دقیقه</th><th scope="col">آخرین نمونه</th></tr></thead>
<tbody>${databases.map(
    ({ env, service: name, used, capacity, rejected, at }) =>
      html`<tr data-database="${name}"><th scope="row"><bdi>${name}</bdi> <span class="muted"><bdi>${env}</bdi></span></th><td>${number(used)} از ${number(capacity)}</td><td>${rejected === null ? 'معلوم نیست' : number(rejected)}</td><td>${time(at)}</td></tr>`,
  )}</tbody></table></div>`
}
${
  certificates.length > 0 &&
  html`<h2>گواهی دامنه‌ها</h2><div class="scroll"><table>
<thead><tr><th scope="col">دامنه</th><th scope="col">گواهی</th><th scope="col">پایان اعتبار</th></tr></thead>
<tbody>${certificates.map(
    ({ env, route, cert, until }) =>
      html`<tr data-cert="${cert}"><th scope="row"><bdi>${route}</bdi> <span class="muted"><bdi>${env}</bdi></span></th><td>${VALUES[String(cert)]}</td><td>${until ? time(until) : 'نامعلوم'}</td></tr>`,
  )}</tbody></table></div>`
}
<h2>چه چیزی بررسی می‌شود؟</h2>
<ul class="card">
<li><strong>سالم</strong> یعنی در سه دقیقهٔ کامل اخیر، همهٔ نمونه‌های لازم اجرا می‌شدند و بررسی سلامت آن‌ها، اگر تعریف شده باشد، ناموفق نبوده است. اگر دامنه‌ای از سرویس شناخته شده باشد، در هر سه دقیقه پاسخ داده است.</li>
<li><strong>خراب</strong> یعنی یکی از قاعده‌ها شاهد قوی دارد: خاموشی، آماده نبودن، توقف پیاپی، کمبود حافظه یا دیسک، فشار اتصال بانک، خطای دروازه یا پاسخ ندادن دامنه.</li>
<li><strong>خاموش عمدی</strong> یعنی کسی آن را متوقف کرده یا کارش تمام شده است.</li>
<li>از هر دامنهٔ شناخته‌شده هر دقیقه یک بار صفحهٔ اول خواسته می‌شود، آن هم از روی همین سرور. دامنه‌ای که جمع‌کننده نمی‌شناسد بررسی نمی‌شود، و کنار سرویسش هم چیزی دربارهٔ آن نوشته نمی‌شود.</li>
<li>گواهی هر دامنهٔ رمزنگاری‌شده همان‌جا دیده می‌شود. از چهارده روز مانده به انقضا هشدار داده می‌شود و برای گواهی‌های کوتاه‌عمر دیرتر. اگر رخدادش را ببندید، برای همان گواهی رخداد تازه‌ای باز نمی‌شود. این هشدار و هشدار بکاپ، سرویس را خراب نشان نمی‌دهند.</li>
<li>فقط بکاپی شناخته می‌شود که دست‌کم یک بار خبر داده باشد. سالم بودن فایل آن بررسی نمی‌شود.</li>
<li>اگر بانکی به جمع‌کننده معرفی شده باشد، تعداد اتصال‌های آن هر دقیقه شمرده می‌شود. PostgreSQL نمی‌گوید چند اتصال را رد کرده است. فقط وقتی اتصال خود جمع‌کننده رد شود، یک مورد ثبت می‌شود.</li>
<li>زمان پر شدن دیسک فقط با دست‌کم شش ساعت دادهٔ پیوسته و روند ثابت گفته می‌شود.</li>
<li>درستی محتوای پاسخ بررسی نمی‌شود. پاسخ ۴۰۴ یا ۵۰۰ خود برنامه، خرابی دامنه حساب نمی‌شود.</li>
</ul>`,
    viewer,
  );
}

const service = (row: Overview['services'][number]) => {
  const why = row.rules.length
    ? row.rules.map(titleOf).join('، ')
    : UNKNOWN[String(row.reason)];
  return html`<tr data-service="${row.service}" data-state="${row.state}"><th scope="row"><bdi>${row.service}</bdi> <span class="muted"><bdi>${row.env}</bdi></span></th>
<td>${tag(row.state, SERVICE_STATES)}</td>
<td class="why">${why}${row.incidentId && html` <a href="/incidents/${row.incidentId}">رخداد باز</a>`}${row.notices.length > 0 && html`<br><span class="tag warning">${row.notices.map(titleOf).join('، ')}</span>`}</td>
<td>${row.ready !== null && html`${number(row.ready)} از ${row.desired === null ? 'نامعلوم' : number(row.desired)}`}</td>
<td>${row.lastSampleAt && time(row.lastSampleAt)}</td></tr>`;
};

const fact = (label: Html | string, value: Html | string | undefined) =>
  html`<div><dt>${label}</dt><dd>${value}</dd></div>`;

const problem = (
  item: IncidentDetail['report']['items'][number],
  finding: IncidentDetail['findings'][number] | undefined,
) => html`<article class="card">
<h3>${item.title} <span class="muted"><bdi>${item.resource}</bdi></span></h3>
${finding && html`<p>${tag(finding.severity, SEVERITIES)} <span class="muted">${VERDICTS[finding.verdict]}، ${number(finding.windows)} پنجره، آخرین پنجره تا ${time(finding.windowEnd)}</span></p>`}
<p>${item.observed}</p>
<p>${item.caution}</p>
<table><thead><tr><th scope="col">مقدار</th><th scope="col">مشاهده‌شده</th><th scope="col">آستانه</th></tr></thead>
<tbody>${item.table.map(
  ({ label, value, limit }) =>
    html`<tr><th scope="row">${label}</th><td>${value}</td><td>${limit}</td></tr>`,
)}</tbody></table>
<p><strong>بررسی بعدی:</strong> ${item.next}</p>
${
  item.commands.length > 0 &&
  html`<details><summary>دستور برای همین بررسی</summary>
<p>این دستورها فقط می‌خوانند. RASADIX آن‌ها را اجرا نمی‌کند؛ خودتان روی سرور اجرا کنید. اگر برای کانتینر نام دلخواه گذاشته‌اید، نام آن را در دستور جایگزین کنید.</p>
${item.commands.map(({ about, command }) => html`<p>${about}</p><pre dir="ltr"><code>${command}</code></pre>`)}</details>`
}
${finding && evidence(finding.evidence)}
</article>`;

const explanation = ({
  state,
  reason,
  model,
  items,
}: NonNullable<IncidentDetail['report']['explanation']>) =>
  state === 'accepted'
    ? html`<h2>ترتیب پیشنهادی بررسی</h2><section class="card" data-explanation>
<p class="muted">این ترتیب پیشنهاد مدل <bdi>${model}</bdi> است. یافته‌ها، عددها و متن بررسی‌ها از مدل نیامده‌اند.</p>
<ol class="steps">${items.map(({ title, text }) => html`<li><strong>${title}:</strong> ${text}</li>`)}</ol></section>`
    : html`<p class="muted" data-explanation>${
        state === 'fallback'
          ? `مدل ترتیبی پیشنهاد نداد: ${FALLBACKS[String(reason)] ?? reason}.`
          : 'مدل هنوز ترتیبی پیشنهاد نداده است.'
      } گزارش بالا کامل است و به مدل نیاز ندارد.</p>`;

const TIMES = ['certFrom', 'certTo', 'endedAt'];
/** Names somebody gave. They may look like a word of ours. */
const OWN = ['tag', 'backup', 'workload', 'release', 'mount', 'route'];
const evidence = (items: IncidentDetail['findings'][number]['evidence']) =>
  html`<details><summary>${number(items.length)} مدرک</summary>
<div class="scroll"><table><thead><tr><th scope="col">زمان رویداد</th><th scope="col">نوع</th><th scope="col">منبع</th><th scope="col">تأخیر ورود</th><th scope="col">داده</th></tr></thead>
<tbody>${items.map(
    ({ at, kind, source, delaySeconds, data }) =>
      html`<tr><td>${time(at)}</td><td>${KINDS[kind]}</td><td><bdi>${source}</bdi></td><td>${number(delaySeconds)} ثانیه</td>
<td>${Object.entries(data).map(
        ([name, value]) =>
          html`<span>${FIELDS[name] ?? name}: <bdi>${typeof value === 'number' && !['port', 'status'].includes(name) ? number(value) : TIMES.includes(name) ? time(String(value)) : ((!OWN.includes(name) && VALUES[String(value)]) || String(value))}</bdi></span> `,
      )}</td></tr>`,
  )}</tbody></table></div></details>`;

const actions = (
  id: string,
  { state, version, report }: IncidentDetail,
  csrf: string,
) => {
  const form = (action: string, body: Html) =>
    html`<form class="card stack" method="post" action="/v1/incidents/${id}/${action}">${csrfField(csrf)}
<input type="hidden" name="version" value="${version}">${body}</form>`;
  return html`<h2>اقدام</h2><div class="actions">
${state === 'open' && form('ack', html`<h3>تصدی</h3><p>به تیم نشان می‌دهد که کسی پیگیر این رخداد است.</p><button>تصدی می‌کنم</button>`)}
${
  state !== 'closed' &&
  form(
    'close',
    html`<h3>بستن</h3><label>علت بستن<input name="reason" maxlength="500" required></label><button>بستن رخداد</button>`,
  )
}
${form('feedback', opinion('rules', 'بازخورد دربارهٔ تشخیص', 'تشخیص قاعده‌ها'))}
${report.mode === 'model' && form('feedback', opinion('model', 'بازخورد دربارهٔ پیشنهاد مدل', 'ترتیب و بررسی پیشنهادی'))}</div>`;
};

const opinion = (about: string, title: string, legend: string) =>
  html`<h3>${title}</h3><input type="hidden" name="about" value="${about}">
<fieldset><legend>${legend}</legend>${Object.entries(OPINIONS).map(
    ([value, label]) =>
      html`<label><input type="radio" name="verdict" value="${value}" required>${label}</label>`,
  )}</fieldset>
<label>یادداشت (اختیاری)<textarea name="note" rows="2" maxlength="500"></textarea></label><button>ثبت بازخورد</button>`;

export function sourcesPage(
  { sources, silences, scans, rejected, notifications, model }: Status,
  viewer: Viewer,
): string {
  return layout(
    'منابع',
    html`<h1>منابع</h1>
<p>منبعی که باید هر دقیقه نمونه بفرستد و بیش از سه دقیقه ساکت مانده، کهنه است. انتشار و خروج نشانهٔ زنده بودن نیستند.</p>
<div class="scroll"><table><thead><tr><th scope="col">منبع</th><th scope="col">وضعیت</th><th scope="col">آخرین دریافت</th><th scope="col">محیط</th><th scope="col">سرویس‌ها</th><th scope="col">نوع داده</th></tr></thead>
<tbody>${sources.map(
      ({ id, status, lastSeenAt, scope, missing }) =>
        html`<tr data-source="${id}" data-state="${status}"><th scope="row"><bdi>${id}</bdi></th><td>${tag(status, SOURCE_STATES)}${missing.map(
          ({ service, kind }) =>
            html`<br><span class="muted" data-missing="${service}/${kind}">بدون ${KINDS[kind] ?? kind}${service !== '*' && html`: <bdi>${service}</bdi>`}</span>`,
        )}</td>
<td>${lastSeenAt ? time(lastSeenAt) : 'هرگز'}</td><td><bdi>${scope.env}</bdi></td><td>${scope.services.includes('*') ? 'همه، با کشف خودکار' : html`<bdi>${scope.services.join(', ')}</bdi>`}</td>
<td>${scope.kinds.map((kind) => KINDS[kind] ?? kind).join('، ')}</td></tr>`,
    )}</tbody></table></div>
${
  silences.length > 0 &&
  html`<h2>سکوت جمع‌کننده</h2>
<div class="scroll"><table><thead><tr><th scope="col">جمع‌کننده</th><th scope="col">آخرین خبر پیش از سکوت</th><th scope="col">پایان</th></tr></thead>
<tbody>${silences.map(
    ({ sourceId, startedAt, endedAt }) =>
      html`<tr data-silence="${endedAt ? 'over' : 'open'}"><th scope="row"><bdi>${sourceId}</bdi></th><td>${time(startedAt)}</td><td>${endedAt ? time(endedAt) : 'هنوز ساکت است'}</td></tr>`,
  )}</tbody></table></div>`
}
<h2>آخرین ارزیابی</h2>
${
  scans.length
    ? html`<div class="scroll"><table><thead><tr><th scope="col">سرویس</th><th scope="col">محیط</th><th scope="col">ارزیابی‌شده تا</th></tr></thead>
<tbody>${scans.map(
        ({ service, env, watermark }) =>
          html`<tr><th scope="row"><bdi>${service}</bdi></th><td><bdi>${env}</bdi></td><td>${time(watermark)}</td></tr>`,
      )}</tbody></table></div>`
    : html`<p class="card">هنوز هیچ سرویسی ارزیابی نشده است.</p>`
}
<h2>ورودی‌های ردشده</h2>
<p>شمارش از ${time(rejected.since)}، زمان آخرین شروع برنامه، است.</p>
${
  rejected.items.length
    ? html`<div class="scroll"><table><thead><tr><th scope="col">منبع</th><th scope="col">علت</th><th scope="col">تعداد</th></tr></thead>
<tbody>${rejected.items.map(
        ({ source, code, count }) =>
          html`<tr data-rejected="${code}"><th scope="row">${source ? html`<bdi>${source}</bdi>` : 'ناشناس'}</th><td>${REJECTIONS[code] ?? html`<bdi>${code}</bdi>`}</td><td>${number(count)}</td></tr>`,
      )}</tbody></table></div>`
    : html`<p class="card">هیچ ورودی‌ای رد نشده است.</p>`
}
<h2>اعلان</h2>
<dl class="card facts" data-notifications="${notifications.on ? 'on' : 'off'}">
${fact('وضعیت', notifications.on ? 'روشن' : 'خاموش')}
${fact('در صف', number(notifications.waiting))}
${notifications.oldest && fact('قدیمی‌ترین در صف', time(notifications.oldest))}
${fact('ناموفق', number(notifications.failed))}
</dl>
${
  notifications.problems.length > 0 &&
  html`<div class="scroll"><table><thead><tr><th scope="col">رخداد</th><th scope="col">وضعیت</th><th scope="col">تلاش</th><th scope="col">آخرین خطا</th></tr></thead>
<tbody>${notifications.problems.map(
    ({ incidentId, state, attempts, error }) =>
      html`<tr data-notification="${state}"><th scope="row">${incidentId ? html`<a href="/incidents/${incidentId}"><bdi>${incidentId.slice(0, 8)}</bdi></a>` : 'سکوت جمع‌کننده'}</th><td>${tag(state, DELIVERIES)}</td><td>${number(attempts)}</td><td>${DELIVERY_ERRORS[String(error)] ?? html`<bdi>${error}</bdi>`}</td></tr>`,
  )}</tbody></table></div>`
}
<h2>مدل</h2>
<p>مدل فقط ترتیب بررسی‌ها را پیشنهاد می‌کند و گزارش بدون آن کامل است.</p>
<dl class="card facts" data-model="${model.name ?? 'off'}">
${fact('وضعیت', model.name || model.mode === 'off' ? MODES[model.mode] : 'خاموش، چون کلید آن تنظیم نشده است')}
${fact('درخواست‌های امروز', html`${number(model.usedToday)} از ${number(model.perDay)}`)}
${fact('در صف', number(model.waiting))}
${model.oldest && fact('قدیمی‌ترین در صف', time(model.oldest))}
${model.last?.finishedAt && fact('آخرین نتیجه', html`${model.last.reason ? (FALLBACKS[model.last.reason] ?? model.last.reason) : 'پذیرفته شد'}، ${time(model.last.finishedAt)}`)}
</dl>`,
    viewer,
  );
}
