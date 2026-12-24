import { useState } from 'react';
import type { Overview } from '../../../incidents/overview.js';
import { TITLES } from '../../../reports/titles.js';
import { Alert } from '../beui/alert.js';
import { Badge, type BadgeStatus } from '../beui/badge.js';
import { Card } from '../beui/card.js';
import { Collapsible } from '../beui/collapsible.js';
import { Tabs, TabsList, TabsTrigger } from '../beui/tabs.js';
import {
  type Json,
  Name,
  say,
  TextLink,
  Time,
  useLanguage,
} from '../language.js';
import { Empty, Meter, PageTitle, Section, Table } from '../parts.js';
import { Disks } from './disks.js';

const LOOK: Record<string, BadgeStatus> = {
  broken: 'danger',
  unknown: 'unknown',
  off: 'neutral',
  healthy: 'success',
};
const BACKUP_LOOK: Record<string, BadgeStatus> = {
  succeeded: 'success',
  failed: 'danger',
  late: 'danger',
};

function List({
  services,
  chosen,
}: {
  services: Json<Overview['services']>;
  chosen: string;
}) {
  const { language, words, format } = useLanguage();
  const text = words.services;
  const titles = (rules: (keyof (typeof TITLES)['fa'])[]) =>
    rules.map((rule) => TITLES[language][rule]).join(words.comma);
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
          <Name of={[row.env]}>{row.service}</Name>,
          <Badge status={LOOK[row.state]}>{text.states[row.state]}</Badge>,
          (row.rules.length > 0 ||
            row.reason ||
            row.incidentId ||
            row.notices.length > 0) && (
            <span className="flex flex-col items-start gap-1.5 max-md:items-end">
              {row.rules.length > 0 ? (
                <span>{titles(row.rules)}</span>
              ) : (
                row.reason && <span>{say(text.reasons, row.reason)}</span>
              )}
              {row.notices.length > 0 && (
                <Badge status="warning">{titles(row.notices)}</Badge>
              )}
              {row.incidentId && (
                <TextLink href={`/incidents/${row.incidentId}`}>
                  {text.openIncident}
                </TextLink>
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
          row.lastSampleAt && <Time at={row.lastSampleAt} />,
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
}: Json<Overview>) {
  const { words, format } = useLanguage();
  const text = words.services;
  const [chosen, choose] = useState('');
  return (
    <>
      <PageTitle
        note={services.length > 0 && text.checkedUntil(<Time at={windowEnd} />)}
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
      <Section title={text.disk}>
        {disks.mounts.length + disks.storage.length ? (
          <Disks {...disks} />
        ) : (
          <Empty>{text.noDisk}</Empty>
        )}
      </Section>
      <Section title={text.backup}>
        {backups.length ? (
          <Table
            head={[
              ...[text.backup, text.state],
              ...[text.lastSuccess, text.lastFailure, text.due],
            ]}
            rows={backups.map((it) => ({
              key: `${it.env}/${it.service}/${it.backup}`,
              data: { 'data-backup': it.backup, 'data-state': it.state },
              cells: [
                <Name of={[it.service, it.env]}>{it.backup}</Name>,
                <Badge status={BACKUP_LOOK[it.state]}>
                  {say(text.backupStates, it.state)}
                </Badge>,
                it.lastSuccessAt ? (
                  <Time at={it.lastSuccessAt} />
                ) : (
                  text.notReported
                ),
                it.lastFailureAt ? (
                  <Time at={it.lastFailureAt} />
                ) : (
                  text.notReported
                ),
                <Time at={it.dueAt} />,
              ],
            }))}
          />
        ) : (
          <Empty>{text.noBackup}</Empty>
        )}
      </Section>
      {databases.length > 0 && (
        <Section title={text.databases}>
          <Table
            head={[
              ...[text.database, text.connections],
              ...[text.refused, text.lastSample],
            ]}
            rows={databases.map((it) => ({
              key: `${it.env}/${it.service}`,
              data: { 'data-database': it.service },
              cells: [
                <Name of={[it.env]}>{it.service}</Name>,
                <span className="inline-flex items-center gap-3">
                  {words.of(format.count(it.used), format.count(it.capacity))}
                  <Meter percent={(100 * it.used) / it.capacity} />
                </span>,
                it.rejected === null
                  ? words.unknown
                  : format.count(it.rejected),
                <Time at={it.at} />,
              ],
            }))}
          />
        </Section>
      )}
      {certificates.length > 0 && (
        <Section title={text.certificates}>
          <Table
            head={[text.domain, text.certificate, text.until]}
            rows={certificates.map(({ env, route, cert, until }) => ({
              key: `${env}/${route}`,
              data: { 'data-cert': String(cert) },
              cells: [
                <Name of={[env]}>{route}</Name>,
                say(words.values, cert),
                until ? <Time at={until} /> : words.unknown,
              ],
            }))}
          />
        </Section>
      )}
      <Card variant="muted" className="p-2 sm:p-2">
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
