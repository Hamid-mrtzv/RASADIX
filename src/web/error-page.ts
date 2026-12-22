import { html } from './html.js';
import { layout } from './layout.js';

const MESSAGES: Record<string, string> = {
  forbidden: 'نقش شما اجازهٔ این کار را ندارد.',
  bad_csrf: 'این فرم دیگر معتبر نیست. صفحه را دوباره باز کنید و تکرار کنید.',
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
};

/** Shows fixed text only: request content could be an attack or a secret. */
export function errorPage(code: string, requestId: string, id?: string) {
  const known = id && /^[0-9a-f-]{36}$/.test(id) && code !== 'not_found';
  return layout(
    'انجام نشد',
    html`<section class="card"><h1>انجام نشد</h1>
<p role="alert">${MESSAGES[code] ?? 'خطایی پیش آمد. دوباره تلاش کنید.'}</p>
<p>${known ? html`<a href="/incidents/${id}">بازگشت به رخداد</a>` : html`<a href="/">بازگشت به فهرست</a>`}</p>
<p class="muted">شناسهٔ درخواست: <bdi>${requestId}</bdi></p></section>`,
  );
}
