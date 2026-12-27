import type { Event, Kind } from '../events/event.js';

/** Raise the version with every change here: stored findings refer to it. */
export const THRESHOLDS = {
  version: 6,
  usedPct: 90,
  rejected: 1,
  requests: 100,
  gatewayErrors: 10,
  gatewayPct: 5,
  exits: 3,
  freePct: 10,
  releaseErrorPct: 5,
  releaseIncreasePoints: 3,
  releaseIncreaseFactor: 2,
  criticalErrorPct: 20,
  downMinutes: 3,
  notReadyMinutes: 5,
  crashLoopMinutes: 3,
  oomExits: 1,
  domainMinutes: 3,
  certificateDays: 14,
};
export type Thresholds = typeof THRESHOLDS;

export type Facts = Record<
  'observed' | 'limits',
  Record<string, number | number[] | string>
>;

/** What one rule saw for one resource. */
export interface Signal {
  resource: string;
  facts: Facts;
  evidence: Event[];
}

/** What an incident said last about a notice when an operator closed it. */
export interface Settled {
  rule: string;
  resource: string;
  closedAt: Date;
  facts: Facts;
}

/** Why a rule cannot say "clear". */
export interface Gap {
  reason:
    | 'missing_samples'
    | 'no_heartbeat'
    | 'intent_unknown'
    | 'desired_unknown'
    | 'no_recent_deploy'
    | 'deploy_too_recent'
    | 'overlapping_deploys'
    | 'low_baseline_traffic'
    | 'not_checked'
    | 'refusals_unknown'
    | 'no_certificate'
    | 'no_backup_report';
  kind: Kind;
  minutes?: string[];
}

type Of<K extends Kind> = Extract<Event, { kind: K }>;

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const time = (event: Event) => Date.parse(event.at);

/** The events one evaluation may use. All of them belong to one scope. */
export interface View {
  end: number;
  since: number;
  /** Everything before the end, in a fixed order, each ID once. */
  history: Event[];
  /** The part that may raise a signal: the current five minutes. */
  current: Event[];
  limits: Thresholds;
  settled: Settled[];
}

export function view(
  events: Event[],
  windowEnd: Date,
  limits: Thresholds,
  since?: Date,
  settled: Settled[] = [],
): View {
  const end = windowEnd.getTime();
  const from = since?.getTime() ?? 0;
  const ordered = events
    .filter((event) => time(event) < end)
    .sort((a, b) => time(a) - time(b) || (a.id < b.id ? -1 : 1));
  const history = [
    ...new Map(ordered.map((event) => [event.id, event])).values(),
  ];
  const current = history.filter(
    (event) => time(event) >= Math.max(end - 5 * MINUTE, from),
  );
  return { end, since: from, history, current, limits, settled };
}

const ofKind = <K extends Kind>(events: Event[], kind: K) =>
  events.filter((event): event is Of<K> => event.kind === kind);

/** One sample for each minute in [from, to), and the gap when some are absent. */
function perMinute<K extends Kind>(
  kind: K,
  events: Of<K>[],
  from: number,
  to: number,
): { samples: Of<K>[]; gaps: Gap[] } {
  const byTime = new Map(events.map((event) => [time(event), event]));
  const samples: Of<K>[] = [];
  const minutes: string[] = [];
  for (let at = from; at < to; at += MINUTE) {
    const sample = byTime.get(at);
    if (sample) samples.push(sample);
    else minutes.push(new Date(at).toISOString());
  }
  const gaps: Gap[] = minutes.length
    ? [{ reason: 'missing_samples', kind, minutes }]
    : [];
  return { samples, gaps };
}

const currentSamples = <K extends Kind>({ end, current }: View, kind: K) =>
  perMinute(kind, ofKind(current, kind), end - 5 * MINUTE, end);

const sum = <T>(items: T[], value: (item: T) => number) =>
  items.reduce((total, item) => total + value(item), 0);

// The rate comes from the sums: averaging percentages misleads when traffic varies.
function traffic(samples: Of<'proxy'>[]) {
  const total = sum(samples, ({ data }) => data.total);
  const errors = sum(samples, ({ data }) => data.errors);
  const gateway = sum(samples, ({ data }) => data.gatewayNoOrigin);
  return { total, errors, gateway, errorRate: total ? errors / total : 0 };
}

