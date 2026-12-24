import { motion, useReducedMotion } from 'motion/react';
import { type ReactNode, useId } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  type DotItemDotProps,
  Rectangle,
  type RectangleProps,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

const COLOR = 'var(--chart)';
const EASE = [0, 0.7, 0.5, 1] as const;
const AXIS = {
  ...{ tickLine: false, axisLine: false, tickMargin: 8, minTickGap: 24 },
};

export interface ChartProps {
  data: { at: number; value: number | null }[];
  /** What the values are, for the tooltip and for a screen reader. */
  label: string;
  formatValue: (value: number) => string;
  /** The time of a point in full. */
  formatAt: (at: number) => string;
  /** The same on the axis, where there is little room. */
  formatTick: (at: number) => string;
}

const Frame = ({ children }: { children: ReactNode }) => (
  <div className="absolute inset-0 text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line]:stroke-border [&_.recharts-surface]:rounded-lg [&_.recharts-surface]:outline-none [&_.recharts-surface:focus-visible]:ring-2 [&_.recharts-surface:focus-visible]:ring-ring">
    <ResponsiveContainer>{children}</ResponsiveContainer>
  </div>
);

const tip =
  ({ label, formatValue, formatAt }: ChartProps) =>
  ({
    active,
    payload,
  }: {
    active?: boolean;
    payload?: readonly { payload?: ChartProps['data'][number] }[];
  }) => {
    const point = payload?.[0]?.payload;
    if (!active || !point || point.value === null) return null;
    return (
      <div
        dir="auto"
        className="grid min-w-32 gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs shadow-xl"
      >
        <span className="font-medium">{formatAt(point.at)}</span>
        <span className="flex items-center gap-2">
          <span className="size-2.5 rounded-[2px] bg-(--chart)" />
          <span className="text-muted-foreground">{label}</span>
          <span className="ms-auto font-medium tabular-nums">
            {formatValue(point.value)}
          </span>
        </span>
      </div>
    );
  };

/** Round times on the axis. The browser chooses none by itself for a time. */
function ticksOf(from: number, to: number) {
  const minute = 60_000;
  const steps = [5, 10, 15, 30, 60, 120, 180, 360, 720, 1440, 2880];
  const step =
    (steps.find((it) => (to - from) / (it * minute) <= 6) ?? 5760) * minute;
  // Half an hour off UTC, so a whole hour in Tehran is one here too.
  const shift = 210 * minute;
  const ticks: number[] = [];
  let at = Math.ceil((from + shift) / step) * step - shift;
  for (; at <= to; at += step) ticks.push(at);
  return ticks;
}

/** A share over time. The line stops where nothing is known. */
export function ShareChart({
  from,
  to,
  limit,
  ...props
}: ChartProps & { from: number; to: number; limit: number | null }) {
  const { data, label, formatValue, formatTick } = props;
  const id = useId();
  const still = useReducedMotion();
  const most = Math.max(limit ?? 0, ...data.map(({ value }) => value ?? 0));
  const top = [5, 10, 25, 50].find((it) => most <= it * 0.9) ?? 100;
  // A point with nothing beside it has no line, so it is drawn itself.
  const alone = ({ cx, cy, index = 0, key }: DotItemDotProps) => {
    const known = (at: number) => typeof data[at]?.value === 'number';
    return known(index) && !known(index - 1) && !known(index + 1) ? (
      <circle key={key} cx={cx} cy={cy} r={2.5} fill={COLOR} />
    ) : (
      <g key={key} />
    );
  };
  return (
    <Frame>
      <AreaChart
        data={data}
        title={label}
        margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
      >
        <defs>
          <linearGradient id={`${id}-fade`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={COLOR} stopOpacity={0.28} />
            <stop offset="100%" stopColor={COLOR} stopOpacity={0} />
          </linearGradient>
          <mask
            id={`${id}-reveal`}
            maskUnits="userSpaceOnUse"
            x="0"
            y="0"
            width="100%"
            height="100%"
          >
            <motion.rect
              width="100%"
              height="100%"
              fill="white"
              initial={{ scaleX: still ? 1 : 0 }}
              animate={{ scaleX: 1 }}
              transition={{ duration: 0.4, ease: EASE }}
              style={{ originX: 0 }}
            />
          </mask>
        </defs>
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis
          {...AXIS}
          dataKey="at"
          type="number"
          domain={[from, to]}
          ticks={ticksOf(from, to)}
          tickFormatter={formatTick}
        />
        <YAxis
          {...AXIS}
          width="auto"
          domain={[0, top]}
          ticks={[0, top / 2, top]}
          tickFormatter={formatValue}
        />
        <Tooltip
          content={tip(props)}
          cursor={{ stroke: 'var(--border-strong)', strokeDasharray: '3 3' }}
        />
        {limit !== null && (
          <ReferenceLine
            y={limit}
            stroke="var(--muted-foreground)"
            strokeDasharray="4 4"
          />
        )}
        <Area
          dataKey="value"
          stroke={COLOR}
          strokeWidth={2}
          fill={`url(#${id}-fade)`}
          fillOpacity={1}
          isAnimationActive={false}
          dot={alone}
          activeDot={{ r: 4, stroke: 'var(--background)', strokeWidth: 2 }}
          style={{ mask: `url(#${id}-reveal)` }}
        />
      </AreaChart>
    </Frame>
  );
}

/** How many on each day. */
export function DaysChart(props: ChartProps) {
  const { data, label, formatValue, formatTick } = props;
  const still = useReducedMotion();
  const bar = ({
    index = 0,
    ...shape
  }: RectangleProps & { index?: number }) => (
    <motion.g
      initial={{ scaleY: still ? 1 : 0 }}
      animate={{ scaleY: 1 }}
      transition={{ duration: 0.5, ease: EASE, delay: index * 0.02 }}
      style={{ originY: 1 }}
    >
      <Rectangle {...shape} fill={COLOR} radius={[4, 4, 0, 0]} />
    </motion.g>
  );
  return (
    <Frame>
      <BarChart
        data={data}
        title={label}
        margin={{ top: 8, right: 8, bottom: 0, left: 0 }}
      >
        <CartesianGrid vertical={false} strokeDasharray="3 3" />
        <XAxis {...AXIS} dataKey="at" tickFormatter={formatTick} />
        <YAxis
          {...AXIS}
          width="auto"
          allowDecimals={false}
          tickFormatter={formatValue}
        />
        <Tooltip content={tip(props)} cursor={{ fill: 'var(--muted)' }} />
        <Bar
          dataKey="value"
          maxBarSize={24}
          isAnimationActive={false}
          shape={bar}
        />
      </BarChart>
    </Frame>
  );
}
