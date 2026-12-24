import { FORMAT } from '../../../language.js';
import type { Words } from './fa.js';

const { count } = FORMAT.en;
const many = (amount: number, one: string, more = `${one}s`) =>
  `${count(amount)} ${amount === 1 ? one : more}`;

export const en: Words = {
  brand: 'RASADIX',
  comma: ', ',
  of: (some, all) => `${some} of ${all}`,
  unknown: 'Not known',
  shell: {
    skip: 'Skip to main content',
    main: 'Main',
    services: 'Services',
    incidents: 'Incidents',
    sources: 'Sources',
    logout: 'Sign out',
    operator: 'Operator',
    viewer: 'Viewer',
    light: 'Light mode',
    dark: 'Dark mode',
    tehran: 'All times are Tehran time.',
  },
  login: {
    title: 'Sign in',
    user: 'Username',
    password: 'Password',
    show: 'Show password',
    hide: 'Hide password',
    submit: 'Sign in',
    failed: 'The username or password is wrong.',
  },
  states: { open: 'Open', acknowledged: 'Acknowledged', closed: 'Closed' },
  severities: { critical: 'Critical', warning: 'Warning' },
  verdicts: { strong: 'Strong evidence', context: 'Context' },
  opinions: { right: 'Right', wrong: 'Wrong', unsure: 'Not sure' },
  subjects: { rules: 'Rules', model: 'Order suggested by the model' },
  actions: {
    opened: 'Incident opened',
    revised: 'Result changed',
    acknowledged: 'Acknowledged',
    closed: 'Closed',
    feedback: 'Feedback',
  },
  kinds: {
    proxy: 'Proxy',
    db: 'Database',
    exit: 'Exit',
    disk: 'Disk',
    deploy: 'Release',
    state: 'State',
    route: 'Domain',
    storage: 'Docker usage',
    backup: 'Backup',
    log: 'Log error code',
  },
  fields: {
    total: 'Requests',
    errors: 'Errors',
    upstream5xx: 'Origin errors',
    gatewayNoOrigin: 'No reply from the origin',
    used: 'Connections in use',
    capacity: 'Capacity',
    rejected: 'Refused connections',
    workload: 'Workload',
    exitCode: 'Exit code',
    planned: 'Planned',
    oom: 'Out of memory',
    mount: 'Partition',
    freePct: 'Free space, percent',
    release: 'Release',
    status: 'Result',
    desired: 'Replicas needed',
    running: 'Running',
    ready: 'Ready',
    reason: 'Sign',
    app: 'Kind of program',
    object: 'Address in Kubernetes',
    route: 'Domain',
    tls: 'Encrypted',
    failure: 'Why there was no answer',
    backend: 'Target',
    port: 'Port',
    image: 'Image fingerprint',
    tag: 'Version',
    cert: 'Certificate',
    certFrom: 'Certificate valid from',
    certTo: 'Certificate valid until',
    backup: 'Backup',
    dueHours: 'Hours until the next backup is due',
    endedAt: 'Ended at',
  },
  values: {
    true: 'Yes',
    false: 'No',
    null: 'Not known',
    success: 'Succeeded',
    failed: 'Failed',
    none: 'None',
    crash_loop: 'Keeps restarting',
    image_pull: 'Image cannot be pulled',
    config: 'Cannot run with these settings',
    unschedulable: 'No node accepts it',
    unhealthy: 'Health check failed',
    unknown: 'Not known',
    other: 'Other',
    dns: 'Name not found',
    refused: 'Connection refused',
    closed: 'Connection closed without a reply',
    timeout: 'No reply',
    tls: 'No secure connection',
    open: 'Connection made',
    no_address: 'No target',
    retired: 'Retired',
    valid: 'Valid',
    expired: 'Expired',
    early: 'Not valid yet',
    name: 'Issued for another name',
    chain: 'Invalid chain',
  },
  incidents: {
    all: 'All',
    state: 'State',
    service: 'Service',
    allServices: 'All services',
    show: 'Show',
    severity: 'Severity',
    first: 'First evidence',
    last: 'Last evidence',
    windows: 'Seen',
    staleSource: 'Stale source',
    corrected: 'Corrected',
    noMatch: (all) => <>No incident matches this filter. {all('Show all')}</>,
    none: (sources) => (
      <>
        No incidents are on record. That does not mean the services are healthy;
        also check that {sources('data arrives from the sources')}.
      </>
    ),
    older: 'Older',
  },
  incident: {
    title: (service) => `Incident: ${service}`,
    summary: 'Summary',
    worst: 'Highest severity',
    version: 'Version',
    opened: 'Opened',
    lastRelease: 'Last release',
    lastSample: 'Last sample received',
    evaluated: 'Evaluated until',
    closedAt: 'Closed',
    closeReason: 'Reason for closing',
    suggestsClosing:
      'The problems of this incident were not seen in the last three windows. If they are solved, you can close it.',
    seen: 'What was seen',
    corrected:
      'Late data corrected the findings of this incident, and none of them holds any more.',
    windows: (verdict, windows) =>
      `${verdict}, ${many(windows, 'window')}, the last one until `,
    value: 'Value',
    observed: 'Observed',
    limit: 'Threshold',
    next: 'Next check',
    commands: 'Commands for this check',
    commandsNote:
      'These commands only read. RASADIX does not run them; run them on the server yourself. If you gave a container a name of your own, put that name in the command.',
    copy: 'Copy command',
    copied: 'Copied',
    evidence: (amount) =>
      many(amount, 'piece of evidence', 'pieces of evidence'),
    eventTime: 'Event time',
    kind: 'Kind',
    source: 'Source',
    delay: 'Arrived after',
    seconds: (amount) => many(amount, 'second'),
    data: 'Data',
    disk: 'Disk',
    unknown: 'What is not known',
    history: 'History',
    historyCut: (amount) => `Only the last ${count(amount)} are shown.`,
    time: 'Time',
    actor: 'Who',
    system: 'System',
    action: 'Action',
    detail: 'Detail',
    superseded: (amount) =>
      `${many(amount, 'earlier result')} set aside after late data`,
  },
  changes: {
    title: 'What changed?',
    note: (from, to) => (
      <>
        From {from} to {to}. Closeness in time does not show that any of these
        was the cause.
      </>
    ),
    cut: (amount) => `Only the first ${count(amount)} are shown.`,
    nothingKnown:
      'The version and replica count of this service are not known for this period. Samples are kept for a few days only.',
    nothing: 'Nothing was found. ',
    versionFrom: (from) => <>The version is known from {from}. </>,
    countFrom: (from) => (
      <>The number of replicas needed is known from {from}. </>
    ),
    versionUnknown: 'The version is not known for this period. ',
    countUnknown:
      'The number of replicas needed is not known for this period. ',
    settings: 'Changes to settings are not seen.',
    between: (from, to) => (
      <>
        Between {from} and {to}
      </>
    ),
    image: (from, to) => (
      <>
        The version went from {from} to {to}.
      </>
    ),
    count: (from, to) =>
      `The number of replicas needed went from ${count(from)} to ${count(to)}.`,
    stopped: (workload, code) => (
      <>
        {workload} stopped with code {code}
      </>
    ),
    times: (amount, last) => (
      <>
        {`, ${many(amount, 'time')} until `}
        {last}
      </>
    ),
    intentUnknown: '. Whether somebody asked for it is not known.',
    intended: '. Somebody asked for it.',
    unintended: '.',
    deploy: (release, success) => (
      <>
        Release {release}
        {success ? ' succeeded.' : ' failed.'}
      </>
    ),
  },
  logs: {
    title: 'Known errors in the log',
    note: 'Only the code and the count of an error left the server, not the text of the log. They are context and do not prove a cause.',
    line: (label, amount, from, to) => (
      <>
        {`${label}: ${many(amount, 'time')}, from `}
        {from} to {to}
      </>
    ),
    limits:
      'Only a few known errors are counted, in the last five hundred lines of each minute in which the service had a problem.',
    codes: {
      connection_refused: 'Connection refused',
      too_many_connections: 'More connections than capacity',
      auth_failed: 'Sign-in to the database or another service was refused',
      disk_full: 'Disk space ran out',
      out_of_memory: 'Memory ran out',
      port_in_use: 'Port was already in use',
      dns: 'Target name not found',
      timeout: 'Time limit reached',
      permission_denied: 'Access was not allowed',
      module_missing: 'A module or library was not found',
    },
  },
  explanation: {
    title: 'Suggested order of checks',
    note: (model) => (
      <>
        Model {model} suggested this order. The findings, the numbers and the
        text of the checks do not come from the model.
      </>
    ),
    none: (reason) =>
      `The model suggested no order: ${reason}. The report above is complete and does not need the model.`,
    waiting:
      'The model has not suggested an order yet. The report above is complete and does not need the model.',
    fallbacks: {
      stale: 'the result changed in the meantime',
      closed: 'the incident was closed before the model answered',
      no_findings: 'there was no finding to ask about',
      invalid_input: 'the data of the finding was not suitable for the model',
      too_large: 'there was too much evidence',
      quota: 'the daily limit of requests is reached',
      model_off: 'the model was switched off',
      timeout: 'the model did not answer in time',
      interrupted: 'the request was interrupted',
      service_error: 'the model service returned an error',
      incomplete: 'the answer of the model was incomplete',
      invalid_json: 'the answer of the model could not be read',
      invalid_schema: 'the answer of the model did not match the contract',
      wrong_rules: 'the answer of the model did not match the findings',
      wrong_evidence: 'the answer of the model did not match the evidence',
    },
  },
  act: {
    acknowledge: 'Acknowledge',
    acknowledgeNote: 'Shows the team that somebody is looking into it.',
    close: 'Close incident',
    closeReason: 'Reason for closing',
    feedback: 'Feedback',
    legend: {
      rules: 'How good were these findings?',
      model: 'How good was this order of checks?',
    },
    note: 'Note (optional)',
    send: 'Send feedback',
  },
  disks: {
    mount: 'Partition',
    free: 'Free space',
    when: 'When will it be full?',
    last: 'Last sample',
    filling: (at) => <>At this rate, around {at}</>,
    far: 'At this rate, in more than thirty days',
    full: 'It is full',
    steady: 'No clear movement towards full in the last hours',
    noEstimate: {
      old: 'Not known; no recent sample has arrived',
      short: 'Not known; there are not yet six hours of unbroken data',
      unstable: 'Not known; there is no steady trend',
    },
    storage: (service) => <>What Docker takes of disk {service}</>,
    parts: {
      images: 'All images',
      containers: 'Writable container layers',
      volumes: 'Volumes',
      buildCache: 'Build cache',
    },
    measured: 'Measured at',
    note: 'Docker itself reports these numbers. Container logs are in none of them and take disk space of their own.',
    gigabytes: (amount) => `${count(amount)} GB`,
    megabytes: (amount) => `${count(amount)} MB`,
  },
  services: {
    states: {
      broken: 'Broken',
      unknown: 'Unknown',
      off: 'Off on purpose',
      healthy: 'Healthy',
    },
    reasons: {
      source_silent:
        'No recent data has arrived from the source of this service',
      removed: 'The collector no longer sees it; it may have been removed',
      few_samples: 'Not all of the last three full minutes were seen',
      desired_unknown: 'Whether it should be running is not known',
      not_ready_yet: 'It was not always ready in the last three minutes',
      domain_missing: 'The check of one of its domains is incomplete',
      refusals_unknown:
        'Database connections are near the limit, and whether any was refused is not known',
      domain_failing:
        'One of its domains did not always answer in the last three minutes',
    },
    silent: (collector, since) =>
      since ? (
        <>
          Collector {collector} has been silent since {since}. Until it is back,
          the state of its services is not known.
        </>
      ) : (
        <>
          Collector {collector} has not sent anything yet. Until it does, the
          state of its services is not known.
        </>
      ),
    checkedUntil: (at) => <>Checked until {at}</>,
    filter: 'Show by state',
    all: 'All',
    noneInState: 'No service is in this state.',
    service: 'Service',
    state: 'State',
    why: 'Why',
    ready: 'Ready replicas',
    last: 'Last heard from',
    openIncident: 'Open incident',
    desiredUnknown: 'unknown',
    none: (sources) => (
      <>
        No service has sent its state. That does not mean they are healthy; look
        at the {sources('sources')}.
      </>
    ),
    unwatched:
      'Other data arrives from these, but whether they run is not reported:',
    disk: 'Disk',
    noDisk:
      'No disk data arrived in the last twelve hours, so its state is not known.',
    backup: 'Backups',
    noBackup:
      'No backup has reported. So whether backups are made is not known.',
    backupStates: {
      succeeded: 'Succeeded',
      failed: 'Last run failed',
      late: 'Overdue',
    },
    lastSuccess: 'Last success',
    lastFailure: 'Last failure',
    due: 'Next success due',
    notReported: 'Not reported',
    databases: 'Database connections',
    database: 'Database',
    connections: 'Open connections',
    refused: 'Refused in that minute',
    lastSample: 'Last sample',
    certificates: 'Domain certificates',
    domain: 'Domain',
    certificate: 'Certificate',
    until: 'Valid until',
    checked: 'What is checked?',
    rules: [
      [
        'Healthy',
        ' means that in the last three full minutes all needed replicas were running and their health check, if there is one, did not fail. If a domain of the service is known, it answered in all three minutes.',
      ],
      [
        'Broken',
        ' means that one of the rules has strong evidence: down, not ready, repeated stops, too little memory or disk space, database connections near capacity, gateway errors or a domain that does not answer.',
      ],
      [
        'Off on purpose',
        ' means that somebody stopped it, or that its work is done.',
      ],
      [
        '',
        'The first page of every known domain is requested once a minute, from this server. A domain the collector does not know is not checked, and nothing is said about it beside its service.',
      ],
      [
        '',
        'The certificate of every encrypted domain is read at the same time. A warning comes fourteen days before it expires, later for short-lived certificates. If you close that incident, no new one opens for the same certificate. This warning and the backup warning do not make a service broken.',
      ],
      [
        '',
        'A backup is known only after it has reported at least once. Whether its file is intact is not checked.',
      ],
      [
        '',
        'If the collector was told about a database, its connections are counted every minute. PostgreSQL does not say how many it refused. One is recorded only when the connection of the collector itself is refused.',
      ],
      [
        '',
        'When a disk will be full is said only with at least six hours of unbroken data and a steady trend.',
      ],
      [
        '',
        'Whether the content of an answer is right is not checked. A 404 or 500 from the program itself does not count as a broken domain.',
      ],
    ],
  },
  sources: {
    note: 'A source that should send a sample every minute and has been silent for more than three minutes is stale. Releases and exits do not show that a source is alive.',
    states: {
      fresh: 'Fresh',
      stale: 'Stale',
      irregular: 'No regular samples',
      disabled: 'Disabled',
    },
    none: 'No source is registered yet.',
    source: 'Source',
    state: 'State',
    last: 'Last received',
    never: 'Never',
    env: 'Environment',
    services: 'Services',
    discovers: 'All, found automatically',
    kinds: 'Data',
    missing: (kind) => `Missing: ${kind}`,
    silences: 'Silent collectors',
    collector: 'Collector',
    silentFrom: 'Last heard from before the silence',
    silentTo: 'Until',
    stillSilent: 'Still silent',
    scans: 'Last evaluation',
    noScans: 'No service has been evaluated yet.',
    service: 'Service',
    evaluated: 'Evaluated until',
    rejected: 'Refused input',
    rejectedNote: (since) => (
      <>Counted from {since}, when the program last started.</>
    ),
    noRejected: 'No input was refused.',
    anonymous: 'Not known',
    reason: 'Reason',
    amount: 'Count',
    rejections: {
      unauthorized: 'Invalid or revoked key',
      rate_limited: 'More than ten events a second',
      invalid_event: 'The event does not match the contract',
      invalid_json: 'The text cannot be read',
      too_large: 'Larger than allowed',
      out_of_scope: 'Outside the scope of the source',
      too_many_services: 'More than 200 services in one hour',
      time_range: 'Not from the last thirty minutes',
      not_minute_start: 'The sample does not start on a full minute',
      inconsistent_counts: 'The counts do not add up',
      slot_conflict: 'This minute was reported before',
      id_conflict: 'The same ID with other content',
      unavailable: 'The database did not answer',
    },
    notifications: 'Notifications',
    on: 'On',
    off: 'Off',
    waiting: 'Waiting',
    oldest: 'Oldest waiting',
    failed: 'Failed',
    incident: 'Incident',
    attempts: 'Attempts',
    lastError: 'Last error',
    deliveries: { queued: 'Will try again', failed: 'Failed' },
    deliveryErrors: {
      timeout: 'The receiver did not answer in time',
      unreachable: 'The receiver could not be reached',
      interrupted: 'Sending was interrupted',
    },
    model: 'Model',
    modelNote:
      'The model only suggests an order of checks. The report is complete without it.',
    modes: { off: 'Off', fake: 'Test mode, no network', claude: 'On' },
    noKey: 'Off, because its key is not set',
    today: 'Requests today',
    lastResult: 'Last result',
    accepted: 'Accepted',
  },
  error: {
    title: 'That did not work',
    other: 'Something went wrong. Try again.',
    toIncident: 'Back to the incident',
    toList: 'Back to the list',
    request: 'Request ID',
    messages: {
      forbidden: 'Your role does not allow this.',
      bad_csrf: 'This form is no longer valid. Open the page again and repeat.',
      not_found: 'Nothing was found at this address.',
      stale_version:
        'This incident changed after you opened the page, and your action was not saved. Look at the new version and decide again.',
      reason_required: 'Write a reason to close the incident.',
      invalid_verdict: 'Choose one of the three answers.',
      no_explanation: 'The model suggested nothing for this incident to judge.',
      invalid_text: 'The text contains a character that cannot be stored.',
      text_too_long: 'The text is longer than 500 characters.',
      invalid_query: 'The filter or the page address is not valid.',
      unavailable: 'The database does not answer. Try again in a moment.',
    },
  },
};