/** Totals of the current window, or null when a minute is missing. */
export function currentTraffic(input: View) {
  const { samples, gaps } = currentSamples(input, 'proxy');
  return gaps.length ? null : traffic(samples);
}

const ratio = ({ data }: Of<'db'>) => data.used / data.capacity;

/** Two minutes in a row near capacity, with the refusals somebody counted. */
function fullPairs(input: View) {
  const { samples } = currentSamples(input, 'db');
  return samples.slice(1).flatMap((second, index) => {
    const first = samples[index];
    if (!first || time(second) - time(first) !== MINUTE) return [];
    const pair = [first, second];
    return Math.min(...pair.map(ratio)) >= input.limits.usedPct / 100
      ? [{ pair, refused: sum(pair, ({ data }) => data.rejected ?? 0) }]
      : [];
  });
}

/** R1: connections near capacity twice in a row, and at least one refused. */
export function connectionPressure(input: View): Signal[] {
  const { usedPct, rejected } = input.limits;
  const latest = fullPairs(input).findLast((it) => it.refused >= rejected);
  if (!latest) return [];
  return [
    {
      resource: latest.pair[0]?.service ?? '',
      facts: {
        observed: {
          usedRatios: latest.pair.map(ratio),
          rejected: latest.refused,
        },
        limits: { usedPct, rejected },
      },
      evidence: latest.pair,
    },
  ];
}

/** R2: gateway errors that carry no answer from the origin. */
export function noOriginAnswer(input: View): Signal[] {
  const { requests, gatewayErrors, gatewayPct } = input.limits;
  const { samples, gaps } = currentSamples(input, 'proxy');
  const { total, gateway } = traffic(samples);
  const [first] = samples;
  if (
    !first ||
    gaps.length ||
    total < requests ||
    gateway < gatewayErrors ||
    gateway / total < gatewayPct / 100
  ) {
    return [];
  }
  return [
    {
      resource: first.service,
      facts: {
        observed: {
          total,
          gatewayNoOrigin: gateway,
          gatewayRate: gateway / total,
        },
        limits: { requests, gatewayErrors, gatewayPct },
      },
      evidence: samples,
    },
  ];
}

/** R3: one workload stopping again and again without a plan. */
export function repeatedExits(input: View): Signal[] {
  const { exits: limit } = input.limits;
  const unplanned = ofKind(input.current, 'exit').filter(
    ({ data }) => data.exitCode !== 0 && data.planned === false,
  );
  return groups(unplanned, ({ data }) => data.workload)
    .filter(([, exits]) => exits.length >= limit)
    .map(([resource, exits]) => ({
      resource,
      facts: {
        observed: {
          exits: exits.length,
          exitCodes: [...new Set(exits.map(({ data }) => data.exitCode))],
        },
        limits: { exits: limit },
      },
      evidence: exits,
    }));
}

/** R4: one mount short of space in each of the last three minutes. */
export function diskSpace(input: View): Signal[] {
  const { freePct } = input.limits;
  return groups(ofKind(input.current, 'disk'), ({ data }) => data.mount)
    .map(([resource]) => ({ resource, ...mountSamples(input, resource) }))
    .filter(
      ({ samples, gaps }) =>
        !gaps.length && samples.every(({ data }) => data.freePct <= freePct),
    )
    .map(({ resource, samples }) => ({
      resource,
      facts: {
        observed: { freePct: samples.map(({ data }) => data.freePct) },
        limits: { freePct },
      },
      evidence: samples,
    }));
}

const mountSamples = ({ end, current }: View, mount: string) =>
  perMinute(
    'disk',
    ofKind(current, 'disk').filter(({ data }) => data.mount === mount),
    end - 3 * MINUTE,
    end,
  );

/** R5: more errors since the last release. Closeness in time, not a cause. */
export const errorsAfterRelease = (input: View): Signal[] =>
  compareRelease(input).signals;

