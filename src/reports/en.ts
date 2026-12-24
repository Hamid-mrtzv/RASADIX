import { FORMAT } from '../language.js';
import type { ReportWords } from './report.js';

const { count, plain, percent, rate, list, time } = FORMAT.en;
const atLeast = (value: string) => `at least ${value}`;
const many = (value: unknown, one: string, more = `${one}s`) =>
  `${count(value)} ${Number(value) === 1 ? one : more}`;

/** What the last sample adds to "not ready". */
const NOT_READY: Record<string, string> = {
  crash_loop: ', and it keeps restarting',
  unhealthy: ', and its health check fails',
  image_pull: ', and its image cannot be pulled',
  config: ', and it cannot run with its settings',
  unschedulable: ', and no node accepts another replica',
};

/** What the platform says about a service that does not come up. */
const NO_START: Record<string, { shows: string; next: string }> = {
  crash_loop: {
    shows:
      'The service keeps restarting and does not stay up. The cause is not known from this data.',
    next: 'Read the last log before each stop.',
  },
  image_pull: {
    shows:
      'The service does not run because its image cannot be pulled. Whether the name is wrong or the registry refuses access is not known from this data.',
    next: 'Check the name and tag of the image, and whether the node may read its registry.',
  },
  config: {
    shows:
      'The platform cannot run the service with its current settings. Which setting is wrong is not known from this data.',
    next: 'Check that the Secret and ConfigMap of the service exist, and check its start command.',
  },
  unschedulable: {
    shows:
      'No node accepts this service. Whether there is too little room or a node condition is not met is not known from this data.',
    next: 'Compare the memory and CPU the service requests with what the nodes have free, and read its node conditions.',
  },
};

/** How the last check of a domain ended, when no answer came. */
const FAILURES: Record<string, string> = {
  dns: 'the name was not found',
  refused: 'the connection was refused',
  closed: 'the connection was closed before an answer came',
  timeout: 'no answer came in time',
  tls: 'no secure connection was made',
};

/** What the samples show about the cause, and what to look at. Never more than that. */
const CAUSES: Record<
  string,
  (port: string) => { shows: string; next: string }
> = {
  off: () => ({
    shows:
      'No replica of the service is running, so nothing is there to answer. Why it is down is not known from this check.',
    next: 'Read the exit code and the last log before the stop.',
  }),
  not_ready: () => ({
    shows:
      'The service runs, but not all of its replicas are ready. Why they are not is not known.',
    next: 'Read the health check result and the log of a replica that is not ready.',
  }),
  refused: (port) => ({
    // Without one shared port the number is 0.
    shows: `Nothing listens on ${port === plain(0) ? 'the configured port' : `port ${port}`} of the service. The port of the domain may be wrong, or the program may listen only on its own internal address; which of the two is not known from this data.`,
    next: 'Compare the port set for the domain with the port and address the program writes in its log.',
  }),
  no_address: () => ({
    shows: 'The proxy has no target for this domain.',
    next: 'Check the domain settings, the network the service shares with the proxy, and the health of the service.',
  }),
  timeout: () => ({
    shows: 'The connection to the target got no reply. The cause is not known.',
    next: 'Check the network between the proxy and the service, and the firewall.',
  }),
  open: () => ({
    shows:
      'The target accepts connections. So the error comes from the program itself or from the time limit of the proxy; which of the two is not known.',
    next: 'Read the log of the program at the time of these checks, and compare its response time with the time limit of the proxy.',
  }),
  dns: () => ({
    shows:
      'This name cannot be found from this server. Whether it can be found elsewhere was not checked.',
    next: 'Check the DNS record of the domain and when the domain expires.',
  }),
  tls: () => ({
    shows:
      'No secure connection to this domain was made. Whether the certificate or something else is the problem is not known from this data.',
    next: 'Check the certificate of the domain and the log of its issue in the proxy.',
  }),
  cert_expired: () => ({
    shows:
      'The certificate of this domain has expired and browsers refuse it. Why it was not renewed is not known from this check.',
    next: 'Check the renewal log in the proxy, and whether domain validation requests reach this server.',
  }),
  cert_early: () => ({
    shows: 'The certificate of this domain is not valid yet.',
    next: 'Check the clock of this server and the start date of the certificate.',
  }),
  cert_name: () => ({
    shows:
      'The certificate served for this domain belongs to another name. The certificate of the domain itself may not have been issued yet; that is not known from this check.',
    next: 'Check the certificate settings of this domain in the proxy and the log of its issue.',
  }),
  cert_chain: () => ({
    shows:
      'The signer of the certificate of this domain is not known, or its chain is incomplete. A certificate the proxy made itself looks the same.',
    next: 'Check that the certificate chain is complete, and read the log of its issue in the proxy.',
  }),
  proxy: () => ({
    shows:
      'The proxy itself refused the connection, so this error says nothing about the program.',
    next: 'Check whether the proxy runs and listens on the port of this domain.',
  }),
};
const NO_CAUSE = {
  shows:
    'The cause is not known: the state of the target was not seen in these minutes, or it changed between them.',
  next: 'Check the health of the service, the port of the domain and the log of the proxy, one by one.',
};

