import {
  ArrowRight,
  CalendarPlus,
  CheckCircle2,
  Clock,
  Eye,
  FileSearch,
  HardDrive,
  History as HistoryIcon,
  Layers,
  ListOrdered,
  type LucideIcon,
  MessageSquare,
  OctagonX,
  Package,
  Radio,
  RefreshCw,
  Rocket,
  ScrollText,
  Siren,
  Terminal,
  UserCheck,
} from 'lucide-react';
import type { ReactNode } from 'react';
import type { IncidentDetail } from '../../../incidents/read.js';
import type { Trend } from '../../../incidents/trends.js';
import type { Viewer } from '../../access.js';
import { Alert } from '../beui/alert.js';
import { Status } from '../beui/badge.js';
import { Button } from '../beui/button.js';
import { Card } from '../beui/card.js';
import { Collapsible } from '../beui/collapsible.js';
import { CopyButton } from '../beui/copy-button.js';
import { Input, Textarea } from '../beui/input.js';
import { RadioGroup } from '../beui/radio.js';
import { TrendPlot } from '../chart.js';
import {
  Amount,
  type Json,
  Name,
  say,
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
import { RULE_ICON, type Rule } from '../rules.js';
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
    return <Time at={String(value)} exact />;
  if (typeof value === 'number' && !PLAIN.includes(name)) {
    return format.count(value);
  }
  return OWN.includes(name) ? String(value) : say(words.values, value);
}

type Problem = Detail['report']['items'][number];

