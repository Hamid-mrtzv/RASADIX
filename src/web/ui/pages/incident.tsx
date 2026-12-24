import type { ReactNode } from 'react';
import type { IncidentDetail } from '../../../incidents/read.js';
import type { Viewer } from '../../access.js';
import { Alert } from '../beui/alert.js';
import { Badge } from '../beui/badge.js';
import { Button } from '../beui/button.js';
import { Card, CardDescription, CardTitle } from '../beui/card.js';
import { Collapsible } from '../beui/collapsible.js';
import { CopyButton } from '../beui/copy-button.js';
import { Input, Textarea } from '../beui/input.js';
import { RadioGroup } from '../beui/radio.js';
import {
  Amount,
  type Json,
  Name,
  say,
  Time,
  useLanguage,
} from '../language.js';
import { Empty, Facts, PageTitle, Section, Table } from '../parts.js';
import { Disks } from './disks.js';
import { Severity } from './incidents.js';

type Detail = Json<IncidentDetail>;
type Finding = Detail['findings'][number];
type Changes = NonNullable<Detail['changes']>;
type Change = Changes['items'][number];
type Explanation = NonNullable<Detail['report']['explanation']>;

const TIMES = ['certFrom', 'certTo', 'endedAt'];
/** Names somebody gave. They may look like a word of ours. */
const OWN = ['tag', 'backup', 'workload', 'release', 'mount', 'route'];
/** Numbers that are names. */
const PLAIN = ['port', 'status'];

function Value({ name, value }: { name: string; value: unknown }) {
  const { words, format } = useLanguage();
  if (TIMES.includes(name) && value !== null)
    return <Time at={String(value)} />;
  if (typeof value === 'number' && !PLAIN.includes(name)) {
    return format.count(value);
  }
  return OWN.includes(name) ? String(value) : say(words.values, value);
}

function Evidence({ items }: { items: Finding['evidence'] }) {
  const { words } = useLanguage();
  const text = words.incident;
  return (
    <Collapsible label={text.evidence(items.length)}>
      <Table
        head={[text.eventTime, text.kind, text.source, text.delay, text.data]}
        rows={items.map(({ id, at, kind, source, delaySeconds, data }) => ({
          key: id,
          cells: [
            <Time at={at} />,
            words.kinds[kind],
            <bdi>{source}</bdi>,
            text.seconds(delaySeconds),
            <span className="flex flex-wrap gap-x-4 gap-y-1 text-muted-foreground max-md:justify-end">
              {Object.entries(data).map(([name, value]) => (
                <span key={name}>
                  {`${say(words.fields, name)}: `}
                  <bdi className="text-foreground">
                    <Value name={name} value={value} />
                  </bdi>
                </span>
              ))}
            </span>,
          ],
        }))}
      />
    </Collapsible>
  );
}

function Commands({
  items,
}: {
  items: Detail['report']['items'][number]['commands'];
}) {
  const { incident: text } = useLanguage().words;
  return (
    <Collapsible label={text.commands}>
      <div className="flex flex-col gap-4">
        <CardDescription>{text.commandsNote}</CardDescription>
        {items.map(({ about, command }) => (
          <div key={command} className="flex flex-col gap-1.5">
            <p className="text-sm">{about}</p>
            <div
              dir="ltr"
              className="flex items-start gap-2 rounded-2xl bg-card py-1.5 ps-4 pe-1.5"
            >
              <pre className="min-w-0 flex-1 overflow-x-auto py-1.5 font-mono text-xs leading-relaxed">
                <code>{command}</code>
              </pre>
              <CopyButton value={command} labels={text} />
            </div>
          </div>
        ))}
      </div>
    </Collapsible>
  );
}