const WORDS: ReportWords['findings'] = {
  R1: ({ observed, limits }) => ({
    observed: `In two consecutive minutes, database connections reached ${list(observed.usedRatios, rate)} of capacity and ${many(observed.rejected, 'connection was', 'connections were')} refused.`,
    caution:
      'Pressure on capacity is likely. A connection leak, or this service being at fault, is not proven.',
    next: 'Compare the number of program replicas and the pool limit of each with the capacity of the database.',
    table: [
      {
        label: 'Capacity in use, two minutes',
        value: list(observed.usedRatios, rate),
        limit: atLeast(percent(limits.usedPct)),
      },
      {
        label: 'Refused connections',
        value: count(observed.rejected),
        limit: atLeast(count(limits.rejected)),
      },
    ],
  }),
  R2: ({ observed, limits }) => ({
    observed: `Of ${many(observed.total, 'request')}, ${count(observed.gatewayNoOrigin)} (${rate(observed.gatewayRate)}) got a gateway error, with no reply from the origin on record.`,
    caution:
      'An unhealthy origin, a wrong route and an expired time limit are all possible. None of them is proven.',
    next: 'Check the health of the origin, the route to the service and the time limit, one by one.',
    table: [
      {
        label: 'Requests',
        value: count(observed.total),
        limit: atLeast(count(limits.requests)),
      },
      {
        label: 'Errors with no reply from the origin',
        value: count(observed.gatewayNoOrigin),
        limit: atLeast(count(limits.gatewayErrors)),
      },
      {
        label: 'Share of all requests',
        value: rate(observed.gatewayRate),
        limit: atLeast(percent(limits.gatewayPct)),
      },
    ],
  }),
  R3: ({ observed, limits }, workload) => ({
    observed: `Workload ${workload} stopped ${many(observed.exits, 'time')} in five minutes without a plan. Exit code: ${list(observed.exitCodes, count)}.`,
    caution:
      'An exit code alone does not prove a cause. Code 137, for example, does not have to mean a lack of memory.',
    next: 'Check the exit history and the last log before each stop.',
    table: [
      {
        label: 'Unplanned exits',
        value: count(observed.exits),
        limit: atLeast(count(limits.exits)),
      },
    ],
  }),
  R4: ({ observed, limits }, mount) => ({
    observed: `Free space on partition ${mount} was ${list(observed.freePct, percent)} in three consecutive minutes.`,
    caution: 'What filled the space is not known from this data.',
    next: 'Check how disk use grows and how logs are rotated.',
    table: [
      {
        label: 'Free space',
        value: list(observed.freePct, percent),
        limit: `at most ${percent(limits.freePct)}`,
      },
    ],
  }),
  R5: ({ observed, limits }) => ({
    observed: `After release ${observed.release}, ${count(observed.errors)} of ${many(observed.total, 'request')} failed. The error rate went from ${rate(observed.baselineErrorRate)} to ${rate(observed.errorRate)}.`,
    caution:
      'This is only closeness in time. That the release caused the errors is not proven.',
    next: 'Check what differs from the previous version, how traffic changed, and the dependencies.',
    table: [
      {
        label: 'Error rate before the release',
        value: `${rate(observed.baselineErrorRate)} (${count(observed.baselineErrors)} of ${count(observed.baselineTotal)})`,
        limit: `${atLeast(count(limits.requests))} requests`,
      },
      {
        label: 'Error rate after the release',
        value: `${rate(observed.errorRate)} (${count(observed.errors)} of ${count(observed.total)})`,
        limit: atLeast(percent(limits.releaseErrorPct)),
      },
      {
        label: 'Increase',
        value: many(
          (Number(observed.errorRate) - Number(observed.baselineErrorRate)) *
            100,
          'percentage point',
        ),
        limit: `${atLeast(count(limits.releaseIncreasePoints))} points and ${count(limits.releaseIncreaseFactor)} times`,
      },
    ],
  }),
  R6: ({ observed, limits }) => ({
    observed: `For ${many(observed.minutes, 'consecutive minute')} no replica of this service was running, although ${count(observed.desired)} should be.`,
    caution:
      NO_START[String(observed.reason)]?.shows ??
      'Why it is down is not known from this data. Nothing shows that somebody stopped it on purpose either.',
    next:
      NO_START[String(observed.reason)]?.next ??
      'Check the exit code, the last log before the stop and the last change to the service.',
    table: [
      {
        label: 'Minutes without a running replica',
        value: count(observed.minutes),
        limit: atLeast(count(limits.downMinutes)),
      },
    ],
  }),
  R7: ({ observed, limits }) => {
    const ready = [observed.ready].flat();
    return {
      observed: `In ${many(ready.length, 'consecutive check')}, one a minute, not all replicas of this service were ready. At the last check ${count(ready.at(-1))} of ${many(observed.desired, 'replica')} was ready${NOT_READY[String(observed.reason)] ?? ''}.`,
      caution:
        'Why it is not ready is not known. The service may still answer some requests.',
      next:
        NO_START[String(observed.reason)]?.next ??
        'Read the health check result and the last log of a replica that is not ready.',
      table: [
        {
          label: 'Consecutive checks not ready',
          value: count(ready.length),
          limit: atLeast(count(limits.samples)),
        },
        {
          label: 'Ready replicas at each check',
          value: list(ready, count),
          limit: count(observed.desired),
        },
      ],
    };
  },
  R8: ({ observed, limits }, workload) => ({
    observed: `Workload ${workload} was stopped ${many(observed.exits, 'time')} in five minutes for lack of memory.`,
    caution:
      'Whether the memory limit is too low or the program uses too much is not known.',
    next: 'Compare the memory limit of the service with what it used before the stop.',
    table: [
      {
        label: 'Stops reported as out of memory',
        value: count(observed.exits),
        limit: atLeast(count(limits.oomExits)),
      },
    ],
  }),
  R9: ({ observed, limits }, domain) => {
    const answer =
      FAILURES[String(observed.failure)] ??
      `code ${plain(observed.status)} came back`;
    const { shows, next } =
      CAUSES[String(observed.cause)]?.(plain(observed.port)) ??
      NO_START[String(observed.cause)] ??
      NO_CAUSE;
    return {
      observed: `Domain ${domain} gave no answer from the program in ${many(observed.minutes, 'consecutive check')}, one a minute. At the last check ${answer}.`,
      caution: shows,
      next,
      table: [
        {
          label: 'Consecutive failed checks',
          value: count(observed.minutes),
          limit: atLeast(count(limits.domainMinutes)),
        },
      ],
    };
  },
  R10: ({ observed, limits }, domain) => ({
    observed: `The certificate of ${domain} is valid until ${time(String(observed.until))}, Tehran time. At the last check ${Number(observed.daysLeft) < 1 ? 'less than one day' : many(observed.daysLeft, 'day')} remained.`,
    caution:
      'The domain still works. Whether automatic renewal failed or just has not happened yet is not known from this data.',
    next: 'Check the renewal log in the proxy, and whether domain validation requests reach this server.',
    table: [
      {
        label: 'Full days until it expires',
        value: count(observed.daysLeft),
        limit: `less than ${count(limits.days)}`,
      },
    ],
  }),
  R11: ({ observed, limits }, backup) => {
    const succeeded = observed.succeeded === 1;
    const failed = observed.failed === 1;
    const last = succeeded
      ? `The last successful backup of ${backup} was on ${time(String(observed.lastSuccess))}, Tehran time.`
      : `No successful backup of ${backup} has been reported.`;
    const now =
      observed.status === 'late'
        ? `The next backup is overdue${failed ? ', and the last run failed' : ' and nothing was heard of it'}.`
        : 'The last run failed.';
    return {
      observed: `${last} ${now}`,
      caution: failed
        ? 'Why it failed is not known from this data. Whether earlier backups are intact was not checked either.'
        : 'The backup may not have run, or it ran and its report did not arrive. Which of the two is not known from this data.',
      next: failed
        ? 'Check the log of the last backup run and the free space where it is stored.'
        : 'Check whether the backup schedule is on, and whether a new file is where backups are stored.',
      table: [
        {
          label: succeeded
            ? 'Hours since the last successful backup'
            : 'Hours since the last failure',
          value: count(observed.hours),
          limit: `less than ${count(limits.dueHours)}`,
        },
      ],
    };
  },
};

