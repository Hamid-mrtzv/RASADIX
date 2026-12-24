import type { Rule } from '../detection/evaluate.js';
import type { Language } from '../language.js';

/** What each rule finds, as a heading. */
export const TITLES: Record<Language, Record<Rule, string>> = {
  fa: {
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
  },
  en: {
    R1: 'Database connections near capacity',
    R2: 'Gateway errors with no reply from the origin',
    R3: 'Repeated stops',
    R4: 'Low disk space',
    R5: 'More errors after a release',
    R6: 'Service is down',
    R7: 'Service is not ready',
    R8: 'Stopped for lack of memory',
    R9: 'Domain does not answer',
    R10: 'Certificate close to expiry',
    R11: 'No successful backup in time',
  },
};