function Problem({
  item,
  finding,
}: {
  item: Detail['report']['items'][number];
  finding: Finding | undefined;
}) {
  const { words } = useLanguage();
  const text = words.incident;
  return (
    <Card as="article">
      <div className="flex flex-col gap-2">
        <CardTitle className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span>{item.title}</span>
          <bdi className="font-normal text-muted-foreground text-sm">
            {item.resource}
          </bdi>
          {finding && <Severity of={finding.severity} />}
        </CardTitle>
        {finding && (
          <p className="text-muted-foreground text-xs">
            {text.windows(
              say(words.verdicts, finding.verdict),
              finding.windows,
            )}
            <Time at={finding.windowEnd} />
          </p>
        )}
      </div>
      <p className="max-w-prose text-pretty leading-relaxed">{item.observed}</p>
      <CardDescription className="max-w-prose text-pretty">
        {item.caution}
      </CardDescription>
      <Table
        head={[text.value, text.observed, text.limit]}
        rows={item.table.map(({ label, value, limit }) => ({
          key: label,
          cells: [
            label,
            <span className="font-medium">
              <Amount>{value}</Amount>
            </span>,
            <span className="text-muted-foreground">
              <Amount>{limit}</Amount>
            </span>,
          ],
        }))}
      />
      <div className="rounded-2xl bg-card px-4 py-3 text-sm leading-relaxed">
        <p className="font-medium">{text.next}</p>
        <p className="text-pretty">{item.next}</p>
      </div>
      <div className="-mx-3 -mb-3 flex flex-col">
        {item.commands.length > 0 && <Commands items={item.commands} />}
        {finding && <Evidence items={finding.evidence} />}
      </div>
    </Card>
  );
}

/** Samples come every minute. After a longer silence nobody knows when it changed. */
function When({ it }: { it: Change }) {
  const { changes: text } = useLanguage().words;
  const at = <Time at={it.at} />;
  return 'before' in it &&
    Date.parse(it.at) - Date.parse(it.before) > 2 * 60_000
    ? text.between(<Time at={it.before} />, at)
    : at;
}

function What({ it }: { it: Change }) {
  const { changes: text } = useLanguage().words;
  switch (it.type) {
    case 'image': {
      // One tag may name two builds. Only then the image itself has to be shown.
      const same = it.from.tag === it.to.tag;
      const name = ({ tag, image }: typeof it.from) => (
        <bdi>{tag && !same ? tag : tag ? `${tag} (${image})` : image}</bdi>
      );
      return text.image(name(it.from), name(it.to));
    }
    case 'count':
      return text.count(it.from, it.to);
    case 'stops':
      return (
        <>
          {text.stopped(<bdi>{it.workload}</bdi>, <bdi>{it.exitCode}</bdi>)}
          {it.count > 1 && text.times(it.count, <Time at={it.last} />)}
          {it.planned === null
            ? text.intentUnknown
            : it.planned
              ? text.intended
              : text.unintended}
        </>
      );
    case 'deploy':
      return text.deploy(<bdi>{it.release}</bdi>, it.success);
  }
}

/** Said beside an incident, never as its cause. */
function Timeline({ from, to, knownFrom, items, cut }: Changes) {
  const { changes: text } = useLanguage().words;
  return (
    <Section
      title={text.title}
      note={text.note(<Time at={from} />, <Time at={to} />)}
    >
      <Card as="section" data-changes={items.length}>
        {items.length > 0 && (
          <ol className="flex flex-col">
            {items.map((item, index) => (
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: the list never changes
                key={index}
                data-change={item.type}
                className="relative flex flex-col gap-0.5 ps-6 pb-5 text-sm leading-relaxed before:absolute before:start-0 before:top-2 before:size-2 before:rounded-full before:bg-foreground after:absolute after:start-[3.5px] after:top-5 after:bottom-0 after:w-px after:bg-border-strong last:pb-0 last:after:hidden"
              >
                <span className="text-muted-foreground text-xs">
                  <When it={item} />
                </span>
                <span>
                  <What it={item} />
                </span>
              </li>
            ))}
          </ol>
        )}
        {cut && <CardDescription>{text.cut(items.length)}</CardDescription>}
        <CardDescription>
          {!knownFrom.version && !knownFrom.count ? (
            text.nothingKnown
          ) : (
            <>
              {items.length === 0 && text.nothing}
              {knownFrom.version
                ? text.versionFrom(<Time at={knownFrom.version} />)
                : text.versionUnknown}
              {knownFrom.count
                ? text.countFrom(<Time at={knownFrom.count} />)
                : text.countUnknown}
              {text.settings}
            </>
          )}
        </CardDescription>
      </Card>
    </Section>
  );
}

