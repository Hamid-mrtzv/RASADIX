import {
  Archive,
  BadgeCheck,
  ChevronRight,
  Clock,
  Database,
  HardDrive,
  Plug,
  ShieldCheck,
  Unplug,
} from 'lucide-react';
import { useState } from 'react';
import { THRESHOLDS } from '../../../detection/rules.js';
import type { Overview } from '../../../incidents/overview.js';
import { Alert } from '../beui/alert.js';
import { type BadgeStatus, Status } from '../beui/badge.js';
import { Card } from '../beui/card.js';
import { Collapsible } from '../beui/collapsible.js';
import { Tabs, TabsList, TabsTrigger } from '../beui/tabs.js';
import { Measure } from '../chart.js';
import {
  type Json,
  Name,
  say,
  TextLink,
  Time,
  useLanguage,
} from '../language.js';
import {
  Empty,
  Item,
  Items,
  Note,
  PageTitle,
  Section,
  Table,
} from '../parts.js';
import { Problems } from '../rules.js';
import { Disks } from './disks.js';

const LOOK: Record<string, BadgeStatus> = {
  broken: 'danger',
  unknown: 'unknown',
  off: 'neutral',
  healthy: 'success',
};

function List({
  services,
  chosen,
}: {
  services: Json<Overview['services']>;
  chosen: string;
}) {
  const { words, format } = useLanguage();
  const text = words.services;
  if (chosen && !services.some(({ state }) => state === chosen)) {
    return <Empty>{text.noneInState}</Empty>;
  }
  return (
    <Table
      head={[text.service, text.state, text.why, text.ready, text.last]}
      rows={services.map((row) => ({
        key: `${row.env}/${row.service}`,
        data: { 'data-service': row.service, 'data-state': row.state },
        hidden: chosen !== '' && chosen !== row.state,
        cells: [
          row.incidentId ? (
            <a
              href={`/incidents/${row.incidentId}`}
              title={text.openIncident}
              className="group/link inline-flex items-center gap-1 underline-offset-4 hover:underline"
            >
              <Name of={[row.env]}>{row.service}</Name>
              <ChevronRight
                aria-hidden
                className="size-4 text-muted-foreground transition-transform group-hover/link:translate-x-0.5 rtl:-scale-x-100 rtl:group-hover/link:-translate-x-0.5"
              />
            </a>
          ) : (
            <Name of={[row.env]}>{row.service}</Name>
          ),
          <Status status={LOOK[row.state]}>{text.states[row.state]}</Status>,
          (row.rules.length > 0 || row.reason || row.notices.length > 0) && (
            <span className="flex flex-col items-start gap-1 max-md:items-end">
              <Problems rules={[...row.rules, ...row.notices]} />
              {row.rules.length === 0 && row.reason && (
                <span className="text-muted-foreground">
                  {say(text.reasons, row.reason)}
                </span>
              )}
            </span>
          ),
          row.ready !== null && (
            <span className="whitespace-nowrap tabular-nums">
              {words.of(
                format.count(row.ready),
                row.desired === null
                  ? text.desiredUnknown
                  : format.count(row.desired),
              )}
            </span>
          ),
          row.lastSampleAt && (
            <span className="text-muted-foreground">
              <Time at={row.lastSampleAt} />
            </span>
          ),
        ],
      }))}
    />
  );
}

