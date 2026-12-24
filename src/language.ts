export const LANGUAGES = ['fa', 'en'] as const;
export type Language = (typeof LANGUAGES)[number];

const WRITING = {
  fa: {
    locale: 'fa-IR',
    percent: '٪',
    and: ' و ',
    comma: '، ',
    dateStyle: 'short',
  },
  en: {
    locale: 'en-GB',
    percent: '%',
    and: ' and ',
    comma: ', ',
    dateStyle: 'medium',
  },
} as const;

function formatOf(language: Language) {
  const { locale, percent, and, comma, dateStyle } = WRITING[language];
  const amount = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const name = new Intl.NumberFormat(locale, { useGrouping: false });
  const clock = new Intl.DateTimeFormat(locale, {
    dateStyle,
    timeStyle: 'medium',
    timeZone: 'Asia/Tehran',
  });
  const count = (value: unknown) => amount.format(Number(value));
  return {
    count,
    /** A port or a status code is a name, not an amount. */
    plain: (value: unknown) => name.format(Number(value)),
    percent: (value: unknown) => `${count(value)}${percent}`,
    /** A share of one, as a percentage. */
    rate: (value: unknown) => `${count(Number(value) * 100)}${percent}`,
    list: (value: unknown, format: (item: unknown) => string) =>
      [value].flat().map(format).join(and),
    /** Tehran time to read. */
    time: (value: Date | string) =>
      clock.format(new Date(value)).replace(', ', comma),
  };
}

export const FORMAT = { fa: formatOf('fa'), en: formatOf('en') };