function LogCodes({ codes }: { codes: Detail['logCodes'] }) {
  const { logs: text } = useLanguage().words;
  return (
    <Section title={text.title} note={text.note}>
      <Card>
        <ul className="flex flex-col gap-2 text-sm">
          {codes.map(({ code, count, first, last }) => (
            <li key={code} data-log={code}>
              {text.line(
                say(text.codes, code),
                count,
                <Time at={first} />,
                <Time at={last} />,
              )}
            </li>
          ))}
        </ul>
        <CardDescription>{text.limits}</CardDescription>
      </Card>
    </Section>
  );
}

function Suggested({ state, reason, model, items }: Explanation) {
  const { explanation: text } = useLanguage().words;
  if (state !== 'accepted') {
    return (
      <p
        data-explanation=""
        className="px-1 text-muted-foreground text-sm leading-relaxed"
      >
        {state === 'fallback'
          ? text.none(say(text.fallbacks, reason))
          : text.waiting}
      </p>
    );
  }
  return (
    <Section title={text.title} note={text.note(<bdi>{model}</bdi>)}>
      <Card data-explanation="">
        <ol className="flex list-decimal flex-col gap-3 ps-5 text-sm leading-relaxed marker:text-muted-foreground rtl:[list-style-type:persian]">
          {items.map(({ rule, check, title, text: what }) => (
            <li key={`${rule}/${check}`}>
              <strong className="font-medium">{`${title}: `}</strong>
              {what}
            </li>
          ))}
        </ol>
      </Card>
    </Section>
  );
}

function Actions({ incident, csrf }: { incident: Detail; csrf: string }) {
  const { words } = useLanguage();
  const text = words.act;
  const { id, state, version, report } = incident;
  const form = (action: string, body: ReactNode) => (
    <form
      method="post"
      action={`/v1/incidents/${id}/${action}`}
      className="flex flex-col items-start gap-4"
    >
      <input type="hidden" name="csrf" value={csrf} />
      <input type="hidden" name="version" value={version} />
      {body}
    </form>
  );
  const opinion = (about: 'rules' | 'model') =>
    form(
      'feedback',
      <>
        <input type="hidden" name="about" value={about} />
        <RadioGroup
          name="verdict"
          legend={text.legend[about]}
          choices={Object.entries(words.opinions)}
        />
        <Textarea
          label={text.note}
          name="note"
          rows={2}
          maxLength={500}
          className="w-full"
        />
        <Button variant="outline">{text.send}</Button>
      </>,
    );
  return (
    <>
      {state !== 'closed' && (
        <Card>
          {state === 'open' &&
            form(
              'ack',
              <>
                <CardDescription>{text.acknowledgeNote}</CardDescription>
                <Button>{text.acknowledge}</Button>
              </>,
            )}
          {form(
            'close',
            <>
              <Input
                label={text.closeReason}
                name="reason"
                maxLength={500}
                required
                className="w-full"
              />
              <Button variant="outline">{text.close}</Button>
            </>,
          )}
        </Card>
      )}
      <Card>
        <CardTitle as="h2">{text.feedback}</CardTitle>
        {opinion('rules')}
        {report.mode === 'model' && (
          <div className="border-border border-t pt-5">{opinion('model')}</div>
        )}
      </Card>
    </>
  );
}

function History({ items, cut }: { items: Detail['history']; cut: boolean }) {
  const { words } = useLanguage();
  const text = words.incident;
  return (
    <Section
      title={text.history}
      note={cut ? text.historyCut(items.length) : undefined}
    >
      <Table
        head={[text.time, text.actor, text.action, text.detail]}
        rows={items.map(({ at, actor, action, detail }, index) => {
          const said = detail.reason ?? detail.note;
          const opinion = [
            detail.about && `${say(words.subjects, detail.about)}: `,
            detail.verdict && say(words.opinions, detail.verdict),
          ]
            .filter(Boolean)
            .join('');
          return {
            key: String(index),
            cells: [
              <Time at={at} />,
              actor === 'system' ? text.system : <bdi>{actor}</bdi>,
              say(words.actions, action),
              (opinion || said || Number(detail.superseded) > 0) && (
                <span className="flex min-w-0 flex-col gap-1">
                  {opinion && <span>{opinion}</span>}
                  {said && (
                    <bdi className="break-words text-muted-foreground">
                      {String(said)}
                    </bdi>
                  )}
                  {Number(detail.superseded) > 0 && (
                    <span>{text.superseded(Number(detail.superseded))}</span>
                  )}
                </span>
              ),
            ],
          };
        })}
      />
    </Section>
  );
}

