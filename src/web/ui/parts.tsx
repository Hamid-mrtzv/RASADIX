import type { ReactNode } from 'react';
import { Card } from './beui/card.js';
import { cn } from './beui/lib.js';

export const PageTitle = ({
  children,
  note,
  end,
}: {
  children: ReactNode;
  note?: ReactNode;
  end?: ReactNode;
}) => (
  <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
    <div className="flex max-w-2xl flex-col gap-1.5">
      <h1 className="font-heading font-semibold text-2xl tracking-tight">
        {children}
      </h1>
      {note && (
        <p className="text-muted-foreground text-sm leading-relaxed">{note}</p>
      )}
    </div>
    {end}
  </div>
);

export const Section = ({
  title,
  note,
  children,
}: {
  title: string;
  note?: ReactNode;
  children: ReactNode;
}) => (
  <section className="flex min-w-0 flex-col gap-3">
    <h2 className="px-1 font-heading font-medium text-base">{title}</h2>
    {note && (
      <p className="max-w-3xl px-1 text-muted-foreground text-sm leading-relaxed">
        {note}
      </p>
    )}
    {children}
  </section>
);

/** Says that something is missing, and what that means. */
export const Empty = ({ children }: { children: ReactNode }) => (
  <Card variant="muted">
    <p className="max-w-2xl text-pretty text-muted-foreground text-sm leading-relaxed">
      {children}
    </p>
  </Card>
);

/** Labels with their values. What has no value is left out. */
export const Facts = ({
  items,
  ...rest
}: {
  items: (readonly [label: string, value: ReactNode])[];
  [data: `data-${string}`]: string;
}) => (
  <dl
    className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-x-6 gap-y-4"
    {...rest}
  >
    {items
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([label, value]) => (
        <div key={label} className="flex min-w-0 flex-col gap-0.5">
          <dt className="text-muted-foreground text-xs">{label}</dt>
          <dd className="break-words text-sm">{value}</dd>
        </div>
      ))}
  </dl>
);

export interface Row {
  key: string;
  /** Marks the row for scripts and tests. */
  data?: Record<`data-${string}`, string>;
  hidden?: boolean;
  /** The first cell names the row. */
  cells: ReactNode[];
}

/** A table, and on a phone a list in which each value stands beside its label. */
export const Table = ({ head, rows }: { head: string[]; rows: Row[] }) => (
  // The roles are said again: some browsers forget them once a row is not a table row.
  <div className="overflow-x-auto rounded-2xl border border-border">
    <table role="table" className="w-full border-collapse text-sm max-md:block">
      <thead role="rowgroup" className="max-md:sr-only">
        <tr role="row">
          {head.map((label) => (
            <th
              key={label}
              role="columnheader"
              scope="col"
              className="whitespace-nowrap px-5 py-3 text-start font-normal text-muted-foreground text-xs"
            >
              {label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody role="rowgroup" className="max-md:block">
        {rows.map(({ key, data, hidden, cells: [name, ...cells] }) => (
          <tr
            role="row"
            key={key}
            {...data}
            hidden={hidden}
            className="border-border border-t transition-colors hover:bg-card/60 max-md:block max-md:px-4 max-md:py-3 max-md:first:border-t-0 max-md:[&[hidden]]:hidden"
          >
            <th
              role="rowheader"
              scope="row"
              className="px-5 py-3.5 text-start align-top font-normal max-md:block max-md:px-0 max-md:py-1"
            >
              {name}
            </th>
            {cells.map((cell, index) => (
              <td
                role="cell"
                // biome-ignore lint/suspicious/noArrayIndexKey: columns never move
                key={index}
                data-label={head[index + 1]}
                className={cn(
                  'px-5 py-3.5 align-top',
                  'max-md:flex max-md:items-start max-md:justify-between max-md:gap-6 max-md:px-0 max-md:py-1 max-md:text-end max-md:empty:hidden',
                  'max-md:before:shrink-0 max-md:before:text-muted-foreground max-md:before:content-[attr(data-label)]',
                )}
              >
                {cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);

/** A share, drawn beside the number that says it. */
export const Meter = ({
  percent,
  alarm,
}: {
  percent: number;
  alarm?: boolean;
}) => (
  <span
    aria-hidden
    className="block h-1.5 w-24 overflow-hidden rounded-full bg-muted"
  >
    <span
      className={cn(
        'block h-full rounded-full',
        alarm ? 'bg-danger' : 'bg-foreground/70',
      )}
      style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
    />
  </span>
);
