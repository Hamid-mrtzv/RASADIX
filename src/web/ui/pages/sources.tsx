import { Bell, Clock, Radio, ShieldX, Sparkles, VolumeX } from 'lucide-react';
import type { Status as State } from '../../../incidents/read.js';
import { type BadgeStatus, Status } from '../beui/badge.js';
import { Card } from '../beui/card.js';
import { Collapsible } from '../beui/collapsible.js';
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
  Facts,
  Item,
  Items,
  Note,
  PageTitle,
  Section,
  Table,
} from '../parts.js';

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
}: Json<State>) {
  const { words, format } = useLanguage();
  const text = words.sources;
  return (
    <>
      <PageTitle>{words.shell.sources}</PageTitle>
      {sources.length ? (
        <Table
          head={[
            ...[text.source, text.state, text.last],
            ...[text.services, text.kinds],
          ]}
          rows={sources.map(({ id, status, lastSeenAt, scope, missing }) => ({
            key: id,
            data: { 'data-source': id, 'data-state': status },
            cells: [
              <Name of={[scope.env]}>{id}</Name>,
              <span className="flex flex-col items-start gap-1.5 max-md:items-end">
                <Status status={LOOK[status]}>
                  {say(text.states, status)}
                </Status>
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
        <Section title={text.silences} icon={VolumeX}>
          <Items>
            {silences.map(({ sourceId, startedAt, endedAt }) => (
              <Item
                key={`${sourceId}/${startedAt}`}
                data-silence={endedAt ? 'over' : 'open'}
                icon={Radio}
                title={<Name>{sourceId}</Name>}
                end={
                  endedAt ? (
                    text.silent(<Time at={startedAt} />, <Time at={endedAt} />)
                  ) : (
                    <Status status="danger">
                      {text.stillSilent(<Time at={startedAt} />)}
                    </Status>
                  )
                }
              />
            ))}
          </Items>
        </Section>
      )}
      <Section title={text.rejected} icon={ShieldX}>
        {rejected.items.length > 0 && (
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
        )}
        <Note icon={Clock}>
          {(rejected.items.length ? text.rejectedNote : text.noRejected)(
            <Time at={rejected.since} />,
          )}
        </Note>
      </Section>
      <div className="grid items-start gap-10 lg:grid-cols-2 lg:gap-4">
        <Section title={text.notifications} icon={Bell}>
          <Card>
            <Facts
              data-notifications={notifications.on ? 'on' : 'off'}
              items={[
                [
                  text.state,
                  <Status status={notifications.on ? 'success' : 'neutral'}>
                    {notifications.on ? text.on : text.off}
                  </Status>,
                ],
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
                    <Status status={state === 'failed' ? 'danger' : 'warning'}>
                      {say(text.deliveries, state)}
                    </Status>,
                    format.count(attempts),
                    say(text.deliveryErrors, error),
                  ],
                }),
              )}
            />
          )}
        </Section>
        <Section title={text.model} icon={Sparkles}>
          <Card>
            <Facts
              data-model={model.name ?? 'off'}
              items={[
                [
                  text.state,
                  model.name || model.mode === 'off'
                    ? say(text.modes, model.mode)
                    : model.mode === 'ollama'
                      ? text.noOllamaUrl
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
      </div>
      {scans.length ? (
        <Card className="p-1 sm:p-1">
          <Collapsible icon={Clock} label={text.scans}>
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
          </Collapsible>
        </Card>
      ) : (
        <Empty>{text.noScans}</Empty>
      )}
    </>
  );
}