function compareRelease(input: View): { signals: Signal[]; gaps: Gap[] } {
  const { end, since, history, limits } = input;
  const unknown = (reason: Gap['reason'], kind: Kind = 'deploy') => ({
    signals: [],
    gaps: [{ reason, kind }],
  });
  const clear = { signals: [], gaps: [] };

  const now = currentSamples(input, 'proxy');
  if (now.gaps.length) return { signals: [], gaps: now.gaps };
  const after = traffic(now.samples);
  // Without errors now, no release can matter, known or not.
  if (
    after.total < limits.requests ||
    after.errorRate < limits.releaseErrorPct / 100
  ) {
    return clear;
  }

  const deploys = ofKind(history, 'deploy').filter(
    ({ data }) => data.status === 'success',
  );
  const deploy = deploys.at(-1);
  if (!deploy) return unknown('no_recent_deploy');
  const deployedAt = time(deploy);
  if (deployedAt > end - 5 * MINUTE) return unknown('deploy_too_recent');
  if (deployedAt < Math.max(end - 10 * MINUTE, since)) {
    return unknown('no_recent_deploy');
  }

  const deployMinute = deployedAt - (deployedAt % MINUTE);
  const baselineStart = deployMinute - 10 * MINUTE;
  if (deploys.some((it) => it !== deploy && time(it) >= baselineStart)) {
    return unknown('overlapping_deploys');
  }
  const baseline = perMinute(
    'proxy',
    ofKind(history, 'proxy'),
    baselineStart,
    deployMinute,
  );
  if (baseline.gaps.length) return { signals: [], gaps: baseline.gaps };
  const before = traffic(baseline.samples);
  if (before.total < limits.requests) {
    return unknown('low_baseline_traffic', 'proxy');
  }

  // Whole numbers, because subtracting two rates rounds: 17 / 300 - 8 / 300 < 0.03.
  const [e1, t1, e0, t0] = [
    after.errors,
    after.total,
    before.errors,
    before.total,
  ].map(BigInt) as [bigint, bigint, bigint, bigint];
  const increased =
    100n * (e1 * t0 - e0 * t1) >=
      BigInt(limits.releaseIncreasePoints) * t1 * t0 &&
    e1 * t0 >= BigInt(limits.releaseIncreaseFactor) * e0 * t1;
  if (!increased) return clear;

  const signal: Signal = {
    resource: deploy.service,
    facts: {
      observed: {
        release: deploy.data.release,
        total: after.total,
        errors: after.errors,
        errorRate: after.errorRate,
        baselineTotal: before.total,
        baselineErrors: before.errors,
        baselineErrorRate: before.errorRate,
      },
      limits: {
        requests: limits.requests,
        releaseErrorPct: limits.releaseErrorPct,
        releaseIncreasePoints: limits.releaseIncreasePoints,
        releaseIncreaseFactor: limits.releaseIncreaseFactor,
      },
    },
    evidence: [...baseline.samples, deploy, ...now.samples],
  };
  return { signals: [signal], gaps: [] };
}

/**
 * The last states of a service, one a minute. A sample can be there and still not
 * know. The longest look back is one minute more than the current five.
 */
export function stateSamples({ end, since, history }: View, count: number) {
  const { samples, gaps } = perMinute(
    'state',
    ofKind(history, 'state').filter((event) => time(event) >= since),
    end - count * MINUTE,
    end,
  );
  if (samples.some(({ data }) => data.desired === null)) {
    gaps.push({ reason: 'desired_unknown', kind: 'state' });
  }
  return { samples, gaps };
}

/** Signs that waiting longer does not help. */
const STUCK = ['crash_loop', 'image_pull', 'config'];
const FAILS_TO_START = [...STUCK, 'unschedulable'];

/** Swarm replaces what fails its health check, so nothing may run for a moment. */
const isDown = ({ data: { running, reason } }: Of<'state'>) =>
  running === 0 && reason !== 'unhealthy';

/** R6: a service that should run, and nothing of it does. */
export function serviceDown(input: View): Signal[] {
  const { downMinutes } = input.limits;
  const { samples, gaps } = stateSamples(input, downMinutes);
  const last = samples.at(-1);
  if (
    !last ||
    gaps.length ||
    !samples.every((it) => Number(it.data.desired) > 0 && isDown(it))
  ) {
    return [];
  }
  const { reason } = last.data;
  return [
    {
      resource: last.service,
      facts: {
        observed: {
          desired: Number(last.data.desired),
          minutes: samples.length,
          ...(FAILS_TO_START.includes(reason) &&
            samples.every(({ data }) => data.reason === reason) && { reason }),
        },
        limits: { downMinutes },
      },
      evidence: samples,
    },
  ];
}