export function Services({
  services,
  collectors,
  unwatched,
  windowEnd,
  disks,
  certificates,
  backups,
  databases,
  trends,
}: Json<Overview>) {
  const { words, format } = useLanguage();
  const text = words.services;
  const [chosen, choose] = useState('');
  return (
    <>
      <PageTitle
        end={
          services.length > 0 && (
            <Note icon={Clock}>
              {text.checkedUntil(<Time at={windowEnd} />)}
            </Note>
          )
        }
      >
        {words.shell.services}
      </PageTitle>
      {collectors
        .filter(({ silent }) => silent)
        .map(({ id, lastSeenAt }) => (
          <Alert key={id} variant="danger" role="alert">
            {text.silent(
              <bdi>{id}</bdi>,
              lastSeenAt && <Time at={lastSeenAt} />,
            )}
          </Alert>
        ))}
      <div className="flex flex-col gap-4">
        {services.length ? (
          <>
            <Tabs defaultValue="" onValueChange={choose}>
              <TabsList label={text.filter}>
                {Object.entries({ '': text.all, ...text.states }).map(
                  ([state, label]) => (
                    <TabsTrigger key={state} value={state} controls="services">
                      {label}
                      <span className="tabular-nums opacity-60">
                        {format.count(
                          services.filter((it) => !state || it.state === state)
                            .length,
                        )}
                      </span>
                    </TabsTrigger>
                  ),
                )}
              </TabsList>
            </Tabs>
            <div
              id="services"
              role="tabpanel"
              aria-label={words.shell.services}
            >
              <List services={services} chosen={chosen} />
            </div>
          </>
        ) : (
          <Empty>
            {text.none((label) => (
              <TextLink href="/sources">{label}</TextLink>
            ))}
          </Empty>
        )}
        {unwatched.length > 0 && (
          <p className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-muted-foreground text-sm">
            {text.unwatched}
            {unwatched.map(({ env, service }) => (
              <Name key={`${env}/${service}`} of={[env]}>
                {service}
              </Name>
            ))}
          </p>
        )}
      </div>
      <Section title={text.disk} icon={HardDrive}>
        {disks.mounts.length + disks.storage.length ? (
          <Disks {...disks} trends={trends} />
        ) : (
          <Empty>{text.noDisk}</Empty>
        )}
      </Section>
      {databases.length > 0 && (
        <Section title={text.databases} icon={Database}>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {databases.map((it) => {
              const percent = (100 * it.used) / it.capacity;
              return (
                <Measure
                  key={`${it.env}/${it.service}`}
                  data-database={it.service}
                  icon={Database}
                  name={it.service}
                  of={[it.env]}
                  label={text.used}
                  percent={percent}
                  alarm={percent >= THRESHOLDS.usedPct}
                  trend={trends.find(
                    ({ kind, env, service }) =>
                      kind === 'db' && env === it.env && service === it.service,
                  )}
                >
                  <Note icon={Plug}>
                    {text.connections(
                      words.of(
                        format.count(it.used),
                        format.count(it.capacity),
                      ),
                    )}
                  </Note>
                  <Note icon={Unplug}>
                    {text.refused(
                      it.rejected === null ? null : format.count(it.rejected),
                    )}
                  </Note>
                </Measure>
              );
            })}
          </div>
        </Section>
      )}
      <div className="grid items-start gap-10 lg:grid-cols-2 lg:gap-4">
        <Section title={text.backup} icon={Archive}>
          {backups.length ? (
            <Items>
              {backups.map((it) => {
                const good = it.state === 'succeeded';
                return (
                  <Item
                    key={`${it.env}/${it.service}/${it.backup}`}
                    data-backup={it.backup}
                    data-state={it.state}
                    icon={Archive}
                    title={<Name of={[it.service, it.env]}>{it.backup}</Name>}
                    end={
                      <Status status={good ? 'success' : 'danger'}>
                        {say(text.backupStates, it.state)}
                      </Status>
                    }
                  >
                    {it.lastSuccessAt
                      ? text.lastSuccess(<Time at={it.lastSuccessAt} />)
                      : text.noSuccess}
                    {words.comma}
                    {text.due(<Time at={it.dueAt} />)}
                  </Item>
                );
              })}
            </Items>
          ) : (
            <Empty>{text.noBackup}</Empty>
          )}
        </Section>
        {certificates.length > 0 && (
          <Section title={text.certificates} icon={ShieldCheck}>
            <Items>
              {certificates.map(({ env, route, cert, until }) => (
                <Item
                  key={`${env}/${route}`}
                  data-cert={String(cert)}
                  icon={BadgeCheck}
                  title={<Name of={[env]}>{route}</Name>}
                  end={
                    <Status
                      status={
                        cert === 'valid'
                          ? 'success'
                          : cert === null
                            ? 'unknown'
                            : 'danger'
                      }
                    >
                      {say(words.values, cert)}
                    </Status>
                  }
                >
                  {until && text.until(<Time at={until} />)}
                </Item>
              ))}
            </Items>
          </Section>
        )}
      </div>
      <Card className="p-1 sm:p-1">
        <Collapsible label={text.checked}>
          <ul className="flex max-w-3xl list-disc flex-col gap-2 ps-5 text-muted-foreground text-sm leading-relaxed">
            {text.rules.map(([bold, rest]) => (
              <li key={rest}>
                {bold && (
                  <strong className="font-medium text-foreground">
                    {bold}
                  </strong>
                )}
                {rest}
              </li>
            ))}
          </ul>
        </Collapsible>
      </Card>
    </>
  );
}
