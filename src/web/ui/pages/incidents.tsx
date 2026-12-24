import { ChevronRight, ListFilter } from 'lucide-react';
import type { IncidentList } from '../../../incidents/read.js';
import { Badge, Status } from '../beui/badge.js';
import { Button, ButtonLink } from '../beui/button.js';
import { Select } from '../beui/input.js';
import { LIST, PILL, tab } from '../beui/tabs.js';
import { DaysCard } from '../chart.js';
import {
  type Json,
  Name,
  say,
  TextLink,
  Time,
  useLanguage,
} from '../language.js';
import { Empty, PageTitle, Table } from '../parts.js';
import { Problems } from '../rules.js';

export const Severity = ({ of }: { of: string | null }) => {
  const { words } = useLanguage();
  return of ? (
    <Badge status={of === 'critical' ? 'danger' : 'warning'}>
      {say(words.severities, of)}
    </Badge>
  ) : (
    <Status>{words.incidents.corrected}</Status>
  );
};

const address = (query: Record<string, string>) => {
  const given = Object.entries(query).filter(([, value]) => value);
  return given.length ? `/?${new URLSearchParams(given)}` : '/';
};

export function Incidents({
  list: { items, next },
  days,
  services,
  filter: { state, service },
}: {
  list: Json<IncidentList>;
  /** Empty when there are too few to compare. */
  days: { at: string; count: number }[];
  /** Every service that ever had an incident. */
  services: string[];
  filter: { state: string; service: string };
}) {
  const { words } = useLanguage();
  const text = words.incidents;
  return (
    <>
      <PageTitle>{words.shell.incidents}</PageTitle>
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <nav
            aria-label={text.state}
            className="max-w-full overflow-x-auto rounded-full"
          >
            <div className={LIST}>
              {Object.entries({ '': text.all, ...words.states }).map(
                ([value, label]) => (
                  <a
                    key={value}
                    href={address({ state: value, service })}
                    aria-current={value === state ? 'true' : undefined}
                    className={tab(value === state)}
                  >
                    {value === state && <span className={PILL} />}
                    <span className="relative">{label}</span>
                  </a>
                ),
              )}
            </div>
          </nav>
          {services.length > 0 && (
            <form method="get" action="/" className="flex items-center gap-2">
              {state && <input type="hidden" name="state" value={state} />}
              <Select
                name="service"
                aria-label={text.service}
                defaultValue={service}
              >
                <option value="">{text.allServices}</option>
                {services.map((name) => (
                  <option key={name}>{name}</option>
                ))}
              </Select>
              <Button variant="outline">
                <ListFilter aria-hidden className="size-4" />
                {text.show}
              </Button>
            </form>
          )}
        </div>
        {days.length > 0 && <DaysCard days={days} />}
        {items.length ? (
          <Table
            head={[
              ...[text.service, text.problem, text.severity],
              ...[text.state, text.last],
            ]}
            rows={items.map((item) => ({
              key: item.id,
              cells: [
                <a
                  href={`/incidents/${item.id}`}
                  className="group/link inline-flex items-center gap-1 underline-offset-4 hover:underline"
                >
                  <Name of={[item.env]}>{item.service}</Name>
                  <ChevronRight
                    aria-hidden
                    className="size-4 text-muted-foreground transition-transform group-hover/link:translate-x-0.5 rtl:-scale-x-100 rtl:group-hover/link:-translate-x-0.5"
                  />
                </a>,
                <span className="flex flex-col items-start gap-1 max-md:items-end">
                  <Problems rules={item.rules} />
                </span>,
                <Severity of={item.severity} />,
                <span className="flex flex-col gap-1 max-md:items-end">
                  {say(words.states, item.state)}
                  {item.staleSource && (
                    <Status status="unknown">{text.staleSource}</Status>
                  )}
                </span>,
                item.lastEvidenceAt && (
                  <span className="text-muted-foreground">
                    <Time at={item.lastEvidenceAt} />
                  </span>
                ),
              ],
            }))}
          />
        ) : (
          <Empty>
            {state || service
              ? text.noMatch((label) => <TextLink href="/">{label}</TextLink>)
              : text.none((label) => (
                  <TextLink href="/sources">{label}</TextLink>
                ))}
          </Empty>
        )}
        {next && (
          <ButtonLink
            variant="outline"
            href={address({ state, service, cursor: next })}
            className="self-center"
          >
            {text.older}
          </ButtonLink>
        )}
      </div>
    </>
  );
}
