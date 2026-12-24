import type { LucideIcon } from 'lucide-react';
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useState,
} from 'react';
import type { Trend } from '../../incidents/trends.js';
import { Card } from './beui/card.js';
import { cn } from './beui/lib.js';
import { Amount, type Json, Name, useLanguage } from './language.js';
import { Meter } from './parts.js';

type Charts = typeof import('./evilcharts/charts.js');

/** The charts are large and need the script, so they load after the page. */
function useCharts() {
  const [charts, set] = useState<Charts>();
  useEffect(() => {
    let gone = false;
    import('./evilcharts/charts.js').then(
      (loaded) => gone || set(loaded),
      // The page says the same in numbers, so it goes on without them.
      () => {},
    );
    return () => {
      gone = true;
    };
  }, []);
  return charts;
}

/** Time runs from left to right in both languages. */
const Plot = ({ children }: { children: ReactNode }) => {
  const { words } = useLanguage();
  return (
    <div dir="ltr" className="relative h-36 w-full">
      {children}
      <noscript>
        <p dir="auto" className="text-muted-foreground text-sm">
          {words.trends.needsScript}
        </p>
      </noscript>
    </div>
  );
};

/** The values of some hours, with the threshold as a broken line. */
export function TrendPlot({ trend }: { trend: Json<Trend> }) {
  const { kind, from, to, limit, points } = trend;
  const { language, words, format } = useLanguage();
  const charts = useCharts();
  const round = (value: number) => format.percent(Math.round(value * 10) / 10);
  const props: ComponentProps<Charts['ShareChart']> = {
    ...{ label: words.trends.kinds[kind], limit },
    // As in `Amount`. The axis reads from left to right, so it needs a mark on both ends.
    formatValue: (value) =>
      language === 'fa' ? `\u061c${round(value)}\u061c` : round(value),
    data: points.map(({ at, value }) => ({ at: Date.parse(at), value })),
    from: Date.parse(from),
    to: Date.parse(to),
    formatAt: format.short,
    formatTick:
      Date.parse(to) - Date.parse(from) > 48 * 3_600_000
        ? format.day
        : format.hour,
  };
  return (
    <div data-trend={kind} className="flex flex-col gap-1.5">
      <Plot>{charts && <charts.ShareChart {...props} />}</Plot>
      {points.some(({ value }) => value === null) && (
        <p className="text-muted-foreground text-xs">{words.trends.gap}</p>
      )}
    </div>
  );
}

/** One measured thing: its share now, how it got there, and what follows from it. */
export function Measure({
  icon: Icon,
  name,
  of,
  label,
  percent,
  alarm,
  trend,
  children,
  ...data
}: {
  icon: LucideIcon;
  name: string;
  of: string[];
  label: string;
  percent: number;
  alarm: boolean;
  /** Missing while there is too little to draw. */
  trend?: Json<Trend>;
  children: ReactNode;
  [data: `data-${string}`]: string;
}) {
  const { format } = useLanguage();
  return (
    <Card as="article" className="gap-3 p-4 sm:p-5" {...data}>
      <div className="flex items-start gap-3">
        <Icon
          aria-hidden
          className="mt-1 size-4 shrink-0 text-muted-foreground"
        />
        <h3 className="min-w-0 flex-1 text-sm">
          <Name of={of}>{name}</Name>
        </h3>
        <span className="flex flex-col items-end">
          <span
            className={cn(
              'font-heading font-semibold text-xl leading-tight',
              alarm && 'text-danger-text',
            )}
          >
            <Amount>{format.percent(Math.round(percent * 10) / 10)}</Amount>
          </span>
          <span className="text-muted-foreground text-xs">{label}</span>
        </span>
      </div>
      {trend ? (
        <TrendPlot trend={trend} />
      ) : (
        <Meter percent={percent} alarm={alarm} />
      )}
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-muted-foreground text-sm">
        {children}
      </div>
    </Card>
  );
}

export function DaysCard({ days }: { days: { at: string; count: number }[] }) {
  const { words, format } = useLanguage();
  const charts = useCharts();
  const text = words.trends;
  return (
    <Card as="section" data-trend="incidents" className="gap-3 p-4 sm:p-5">
      <h2 className="font-medium text-sm">{text.days}</h2>
      <Plot>
        {charts && (
          <charts.DaysChart
            data={days.map(({ at, count }) => ({
              at: Date.parse(at),
              value: count,
            }))}
            label={text.opened}
            formatValue={format.count}
            formatAt={format.day}
            formatTick={format.day}
          />
        )}
      </Plot>
    </Card>
  );
}