const KINDS: ReportWords['kinds'] = {
  proxy: 'proxy',
  db: 'database',
  exit: 'exit',
  disk: 'disk',
  deploy: 'release',
  state: 'state',
  route: 'domain',
  storage: 'disk usage',
  backup: 'backup',
  log: 'log',
};

export const en: ReportWords = {
  findings: WORDS,
  kinds: KINDS,
  checks: {
    DB_CAPACITY:
      'Look at the capacity of the database and its open connections.',
    POOL_BUDGET:
      'Compare the pool limits of all program replicas together with the capacity of the database.',
    ROUTE_HEALTH:
      'Check the route to the service and the time limit of the gateway.',
    BACKEND_READINESS: 'Check whether the origin is up and ready to answer.',
    EXIT_HISTORY: 'Check the exit history and the last log before each stop.',
    MEMORY_EVENTS:
      'Look at memory use and out-of-memory events at the time of each stop.',
    DISK_GROWTH: 'Check which path takes the space and how fast it grows.',
    ROTATION_POLICY: 'Check how logs are rotated and how long they are kept.',
    RELEASE_DIFF:
      'Check what differs between this release and the previous one.',
    HEALTH_CHECK:
      'Look at the health check command of the service and its last result.',
    MEMORY_LIMIT:
      'Compare the memory limit of the service with what it used before the stop.',
    CERT_RENEWAL: 'Read the renewal log of this certificate in the proxy.',
    BACKUP_RUN:
      'Check the log of the last backup run and the free space where it is stored.',
    BACKUP_SCHEDULE:
      'Check whether the backup schedule is on and matches the reported interval.',
    TRAFFIC_SHIFT:
      'Compare the volume and kind of traffic before and after the release.',
  },
  reasons: {
    no_heartbeat: {
      text: 'A silent exit source does not show that nothing stopped.',
      next: 'Look at the current state of the workload directly in Docker.',
    },
    intent_unknown: {
      text: 'Whether the exits were planned is not known.',
      next: 'Ask the team whether these stops were planned.',
    },
    desired_unknown: {
      text: 'Whether this service should be running is not known.',
      next: 'Look at the service in Docker and ask the team whether it should be on.',
    },
    no_recent_deploy: {
      text: 'There are many errors, and no successful release is on record in the compared period.',
      next: 'Check other changes, such as configuration and dependencies.',
    },
    deploy_too_recent: {
      text: 'Five minutes have not passed since the last release.',
      next: 'Wait a few minutes and open this page again.',
    },
    overlapping_deploys: {
      text: 'Several releases close together make the comparison unclear.',
      next: 'Compare when the errors began with the time of each release.',
    },
    not_checked: {
      text: 'This domain could not be checked.',
      next: 'Check whether the collector can look up domain names.',
    },
    refusals_unknown: {
      text: 'Database connections are close to the limit, but whether any was refused is not known.',
      next: 'Look for refused connections in the log of the database.',
    },
    no_certificate: {
      text: 'The certificate of this domain was not seen in these minutes.',
      next: 'Look into the problem of the domain itself first.',
    },
    no_backup_report: {
      text: 'Nothing was heard of this backup.',
      next: 'Check whether the backup run sends its result to RASADIX.',
    },
    low_baseline_traffic: {
      text: 'There was too little traffic before the release to compare with.',
      next: 'Read the errors themselves in the program log; comparing the rates is not reliable.',
    },
  },
  missing: (amount, kind, sources) => {
    const samples = `${count(amount)} ${KINDS[kind]} minute ${amount === 1 ? 'sample' : 'samples'}`;
    return sources.length
      ? {
          text: `${samples} did not arrive from source ${sources.join(' and ')}.`,
          next: 'Check that the sender runs, and when it was last heard from on the sources page.',
        }
      : {
          text: `${samples} did not arrive, and no active source is registered for this data.`,
          next: 'Register a source for this data.',
        };
  },
};
