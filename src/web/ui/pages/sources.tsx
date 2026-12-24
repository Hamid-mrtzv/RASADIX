import type { Status } from '../../../incidents/read.js';
import { Badge, type BadgeStatus } from '../beui/badge.js';
import { Card } from '../beui/card.js';
import {
  type Json,
  Name,
  say,
  TextLink,
  Time,
  useLanguage,
} from '../language.js';
import { Empty, Facts, PageTitle, Section, Table } from '../parts.js';

const LOOK: Record<string, BadgeStatus> = {
  fresh: 'success',
  stale: 'danger',
  irregular: 'neutral',
  disabled: 'neutral',
};

export function Sources({
  sources,
  silences,
  scans,
  rejected,
  notifications,
  model,
}: Json<Status>) {
  const { words, format } = useLanguage();
  const text = words.sources;
  return (
    <>
      <PageTitle note={text.note}>{words.shell.sources}</PageTitle>
      {sources.length ? (
        <Table
          head={[
            ...[text.source, text.state, text.last],
            ...[text.env, text.services, text.kinds],
          ]}
          rows={sources.map(({ id, status, lastSeenAt, scope, missing }) => ({
            key: id,
            data: { 'data-source': id, 'data-state': status },
            cells: [
              <Name>{id}</Name>,
              <span className="flex flex-col items-start gap-1.5 max-md:items-end">
                <Badge status={LOOK[status]}>{say(text.states, status)}</Badge>
                {missing.map(({ service, kind }) => (
                  <span
                    key={`${service}/${kind}`}
                    data-missing={`${service}/${kind}`}
                    className="text-muted-foreground text-xs"
                  >
                    {text.missing(say(words.kinds, kind))}
                    {service !== '*' && <bdi>{` (${service})`}</bdi>}
                  </span>
                ))}
              </span>,
              lastSeenAt ? <Time at={lastSeenAt} /> : text.never,
              <bdi>{scope.env}</bdi>,
              scope.services.includes('*') ? (
                text.discovers
              ) : (
                <bdi>{scope.services.join(', ')}</bdi>
              ),
              <span className="text-muted-foreground">
                {scope.kinds
                  .map((kind) => say(words.kinds, kind))
                  .join(words.comma)}
              </span>,
            ],
          }))}
        />
      ) : (
        <Empty>{text.none}</Empty>
      )}
      {silences.length > 0 && (
        <Section title={text.silences}>
          <Table
            head={[text.collector, text.silentFrom, text.silentTo]}
            rows={silences.map(({ sourceId, startedAt, endedAt }) => ({
              key: `${sourceId}/${startedAt}`,
              data: { 'data-silence': endedAt ? 'over' : 'open' },
              cells: [
                <Name>{sourceId}</Name>,
                <Time at={startedAt} />,
                endedAt ? (
                  <Time at={endedAt} />
                ) : (
                  <Badge status="danger">{text.stillSilent}</Badge>
                ),
              ],
            }))}
          />
        </Section>
      )}
      <Section title={text.scans}>
        {scans.length ? (
          <Table
            head={[text.service, text.evaluated]}
            rows={scans.map(({ service, env, watermark }) => ({
              key: `${env}/${service}`,
              cells: [
                <Name of={[env]}>{service}</Name>,
                <Time at={watermark} />,
              ],
            }))}
          />
        ) : (
          <Empty>{text.noScans}</Empty>
        )}
      </Section>
      <Section
        title={text.rejected}
        note={text.rejectedNote(<Time at={rejected.since} />)}
      >
        {rejected.items.length ? (
          <Table
            head={[text.source, text.reason, text.amount]}
            rows={rejected.items.map(({ source, code, count }) => ({
              key: `${source}/${code}`,
              data: { 'data-rejected': code },
              cells: [
                source ? <Name>{source}</Name> : text.anonymous,
                say(text.rejections, code),
                format.count(count),
              ],
            }))}
          />
        ) : (
          <Empty>{text.noRejected}</Empty>
        )}
      </Section>
      <Section title={text.notifications}>
        <Card>
          <Facts
            data-notifications={notifications.on ? 'on' : 'off'}
            items={[
              [text.state, notifications.on ? text.on : text.off],
              [text.waiting, format.count(notifications.waiting)],
              [
                text.oldest,
                notifications.oldest && <Time at={notifications.oldest} />,
              ],
              [text.failed, format.count(notifications.failed)],
            ]}
          />
        </Card>
        {notifications.problems.length > 0 && (
          <Table
            head={[text.incident, text.state, text.attempts, text.lastError]}
            rows={notifications.problems.map(
              ({ incidentId, state, attempts, error }, index) => ({
                key: String(index),
                data: { 'data-notification': state },
                cells: [
                  incidentId ? (
                    <TextLink href={`/incidents/${incidentId}`}>
                      <bdi>{incidentId.slice(0, 8)}</bdi>
                    </TextLink>
                  ) : (
                    text.silences
                  ),
                  <Badge status={state === 'failed' ? 'danger' : 'warning'}>
                    {say(text.deliveries, state)}
                  </Badge>,
                  format.count(attempts),
                  say(text.deliveryErrors, error),
                ],
              }),
            )}
          />
        )}
      </Section>
      <Section title={text.model} note={text.modelNote}>
        <Card>
          <Facts
            data-model={model.name ?? 'off'}
            items={[
              [
                text.state,
                model.name || model.mode === 'off'
                  ? say(text.modes, model.mode)
                  : text.noKey,
              ],
              [
                text.today,
                words.of(
                  format.count(model.usedToday),
                  format.count(model.perDay),
                ),
              ],
              [text.waiting, format.count(model.waiting)],
              [text.oldest, model.oldest && <Time at={model.oldest} />],
              [
                text.lastResult,
                model.last?.finishedAt && (
                  <>
                    {`${
                      model.last.reason
                        ? say(words.explanation.fallbacks, model.last.reason)
                        : text.accepted
                    }${words.comma}`}
                    <Time at={model.last.finishedAt} />
                  </>
                ),
              ],
            ]}
          />
        </Card>
      </Section>
    </>
  );
}