/**
 * A sample is a moment, so five minutes lie between six of them. With five, a
 * start that took little more than four minutes would raise an alarm.
 */
const notReadySamples = (input: View) =>
  stateSamples(input, input.limits.notReadyMinutes + 1);

/** R7: some of a service runs, but for too long not all of it is ready. */
export function serviceNotReady(input: View): Signal[] {
  const slow = notReadySamples(input);
  const loop = stateSamples(input, input.limits.crashLoopMinutes);
  const stuck =
    !loop.gaps.length &&
    loop.samples.every(({ data }) => STUCK.includes(data.reason));
  const waiting =
    !slow.gaps.length &&
    slow.samples.every(({ data }) => data.ready < Number(data.desired));
  const samples = stuck ? loop.samples : waiting ? slow.samples : [];
  const last = samples.at(-1);
  if (!last) return [];
  return [
    {
      resource: last.service,
      facts: {
        observed: {
          desired: Number(last.data.desired),
          ready: samples.map(({ data }) => data.ready),
          reason: last.data.reason,
        },
        limits: { samples: samples.length },
      },
      evidence: samples,
    },
  ];
}

/** R8: the platform itself says that memory ran out. An exit code does not. */
export function outOfMemory(input: View): Signal[] {
  const { oomExits } = input.limits;
  const killed = ofKind(input.current, 'exit').filter(({ data }) => data.oom);
  return groups(killed, ({ data }) => data.workload)
    .filter(([, exits]) => exits.length >= oomExits)
    .map(([resource, exits]) => ({
      resource,
      facts: { observed: { exits: exits.length }, limits: { oomExits } },
      evidence: exits,
    }));
}

const domainSamples = ({ end, current, limits }: View, route: string) => {
  const { samples, gaps } = perMinute(
    'route',
    ofKind(current, 'route').filter(({ data }) => data.route === route),
    end - limits.domainMinutes * MINUTE,
    end,
  );
  if (samples.some(({ data }) => data.failure === 'unknown')) {
    gaps.push({ reason: 'not_checked', kind: 'route' });
  }
  return { samples, gaps };
};

/** R10: a certificate that visitors still accept, but not for long. */
export function certificateEnding(input: View): Signal[] {
  const { certificateDays } = input.limits;
  return domainsOf(input).flatMap((resource) => {
    const { samples, gaps } = certificateSamples(input, resource);
    const ends = samples.map((sample) => {
      const { cert, certFrom = '', certTo = '' } = sample.data;
      const until = Date.parse(certTo);
      // Short ones are renewed late: one of six days when a third is left.
      const early = Math.min(
        certificateDays * DAY,
        (until - Date.parse(certFrom)) / 6,
      );
      return {
        until: certTo,
        left: until - time(sample),
        early,
        soon: cert === 'valid' && until - time(sample) < early,
      };
    });
    const last = ends.at(-1);
    if (!last || gaps.length || !ends.every(({ soon }) => soon)) return [];
    // An operator closed the incident of this very certificate.
    const known = settledOf(input, 'R10', resource);
    if (known?.facts.observed.until === last.until) return [];
    return [
      {
        resource,
        facts: {
          observed: {
            daysLeft: Math.max(0, Math.floor(last.left / DAY)),
            until: last.until,
          },
          limits: { days: Math.round((last.early / DAY) * 10) / 10 },
        },
        // It stays for days, and every sample says the same.
        evidence: samples.slice(-1),
      },
    ];
  });
}

const settledOf = ({ settled }: View, rule: string, resource: string) =>
  settled.find((it) => it.rule === rule && it.resource === resource);

const certificateSamples = (input: View, route: string) => {
  const { samples, gaps } = domainSamples(input, route);
  if (samples.some(({ data }) => data.tls && !data.cert)) {
    gaps.push({ reason: 'no_certificate', kind: 'route' });
  }
  return { samples, gaps };
};

