import { createHash } from 'node:crypto';
import { Ajv2020 } from 'ajv/dist/2020.js';
import schema from '../../contracts/event.schema.json' with { type: 'json' };

export const KINDS = [
  'proxy',
  'db',
  'exit',
  'disk',
  'deploy',
  'state',
  'route',
] as const;
export type Kind = (typeof KINDS)[number];

type Data = {
  proxy: {
    total: number;
    errors: number;
    upstream5xx: number;
    gatewayNoOrigin: number;
  };
  db: { used: number; capacity: number; rejected: number };
  exit: {
    workload: string;
    exitCode: number;
    planned: boolean | null;
    /** Killed because the container ran out of memory. Absent when not known. */
    oom?: boolean;
  };
  disk: { mount: string; freePct: number };
  deploy: { release: string; status: 'success' | 'failed' };
  /** One whole service, however many instances it has. */
  state: {
    /** How many should run. Null when nobody can tell. */
    desired: number | null;
    running: number;
    ready: number;
    reason:
      | 'none'
      | 'crash_loop'
      /** The image does not arrive on the node. */
      | 'image_pull'
      /** The platform cannot start it as it is set up. */
      | 'config'
      /** No node takes it. */
      | 'unschedulable'
      | 'unhealthy'
      | 'unknown';
    app: 'postgres' | 'mysql' | 'redis' | 'mongodb' | 'proxy' | 'other';
    /** Where to find it in Kubernetes: "shop/deployment/web". */
    object?: string;
  };
  /** One request to one domain, filed under the service behind it. */
  route: {
    route: string;
    tls: boolean;
    /** Null when there was no answer. Then `failure` says why, or `unknown`. */
    status: number | null;
    failure:
      | 'none'
      | 'dns'
      | 'refused'
      | 'closed'
      | 'timeout'
      | 'tls'
      | 'unknown';
    /** Whether the address the proxy forwards to accepts connections. */
    backend: 'open' | 'refused' | 'timeout' | 'no_address' | 'unknown';
    port: number | null;
  };
};

/** The shape contracts/event.schema.json accepts. */
export type Event = {
  [K in Kind]: {
    v: 1;
    id: string;
    kind: K;
    service: string;
    env: string;
    at: string;
    data: Data[K];
  };
}[Kind];

const MINUTE = 60_000;

// The schema's pattern checks the shape; this rejects dates such as 30 February.
const isRealTime = (text: string) => {
  const time = new Date(text);
  return (
    !Number.isNaN(time.getTime()) &&
    time.toISOString() === text.replace('Z', '.000Z')
  );
};

const ajv = new Ajv2020({ formats: { 'date-time': isRealTime } });
export const isEvent = ajv.compile<Event>(schema);

/** Rules the schema cannot express. Returns a short code, or null when valid. */
export function checkMeaning(event: Event, now: Date): string | null {
  const at = Date.parse(event.at);
  if (at > now.getTime() + 2 * MINUTE || at < now.getTime() - 30 * MINUTE) {
    return 'time_range';
  }
  if (isSample(event) && at % MINUTE !== 0) {
    return 'not_minute_start';
  }
  if (event.kind === 'proxy') {
    const { total, errors, upstream5xx, gatewayNoOrigin } = event.data;
    if (errors > total || upstream5xx + gatewayNoOrigin > errors) {
      return 'inconsistent_counts';
    }
  }
  if (event.kind === 'state' && event.data.ready > event.data.running) {
    return 'inconsistent_counts';
  }
  if (event.kind === 'route') {
    const { status, failure } = event.data;
    if ((status === null) !== (failure !== 'none'))
      return 'inconsistent_counts';
  }
  return null;
}

/** One sample per minute may exist per slot, whoever sends it. */
export function slotKey(event: Event): string | null {
  if (!isSample(event)) return null;
  const part =
    event.kind === 'disk'
      ? event.data.mount
      : event.kind === 'route'
        ? event.data.route
        : '';
  // Names cannot contain "/", so the parts never run together.
  return [event.env, event.service, event.kind, part, event.at].join('/');
}

/** Equal for equal content, whatever the key order was. */
export function digest(event: Event): string {
  const { service, env, kind, at } = event;
  const data = Object.entries(event.data).sort(([a], [b]) => (a < b ? -1 : 1));
  return createHash('sha256')
    .update(JSON.stringify([env, service, kind, at, data]))
    .digest('hex');
}

const isSample = (event: Event) =>
  event.kind !== 'exit' && event.kind !== 'deploy';
