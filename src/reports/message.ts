import type { Rule, Severity } from '../detection/evaluate.js';
import { localTime, titleOf } from './report.js';

/** An incident opened or became critical. Names and codes only: no evidence and no free text. */
export interface IncidentNews {
  incident: string;
  env: string;
  service: string;
  severity: Severity;
  rules: Rule[];
  windowEnd: string;
}

/** A collector stopped reporting. Whatever it watched is unknown. */
export interface SilenceNews {
  source: string;
  env: string;
  silentSince: string;
}

export type News = IncidentNews | SilenceNews;

const SEVERITIES: Record<Severity, string> = {
  critical: 'بحرانی',
  warning: 'هشدار',
};

/** Keeps a Latin name from reordering the Persian text around it. */
const isolate = (name: string) => `\u2068${name}\u2069`;

/** One notification as text for people. */
export function messageOf(news: News): string {
  const env = isolate(news.env);
  if ('source' in news) {
    return [
      `جمع‌کنندهٔ ${isolate(news.source)} در ${env} ساکت است`,
      `از ${localTime(news.silentSince)} به وقت تهران خبری از آن نرسیده است. وضعیت سرویس‌هایش نامعلوم است.`,
    ].join('\n');
  }
  const { severity, service, rules, windowEnd } = news;
  return [
    `${SEVERITIES[severity]}: ${isolate(service)} در ${env}`,
    rules.map(titleOf).join('، '),
    `دیده‌شده تا ${localTime(windowEnd)} به وقت تهران`,
  ].join('\n');
}