export interface Backup {
  backup: string;
  state: 'succeeded' | 'failed' | 'late' | 'retired';
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  /** By when the next success has to come. */
  dueAt: string;
  /** What decided, and when this became true. */
  evidence: Of<'backup'>[];
  since: number;
}

const endOf = ({ at, data }: Of<'backup'>) => Date.parse(data.endedAt ?? at);

/** What the latest runs say about each backup of a service. */
export function backupsOf({ end, history }: View): Backup[] {
  const runs = ofKind(history, 'backup').sort((a, b) => endOf(a) - endOf(b));
  return groups(runs, ({ data }) => data.backup).flatMap(
    ([backup, all]): Backup[] => {
      // By the time of the report: a run may end before it is given up.
      const retired = all.filter(({ data }) => data.status === 'retired');
      const until = Math.max(0, ...retired.map(time));
      const valid = all.filter((run) => time(run) > until);
      const last = (status: string) =>
        valid.findLast(({ data }) => data.status === status);
      const [success, failure] = [last('success'), last('failed')];
      // Without any success, the wait begins with the last failure.
      const first = success ?? failure;
      const latest = valid.at(-1) ?? retired.at(-1);
      if (!latest) return [];
      const base = { backup, evidence: [latest] };
      if (!first) {
        const none = { lastSuccessAt: null, lastFailureAt: null };
        return [{ ...base, ...none, state: 'retired', dueAt: '', since: 0 }];
      }
      const due = latest.data.dueHours * HOUR;
      const missed = Math.floor((end - endOf(first)) / due);
      const failed = failure && latest === failure;
      return [
        {
          ...base,
          state: missed >= 1 ? 'late' : failed ? 'failed' : 'succeeded',
          lastSuccessAt: success ? iso(endOf(success)) : null,
          lastFailureAt: failure ? iso(endOf(failure)) : null,
          dueAt: iso(endOf(first) + due),
          evidence: failed && success ? [success, failure] : [first],
          // Every period without a success is a new miss.
          since: missed >= 1 ? endOf(first) + missed * due : endOf(latest),
        },
      ];
    },
  );
}

const iso = (at: number) => `${new Date(at).toISOString().slice(0, 19)}Z`;

/** R11: a backup that failed, or that did not succeed in time. */
export function backupMissing(input: View): Signal[] {
  return backupsOf(input).flatMap(
    ({ backup, state, lastSuccessAt, lastFailureAt, evidence, since }) => {
      if (state !== 'late' && state !== 'failed') return [];
      // An operator closed an incident that already said so.
      const known = settledOf(input, 'R11', backup);
      if (known && since < known.closedAt.getTime()) return [];
      const last = evidence.at(-1);
      const failed = last?.data.status === 'failed';
      const from = Date.parse(lastSuccessAt ?? lastFailureAt ?? '');
      return [
        {
          resource: backup,
          facts: {
            observed: {
              status: state,
              hours: Math.floor((input.end - from) / HOUR),
              succeeded: Number(lastSuccessAt !== null),
              failed: Number(failed),
              lastSuccess: lastSuccessAt ?? '',
            },
            limits: { dueHours: last?.data.dueHours ?? 0 },
          },
          evidence,
        },
      ];
    },
  );
}

const domainsOf = ({ current }: View) => [
  ...new Set(ofKind(current, 'route').map(({ data }) => data.route)),
];

/**
 * What only a proxy or a failed connection says. Any other answer is the app's own
 * business. A proxy forgets the domain of a service that is not ready, and says 404.
 */
export const fails = ({
  data: { status, failure, backend },
}: Pick<Of<'route'>, 'data'>) =>
  status === null
    ? failure !== 'unknown'
    : [502, 503, 504].includes(status) ||
      (status === 404 && backend === 'no_address');

/** Whether every domain of a service answered in each of the last minutes. */
export function domainAnswers(input: View): 'all' | 'missing' | 'failing' {
  const domains = domainsOf(input).map((route) => domainSamples(input, route));
  if (domains.some(({ gaps }) => gaps.length)) return 'missing';
  return domains.some(({ samples }) => samples.some(fails)) ? 'failing' : 'all';
}

