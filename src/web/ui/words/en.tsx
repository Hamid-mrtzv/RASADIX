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
    problem: 'Problem',
    last: 'Last evidence',
    staleSource: 'Stale source',
    corrected: 'Corrected',
    noMatch: (all) => <>No incident matches this filter. {all('Show all')}</>,
    none: (sources) => (
      <>
        No incidents are on record. That does not mean all is healthy; also
        check the {sources('sources')}.
      </>
    ),
    older: 'Older',
  },
  incident: {
    title: (service) => `Incident: ${service}`,
    opened: 'Opened',
    lastRelease: 'Last release',
    lastSample: 'Last sample',
    closedAt: 'Closed',
    closeReason: 'Reason for closing',
    suggestsClosing:
      'Not seen in the last three windows. If it is solved, close the incident.',
    seen: 'What was seen',
    corrected:
      'Late data corrected the findings of this incident, and none of them holds any more.',
    windows: (windows, last) => (
      <>
        {`Seen ${many(windows, 'time')}, last `}
        {last}
      </>
    ),
    value: 'Value',
    observed: 'Observed',
    limit: 'Threshold',
    next: 'Next step',
    commands: 'Commands',
    commandsNote:
      'They only read. RASADIX does not run them; run them on the server yourself. If your container has another name, use that one.',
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
    history: 'History',
    historyCut: (amount) => `Only the last ${count(amount)} are shown.`,
    superseded: (amount) =>
      `${many(amount, 'earlier result')} set aside after late data`,
  },
  trends: {
    gap: 'Gap: nothing was measured.',
    kinds: {
      db: 'Connections in use',
      disk: 'Free disk space',
      proxy: 'Requests that failed',
    },
    needsScript: 'The chart needs JavaScript.',
    days: 'Incidents on record, by day',
    opened: 'Opened',
  },
  changes: {
    title: 'What changed?',
    note: 'Closeness in time does not make any of these the cause. ',
    cut: (amount) => `Only the first ${count(amount)} are shown. `,
    nothingKnown:
      'The version and replica count of this service are not known for this period. Samples are kept for a few days only.',
    nothing: (from) => <>Nothing found since {from}. </>,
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
    note: 'Only a code and a count leave the server, not the text of the log. They do not prove a cause.',
    line: (label, amount) => `${label}: ${many(amount, 'time')}`,
    span: (from, to) => (
      <>
        {from} to {to}
      </>
    ),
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
        Only the order comes from model {model}, not the findings or the
        numbers.
      </>
    ),
    none: (reason) => `The model suggested no order: ${reason}.`,
    waiting: 'The model has not suggested an order yet.',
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
    free: 'free',
    filling: (at) => <>At this rate, full around {at}</>,
    far: 'At this rate, not full within thirty days',
    full: 'It is full',
    steady: 'Not filling up',
    noEstimate: {
      old: 'Time to full not known; no recent sample has arrived',
      short: 'Time to full not known; less than six hours of unbroken data',
      unstable: 'Time to full not known; no steady trend',
    },
    storage: 'Docker usage',
    parts: {
      images: 'All images',
      containers: 'Writable container layers',
      volumes: 'Volumes',
      buildCache: 'Build cache',
    },
    note: 'Container logs are in none of these.',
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
          Collector {collector} has been silent since {since}; the state of its
          services is not known.
        </>
      ) : (
        <>
          Collector {collector} has not sent anything yet; the state of its
          services is not known.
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
    unwatched: 'Whether these run is not reported:',
    disk: 'Disk',
    noDisk: 'Not known: no disk data arrived in the last twelve hours.',
    backup: 'Backups',
    noBackup: 'Not known: no backup has reported.',
    backupStates: {
      succeeded: 'Succeeded',
      failed: 'Last run failed',
      late: 'Overdue',
    },
    lastSuccess: (at) => <>Last success {at}</>,
    noSuccess: 'No success reported',
    due: (at) => <>next due {at}</>,
    databases: 'Database connections',
    used: 'in use',
    connections: (of) => `${of} connections`,
    refused: (amount) => `Refused: ${amount ?? 'not known'}`,
    certificates: 'Domain certificates',
    until: (at) => <>Until {at}</>,
    checked: 'What is checked?',
    rules: [
      [
        'Healthy',
        ': in the last three full minutes all needed replicas ran, no health check failed and every known domain answered.',
      ],
      [
        'Broken',
        ': one of the rules has strong evidence. Certificate and backup warnings do not make a service broken.',
      ],
      ['Off on purpose', ': somebody stopped it, or its work is done.'],
      [
        'Domains',
        ': the first page is requested every minute from this server. A domain the collector does not know is not checked. Neither is the content, nor a 404 or 500 from the program itself.',
      ],
      [
        'Certificates',
        ': a warning comes fourteen days before expiry, later for short-lived ones.',
      ],
      [
        'Backups',
        ': known only after the first report. Whether the file is intact is not checked.',
      ],
      [
        'Databases',
        ': PostgreSQL does not say how many connections it refused; only a refusal of the collector itself is counted.',
      ],
    ],
  },
  sources: {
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
    services: 'Services',
    discovers: 'All, found automatically',
    kinds: 'Data',
    missing: (kind) => `Missing: ${kind}`,
    silences: 'Silent collectors',
    silent: (from, to) => (
      <>
        {from} to {to}
      </>
    ),
    stillSilent: (from) => <>Silent since {from}</>,
    scans: 'Last evaluation',
    noScans: 'No service has been evaluated yet.',
    service: 'Service',
    evaluated: 'Evaluated until',
    rejected: 'Refused input',
    rejectedNote: (since) => <>Counted since {since}</>,
    noRejected: (since) => <>No input was refused since {since}.</>,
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
    modes: {
      off: 'Off',
      fake: 'Test mode, no network',
      claude: 'On',
      ollama: 'On (local)',
    },
    noKey: 'Off, because its key is not set',
    noOllamaUrl: 'Off, because its address is not set',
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