export function Incident({
  incident,
  viewer,
}: {
  incident: Detail;
  viewer: Viewer;
}) {
  const { words, format } = useLanguage();
  const text = words.incident;
  const { report, findings, changes, logCodes, disks, lastRelease } = incident;
  return (
    <>
      <PageTitle
        end={
          <span className="flex flex-wrap items-center gap-2">
            <Badge>{say(words.states, incident.state)}</Badge>
          </span>
        }
      >
        <Name of={[incident.env]}>{incident.service}</Name>
      </PageTitle>
      {incident.suggestsClosing && (
        <Alert variant="success" role="status">
          {text.suggestsClosing}
        </Alert>
      )}
      <div className="grid items-start gap-10 xl:grid-cols-[minmax(0,1fr)_19rem]">
        <div className="flex min-w-0 flex-col gap-10">
          <Section title={text.seen}>
            {findings.length === 0 && <Empty>{text.corrected}</Empty>}
            {report.items.map((item, index) => (
              <Problem
                key={`${item.rule}/${item.resource}`}
                item={item}
                finding={findings[index]}
              />
            ))}
          </Section>
          {report.explanation && <Suggested {...report.explanation} />}
          {changes && <Timeline {...changes} />}
          {logCodes.length > 0 && <LogCodes codes={logCodes} />}
          {disks && (
            <Section title={text.disk}>
              <Disks {...disks} />
            </Section>
          )}
          {report.unknown.length > 0 && (
            <Section title={text.unknown}>
              <Card>
                <ul className="flex flex-col gap-5 text-sm leading-relaxed">
                  {report.unknown.map(
                    ({ rule, title, resource, text: what, next }) => (
                      <li
                        key={`${rule}/${resource}`}
                        className="flex flex-col gap-1"
                      >
                        <span className="flex flex-wrap items-baseline gap-2">
                          <strong className="font-medium">{title}</strong>
                          <bdi className="text-muted-foreground text-xs">
                            {resource}
                          </bdi>
                        </span>
                        <span>{what}</span>
                        <span className="text-muted-foreground">
                          {`${text.next}: ${next}`}
                        </span>
                      </li>
                    ),
                  )}
                </ul>
              </Card>
            </Section>
          )}
        </div>
        <aside className="flex min-w-0 flex-col gap-4 xl:sticky xl:top-10">
          <Card>
            <CardTitle as="h2">{text.summary}</CardTitle>
            <Facts
              items={[
                [text.worst, <Severity of={incident.severity} />],
                [text.opened, <Time at={incident.openedAt} />],
                [
                  words.incidents.first,
                  incident.firstEvidenceAt && (
                    <Time at={incident.firstEvidenceAt} />
                  ),
                ],
                [
                  words.incidents.last,
                  incident.lastEvidenceAt && (
                    <Time at={incident.lastEvidenceAt} />
                  ),
                ],
                [
                  text.lastRelease,
                  lastRelease && (
                    <>
                      <bdi>{lastRelease.release}</bdi>
                      {words.comma}
                      <Time at={lastRelease.at} />
                    </>
                  ),
                ],
                [
                  text.lastSample,
                  incident.lastSampleAt && <Time at={incident.lastSampleAt} />,
                ],
                [
                  text.evaluated,
                  incident.evaluatedThrough && (
                    <Time at={incident.evaluatedThrough} />
                  ),
                ],
                [
                  text.closedAt,
                  incident.closedAt && <Time at={incident.closedAt} />,
                ],
                [
                  text.closeReason,
                  incident.closeReason && <bdi>{incident.closeReason}</bdi>,
                ],
                [text.version, format.count(incident.version)],
              ]}
            />
          </Card>
          {viewer.user.role === 'operator' && (
            <Actions incident={incident} csrf={viewer.csrf} />
          )}
        </aside>
      </div>
      <History items={incident.history} cut={incident.historyCut} />
    </>
  );
}