/** R9: a domain that gives its visitors no answer of the app. */
export function domainDown(input: View): Signal[] {
  const { domainMinutes } = input.limits;
  const states = stateSamples(input, domainMinutes).samples;
  // Somebody stopped the service, so its domain has to fail.
  if (states.at(-1)?.data.desired === 0) return [];
  return domainsOf(input).flatMap((resource) => {
    const { samples, gaps } = domainSamples(input, resource);
    const last = samples.at(-1);
    if (!last || gaps.length || !samples.every(fails)) return [];
    const { status, failure, port, tls } = last.data;
    const { cause, shownByState } = causeOf(samples, states);
    return [
      {
        resource,
        facts: {
          observed: {
            status: status ?? 0,
            failure,
            cause,
            port: port ?? 0,
            tls: Number(tls),
            minutes: samples.length,
          },
          limits: { domainMinutes },
        },
        evidence: shownByState ? [...samples, ...states] : samples,
      },
    ];
  });
}

/** The first line that the samples show. None of them proves more than it says. */
function causeOf(routes: Of<'route'>[], states: Of<'state'>[]) {
  const { failure, cert } = routes.at(-1)?.data ?? {};
  const state = states.at(-1)?.data;
  const [backend, ...others] = new Set(routes.map(({ data }) => data.backend));
  const from = (cause: string, shownByState = false) => ({
    cause,
    shownByState,
  });
  if (failure === 'dns') return from('dns');
  if (state && states.every(isDown)) {
    return from('off', true);
  }
  for (const { data } of states.toReversed()) {
    // While others serve, what holds one back does not explain the domain.
    if (data.ready === 0 && STUCK.includes(data.reason)) {
      return from(data.reason, true);
    }
  }
  if (state && (state.ready === 0 || state.ready < Number(state.desired))) {
    return from('not_ready', true);
  }
  if (failure === 'refused') return from('proxy');
  if (failure === 'tls')
    return from(cert && cert !== 'valid' ? `cert_${cert}` : 'tls');
  // It changed from minute to minute, so no single one explains all of them.
  if (!backend || others.length) return from('unknown');
  return from(backend, backend === 'refused' && states.length > 0);
}

/** For each rule, what is absent before "no signal" may be read as "clear". */
export const GAPS = {
  R1: (input: View): Gap[] => [
    ...currentSamples(input, 'db').gaps,
    ...(fullPairs(input).some(({ pair }) =>
      pair.some(({ data }) => data.rejected === null),
    )
      ? [{ reason: 'refusals_unknown', kind: 'db' } as const]
      : []),
  ],
  R2: (input: View) => currentSamples(input, 'proxy').gaps,
  // Exits arrive only when something stops, so silence may be a dead source.
  R3: (input: View, workload: string): Gap[] => {
    const possible = ofKind(input.current, 'exit').filter(
      ({ data }) =>
        data.workload === workload &&
        data.exitCode !== 0 &&
        data.planned !== true,
    );
    const undecided =
      possible.length >= input.limits.exits &&
      possible.some(({ data }) => data.planned === null);
    return [
      ...(undecided
        ? [{ reason: 'intent_unknown', kind: 'exit' } as const]
        : []),
      { reason: 'no_heartbeat', kind: 'exit' },
    ];
  },
  R4: (input: View, mount: string) => mountSamples(input, mount).gaps,
  R5: (input: View) => compareRelease(input).gaps,
  R6: (input: View) => stateSamples(input, input.limits.downMinutes).gaps,
  R7: (input: View) => notReadySamples(input).gaps,
  R8: (): Gap[] => [{ reason: 'no_heartbeat', kind: 'exit' }],
  R9: (input: View, route: string) => domainSamples(input, route).gaps,
  R10: (input: View, route: string) => certificateSamples(input, route).gaps,
  R11: (input: View, backup: string): Gap[] =>
    backupsOf(input).some((it) => it.backup === backup)
      ? []
      : [{ reason: 'no_backup_report', kind: 'backup' }],
};

const groups = <T>(items: T[], key: (item: T) => string): [string, T[]][] => [
  ...Map.groupBy(items, key),
];
