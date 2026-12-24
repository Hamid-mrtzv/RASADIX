import { localTime } from '../reports/report.js';
import { type Html, html } from './html.js';
import type { User } from './sessions.js';

const NUMBER = new Intl.NumberFormat('fa-IR', { maximumFractionDigits: 2 });

export const number = (value: number) => NUMBER.format(value);

/** Tehran time to read. The UTC time stays in the markup. */
export const time = (value: Date | string) => {
  const utc = new Date(value).toISOString();
  return html`<time datetime="${utc}" title="${utc}">${localTime(value)}</time>`;
};

export interface Viewer {
  user: User;
  csrf: string;
}

export const csrfField = (csrf: string) =>
  html`<input type="hidden" name="csrf" value="${csrf}">`;

export function layout(title: string, body: Html, viewer?: Viewer): string {
  return html`<!doctype html>
<html lang="fa" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} | رصدیکس</title>
<link rel="stylesheet" href="/style.css">
</head>
<body>
<a class="skip" href="#main">رفتن به محتوای اصلی</a>
<header>
<a class="brand" href="/">رصدیکس</a>
${
  viewer &&
  html`<nav aria-label="اصلی"><a href="/status">سرویس‌ها</a><a href="/">رخدادها</a><a href="/sources">منابع</a></nav>
<form class="who" method="post" action="/logout">${csrfField(viewer.csrf)}
<span><bdi>${viewer.user.login}</bdi> (${viewer.user.role === 'operator' ? 'اپراتور' : 'مشاهده‌گر'})</span>
<button class="plain">خروج</button></form>`
}
</header>
<main id="main">${body}</main>
</body>
</html>`.markup;
}

export const STYLE = `
:root {
  color-scheme: light dark;
  --bg: light-dark(#f6f7f8, #14181b); --card: light-dark(#fff, #1c2226);
  --text: light-dark(#1b2328, #e4e9ec); --muted: light-dark(#56646d, #9dabb4);
  --line: light-dark(#d9dfe3, #323b41); --accent: light-dark(#0b6177, #6cc5dc);
  --critical: light-dark(#a51d24, #ff9a94); --warning: light-dark(#805000, #f0bd62);
  --ok: light-dark(#1d6b3f, #7fd3a0);
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text);
  font: 16px/1.8 Vazirmatn, "Segoe UI", Tahoma, system-ui, sans-serif; }
a { color: var(--accent); }
:focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
.skip { position: absolute; inset-inline-start: -999px; }
.skip:focus { inset-inline-start: 1rem; background: var(--card); padding: .5rem; }
header { display: flex; flex-wrap: wrap; gap: .5rem 1.5rem; align-items: center;
  padding: .75rem 1.5rem; background: var(--card); border-bottom: 1px solid var(--line); }
nav { display: flex; gap: 1rem; }
.brand { font-weight: 700; font-size: 1.15rem; text-decoration: none; color: var(--text); }
.who { margin-inline-start: auto; display: flex; gap: .75rem; align-items: center; color: var(--muted); }
main { max-width: 72rem; margin: 0 auto; padding: 1.5rem; }
h1 { font-size: 1.5rem; margin: 0 0 1rem; }
h2 { font-size: 1.2rem; margin: 2rem 0 .75rem; }
h3 { font-size: 1.05rem; margin: 0 0 .5rem; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 8px;
  padding: 1rem 1.25rem; margin-bottom: 1rem; }
.scroll { overflow-x: auto; background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
table { width: 100%; border-collapse: collapse; }
.card + .scroll, .scroll + .card { margin-top: .75rem; }
.why { min-width: 14rem; }
pre { overflow-x: auto; background: var(--bg); padding: .5rem .75rem; border-radius: 6px; }
.steps { list-style: persian; }
ul.card, .card ol { padding-inline-start: 2.25rem; }
.card table { margin: .75rem 0; }
th, td { text-align: start; padding: .55rem .9rem; border-bottom: 1px solid var(--line); }
tbody tr:last-child > * { border-bottom: 0; }
th { font-weight: 600; } thead th { color: var(--muted); font-size: .9rem; white-space: nowrap; }
time { white-space: nowrap; font-variant-numeric: tabular-nums; }
.muted { color: var(--muted); }
.tag { font-weight: 700; white-space: nowrap; }
.critical, .stale, .failed, .late, .broken { color: var(--critical); } .warning, .unknown { color: var(--warning); }
.fresh, .healthy, .succeeded { color: var(--ok); } .disabled, .irregular, .off { color: var(--muted); }
.facts { display: flex; flex-wrap: wrap; gap: .25rem 2rem; margin: 0; }
.facts div { display: flex; gap: .5rem; } .facts dt { color: var(--muted); } .facts dd { margin: 0; }
form.stack { display: grid; align-content: start; gap: .75rem; max-width: 32rem; }
form.row { display: flex; flex-wrap: wrap; gap: .75rem; align-items: end; margin-bottom: 1rem; }
label { display: grid; gap: .25rem; }
fieldset { border: 0; padding: 0; margin: 0; display: flex; flex-wrap: wrap; gap: .25rem 1.25rem; }
fieldset label { display: flex; align-items: center; gap: .4rem; }
input, select, textarea, button { font: inherit; color: inherit; }
input:not([type=radio]), select, textarea { background: var(--bg); border: 1px solid var(--muted);
  border-radius: 6px; padding: .4rem .6rem; width: 100%; }
button { justify-self: start; min-height: 2.75rem; padding: .4rem 1.1rem; border-radius: 6px;
  border: 1px solid var(--accent); background: var(--accent); color: var(--card); cursor: pointer; }
button.plain { background: none; color: var(--accent); min-height: 2.25rem; }
.actions { display: grid; grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr)); gap: 1rem; }
.login { max-width: 24rem; margin: 3rem auto; }
[role=alert] { color: var(--critical); }
[role=status] { border-inline-start: 4px solid var(--ok); }
summary { cursor: pointer; color: var(--accent); }
`;
