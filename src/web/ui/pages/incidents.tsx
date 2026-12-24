import type { IncidentList } from '../../../incidents/read.js';
import { Badge } from '../beui/badge.js';
import { Button, ButtonLink } from '../beui/button.js';
import { Select } from '../beui/input.js';
import { LIST, PILL, tab } from '../beui/tabs.js';
import {
  type Json,
  Name,
  say,
  TextLink,
  Time,
  useLanguage,
} from '../language.js';
import { Empty, PageTitle, Table } from '../parts.js';

export const Severity = ({ of }: { of: string | null }) => {
  const { words } = useLanguage();
  return of ? (
    <Badge status={of === 'critical' ? 'danger' : 'warning'}>
      {say(words.severities, of)}
    </Badge>
  ) : (
    <Badge>{words.incidents.corrected}</Badge>
  );
};

const address = (query: Record<string, string>) => {
  const given = Object.entries(query).filter(([, value]) => value);
  return given.length ? `/?${new URLSearchParams(given)}` : '/';
};

export function Incidents({
  list: { items, next },
  services,
  filter: { state, service },
}: {
  list: Json<IncidentList>;
  /** Every service that ever had an incident. */
  services: string[];
  filter: { state: string; service: string };
}) {
  const { words, format } = useLanguage();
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
              <Button variant="outline">{text.show}</Button>
            </form>
          )}
        </div>
        {items.length ? (
          <Table
            head={[
              ...[text.service, text.severity, text.state],
              ...[text.first, text.last, text.windows],
            ]}
            rows={items.map((item) => ({
              key: item.id,
              cells: [
                <span className="inline-flex flex-wrap gap-2">
                  <TextLink href={`/incidents/${item.id}`}>
                    <Name of={[item.env]}>{item.service}</Name>
                  </TextLink>
                  {item.staleSource && (
                    <Badge status="unknown">{text.staleSource}</Badge>
                  )}
                </span>,
                <Severity of={item.severity} />,
                say(words.states, item.state),
                item.firstEvidenceAt && <Time at={item.firstEvidenceAt} />,
                item.lastEvidenceAt && <Time at={item.lastEvidenceAt} />,
                format.count(item.windows),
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