/** Everything a finding rests on: its numbers with their thresholds, then the events. */
function Evidence({
  items,
  values,
}: {
  items: Finding['evidence'];
  values: Problem['table'];
}) {
  const { words } = useLanguage();
  const text = words.incident;
  return (
    <Collapsible icon={FileSearch} label={text.evidence(items.length)}>
      <div className="flex flex-col gap-4">
        <Table
          head={[text.value, text.observed, text.limit]}
          rows={values.map(({ label, value, limit }) => ({
            key: label,
            cells: [label, <Amount>{value}</Amount>, <Amount>{limit}</Amount>],
          }))}
        />
        <Table
          head={[text.eventTime, text.kind, text.source, text.delay, text.data]}
          rows={items.map(({ id, at, kind, source, delaySeconds, data }) => ({
            key: id,
            cells: [
              <Time at={at} exact />,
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
      </div>
    </Collapsible>
  );
}

function Commands({ items }: { items: Problem['commands'] }) {
  const { incident: text } = useLanguage().words;
  return (
    <Collapsible icon={Terminal} label={text.commands}>
      <div className="flex flex-col gap-4">
        <Note>{text.commandsNote}</Note>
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

/** Which values a rule looks at. */
const DRAWN: Partial<Record<Rule, Trend['kind']>> = {
  R1: 'db',
  R2: 'proxy',
  R4: 'disk',
  R5: 'proxy',
};

function ProblemCard({
  item,
  service,
  finding,
  trend,
}: {
  item: Problem;
  service: string;
  finding: Finding | undefined;
  trend: Json<Trend> | undefined;
}) {
  const { words } = useLanguage();
  const text = words.incident;
  const Icon = RULE_ICON[item.rule];
  return (
    <Card as="article" className="gap-5">
      <div className="flex items-start gap-3">
        <Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h3 className="font-heading font-medium text-base leading-snug">
            {item.title}
          </h3>
          <p className="flex flex-wrap gap-x-3 text-muted-foreground text-xs">
            {item.resource !== service && <bdi>{item.resource}</bdi>}
            {finding && (
              <span>
                {text.windows(finding.windows, <Time at={finding.windowEnd} />)}
              </span>
            )}
          </p>
        </div>
        {finding && (
          <span className="text-sm">
            <Status
              status={finding.severity === 'critical' ? 'danger' : 'warning'}
            >
              {say(words.severities, finding.severity)}
            </Status>
          </span>
        )}
      </div>
      <p className="max-w-prose text-pretty leading-relaxed">{item.observed}</p>
      {trend && <TrendPlot trend={trend} />}
      <div className="flex items-start gap-3 rounded-2xl bg-card p-4 text-sm leading-relaxed">
        <ArrowRight
          aria-hidden
          className="mt-1 size-4 shrink-0 rtl:-scale-x-100"
        />
        <p className="text-pretty">
          <strong className="font-medium">{`${text.next}: `}</strong>
          {item.next}
        </p>
      </div>
      <Note>{item.caution}</Note>
      <div className="-mx-3 -mb-3 flex flex-col">
        {item.commands.length > 0 && <Commands items={item.commands} />}
        {finding && <Evidence items={finding.evidence} values={item.table} />}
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

const CHANGE_ICON: Record<Change['type'], LucideIcon> = {
  image: Package,
  count: Layers,
  stops: OctagonX,
  deploy: Rocket,
};

/** Said beside an incident, never as its cause. */
function Timeline({ from, knownFrom, items, cut }: Changes) {
  const { changes: text } = useLanguage().words;
  return (
    <Section title={text.title} icon={RefreshCw}>
      <div className="flex flex-col gap-3" data-changes={items.length}>
        {items.length > 0 && (
          <Items>
            {items.map((item, index) => (
              <Item
                // biome-ignore lint/suspicious/noArrayIndexKey: the list never changes
                key={index}
                data-change={item.type}
                icon={CHANGE_ICON[item.type]}
                title={<What it={item} />}
                end={<When it={item} />}
              />
            ))}
          </Items>
        )}
        <Note>
          {cut && text.cut(items.length)}
          {items.length > 0 && text.note}
          {!knownFrom.version && !knownFrom.count ? (
            text.nothingKnown
          ) : (
            <>
              {items.length === 0 && text.nothing(<Time at={from} />)}
              {knownFrom.version
                ? text.versionFrom(<Time at={knownFrom.version} />)
                : text.versionUnknown}
              {knownFrom.count
                ? text.countFrom(<Time at={knownFrom.count} />)
                : text.countUnknown}
              {text.settings}
            </>
          )}
        </Note>
      </div>
    </Section>
  );
}

function LogCodes({ codes }: { codes: Detail['logCodes'] }) {
  const { logs: text } = useLanguage().words;
  return (
    <Section title={text.title} icon={ScrollText}>
      <Items>
        {codes.map(({ code, count, first, last }) => (
          <Item
            key={code}
            icon={ScrollText}
            title={
              <span data-log={code}>
                {text.line(say(text.codes, code), count)}
              </span>
            }
            end={text.span(<Time at={first} />, <Time at={last} />)}
          />
        ))}
      </Items>
      <Note>{text.note}</Note>
    </Section>
  );
}

function Suggested({ state, reason, model, items }: Explanation) {
  const { explanation: text } = useLanguage().words;
  if (state !== 'accepted') {
    return (
      <div data-explanation="">
        <Note icon={ListOrdered}>
          {state === 'fallback'
            ? text.none(say(text.fallbacks, reason))
            : text.waiting}
        </Note>
      </div>
    );
  }
  return (
    <Section title={text.title} icon={ListOrdered}>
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
      <Note>{text.note(<bdi>{model}</bdi>)}</Note>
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
    <Card className="gap-1 p-2 sm:p-2">
      {state === 'open' &&
        form(
          'ack',
          <Button className="w-full">
            <UserCheck aria-hidden className="size-4" />
            {text.acknowledge}
          </Button>,
        )}
      {state !== 'closed' && (
        <Collapsible icon={CheckCircle2} label={text.close}>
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
        </Collapsible>
      )}
      <Collapsible icon={MessageSquare} label={text.feedback}>
        <div className="flex flex-col gap-5">
          {opinion('rules')}
          {report.mode === 'model' && (
            <div className="border-border border-t pt-5">
              {opinion('model')}
            </div>
          )}
        </div>
      </Collapsible>
    </Card>
  );
}

const ACTION_ICON: Record<string, LucideIcon> = {
  opened: Siren,
  revised: RefreshCw,
  acknowledged: UserCheck,
  closed: CheckCircle2,
  feedback: MessageSquare,
};

function History({ items, cut }: { items: Detail['history']; cut: boolean }) {
  const { words } = useLanguage();
  const text = words.incident;
  return (
    <Section
      title={text.history}
      icon={HistoryIcon}
      note={cut ? text.historyCut(items.length) : undefined}
    >
      <Items>
        {items.map(({ at, actor, action, detail }, index) => {
          const said = detail.reason ?? detail.note;
          const opinion = [
            detail.about && `${say(words.subjects, detail.about)}: `,
            detail.verdict && say(words.opinions, detail.verdict),
          ]
            .filter(Boolean)
            .join('');
          const superseded = Number(detail.superseded) || 0;
          return (
            <Item
              // biome-ignore lint/suspicious/noArrayIndexKey: the list never changes
              key={index}
              icon={ACTION_ICON[action] ?? HistoryIcon}
              title={
                <span className="flex flex-wrap items-baseline gap-x-2">
                  {say(words.actions, action)}
                  {actor !== 'system' && (
                    <bdi className="text-muted-foreground text-xs">{actor}</bdi>
                  )}
                </span>
              }
              end={<Time at={at} />}
            >
              {(opinion || said || superseded > 0) && (
                <span className="flex min-w-0 flex-col">
                  {opinion && <span>{opinion}</span>}
                  {said && <bdi className="break-words">{String(said)}</bdi>}
                  {superseded > 0 && <span>{text.superseded(superseded)}</span>}
                </span>
              )}
            </Item>
          );
        })}
      </Items>
    </Section>
  );
}

/** The few dates of an incident, each with its sign. */
const Fact = ({
  icon: Icon,
  label,
  children,
}: {
  icon: LucideIcon;
  label: string;
  children: ReactNode;
}) => (
  <div className="flex items-center gap-2">
    <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
    <dt className="text-muted-foreground">{label}</dt>
    <dd>{children}</dd>
  </div>
);

export function Incident({
  incident,
  trends,
  viewer,
}: {
  incident: Detail;
  trends: Json<Trend>[];
  viewer: Viewer;
}) {
  const { words } = useLanguage();
  const text = words.incident;
  const { report, findings, changes, logCodes, disks, lastRelease } = incident;
  const operator = viewer.user.role === 'operator';
  // Two rules may look at the same values. One picture of them is enough.
  const drawn = new Set<Json<Trend>>();
  const trendOf = ({ rule, resource }: Problem) => {
    const found = trends.find(
      (it) =>
        it.kind === DRAWN[rule] &&
        (it.mount === null || it.mount === resource) &&
        !drawn.has(it),
    );
    if (found) drawn.add(found);
    return found;
  };
  return (
    <>
      <div className="flex flex-col gap-4">
        <PageTitle
          end={
            <span className="flex flex-wrap items-center gap-3 text-sm">
              {say(words.states, incident.state)}
              <Severity of={incident.severity} />
            </span>
          }
        >
          <Name of={[incident.env]}>{incident.service}</Name>
        </PageTitle>
        <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <Fact icon={CalendarPlus} label={text.opened}>
            <Time at={incident.openedAt} />
          </Fact>
          {incident.lastEvidenceAt && (
            <Fact icon={Eye} label={words.incidents.last}>
              <Time at={incident.lastEvidenceAt} />
            </Fact>
          )}
          {incident.lastSampleAt && (
            <Fact icon={Radio} label={text.lastSample}>
              <Time at={incident.lastSampleAt} />
            </Fact>
          )}
          {lastRelease && (
            <Fact icon={Rocket} label={text.lastRelease}>
              <bdi>{lastRelease.release}</bdi>
              {words.comma}
              <Time at={lastRelease.at} />
            </Fact>
          )}
          {incident.closedAt && (
            <Fact icon={Clock} label={text.closedAt}>
              <Time at={incident.closedAt} />
            </Fact>
          )}
          {incident.closeReason && (
            <Fact icon={MessageSquare} label={text.closeReason}>
              <bdi className="break-words">{incident.closeReason}</bdi>
            </Fact>
          )}
        </dl>
      </div>
      {incident.suggestsClosing && (
        <Alert variant="success" role="status">
          {text.suggestsClosing}
        </Alert>
      )}
      <div
        className={
          operator
            ? 'grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_17rem]'
            : undefined
        }
      >
        <div className="flex min-w-0 flex-col gap-10">
          <section aria-label={text.seen} className="flex flex-col gap-4">
            <h2 className="sr-only">{text.seen}</h2>
            {findings.length === 0 && <Empty>{text.corrected}</Empty>}
            {report.items.map((item, index) => (
              <ProblemCard
                key={`${item.rule}/${item.resource}`}
                item={item}
                service={incident.service}
                finding={findings[index]}
                trend={trendOf(item)}
              />
            ))}
            {report.unknown.length > 0 && (
              <Items>
                {report.unknown.map(
                  ({ rule, title, resource, text: what, next }) => (
                    <Item
                      key={`${rule}/${resource}`}
                      icon={RULE_ICON[rule]}
                      title={
                        <span className="flex flex-wrap items-baseline gap-x-2">
                          {title}
                          {resource !== incident.service && (
                            <bdi className="text-muted-foreground text-xs">
                              {resource}
                            </bdi>
                          )}
                        </span>
                      }
                      end={<Status status="unknown">{words.unknown}</Status>}
                    >
                      {`${what} ${next}`}
                    </Item>
                  ),
                )}
              </Items>
            )}
          </section>
          {report.explanation && <Suggested {...report.explanation} />}
          {changes && <Timeline {...changes} />}
          {logCodes.length > 0 && <LogCodes codes={logCodes} />}
          {disks && (
            <Section title={text.disk} icon={HardDrive}>
              <Disks {...disks} />
            </Section>
          )}
          <History items={incident.history} cut={incident.historyCut} />
        </div>
        {operator && (
          <aside className="min-w-0 max-xl:order-first xl:sticky xl:top-10">
            <Actions incident={incident} csrf={viewer.csrf} />
          </aside>
        )}
      </div>
    </>
  );
}
