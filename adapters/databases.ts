import { Socket } from 'node:net';
import { Client } from 'pg';
import type { Event } from '../src/events/event.js';
import { NAME } from '../src/sources/sources.js';

type Usage = Extract<Event, { kind: 'db' }>['data'];
interface Database {
  /** The service its samples belong to. */
  service: string;
  url: string;
}

const TIMEOUT = 5000;
/** PostgreSQL gives the same code to its own limit and to those of a role or a database. */
const FULL = '53300';
const NARROW = ['InitializeSessionUserId', 'CheckMyDatabase'];

/**
 * An ordinary role sees every connection, but not what kind it is. Then the helpers of a
 * parallel query count too. What PostgreSQL runs for itself has no user or no database.
 */
const USAGE = `
  SELECT current_setting('is_superuser') = 'on' AS superuser,
    current_setting('max_connections')::int
      - current_setting('superuser_reserved_connections')::int
      - coalesce(current_setting('reserved_connections', true), '0')::int AS capacity,
    (SELECT count(*)::int FROM pg_stat_activity
      WHERE usesysid IS NOT NULL AND datid IS NOT NULL AND pid <> pg_backend_pid()
        AND coalesce(backend_type, 'client backend') = 'client backend') AS used`;

/** Asks each database for its connections, over a new connection every time. */
export class Databases {
  constructor(
    private readonly databases: Database[],
    /** The last known capacity of each. A full database cannot be asked. */
    private readonly capacities: Record<string, number>,
  ) {}

  /** The errors hold no address, because the password is in it. */
  async read(service: string): Promise<Usage> {
    const database = this.databases.find((it) => it.service === service);
    if (!database) throw new Error('is not in DATABASES');
    const socket = new Socket();
    const client = new Client({
      stream: () => socket,
      connectionString: database.url,
      application_name: 'rasadix-check',
      connectionTimeoutMillis: TIMEOUT,
      statement_timeout: TIMEOUT,
      query_timeout: TIMEOUT,
      options: '-c default_transaction_read_only=on',
    });
    // Without a listener, a connection that breaks later would end the process.
    client.on('error', () => {});
    try {
      await client.connect();
      const { rows } = await client.query(USAGE);
      const [{ superuser, capacity, used }] = rows;
      if (superuser) throw new Unusable('the role is a superuser');
      this.capacities[service] = capacity;
      // Others may have been refused. PostgreSQL counts that nowhere.
      return { used, capacity, rejected: null };
    } catch (error) {
      if (error instanceof Unusable) throw error;
      const { code, routine } = Object(error);
      if (code !== FULL) throw new Unusable(String(code ?? 'no answer'));
      if (NARROW.includes(routine)) {
        throw new Unusable('the role or the database has a limit of its own');
      }
      const capacity = this.capacities[service];
      if (!capacity) throw new Unusable('is full, and its size is not known');
      return { used: capacity, capacity, rejected: 1 };
    } finally {
      // A server that froze never closes its side.
      const timer = setTimeout(() => socket.destroy(), TIMEOUT);
      await client.end().catch(() => {});
      clearTimeout(timer);
    }
  }
}

class Unusable extends Error {}

const decodes = (text: string) => {
  try {
    return decodeURIComponent(text) !== null;
  } catch {
    return false;
  }
};

/** "orders-db=postgresql://watch:password@host:5432/orders", with spaces between them. */
export function parseDatabases(text: string): Database[] {
  const databases = text
    .split(/\s+/)
    .filter(Boolean)
    .map((entry) => {
      const cut = entry.indexOf('=');
      const service = entry.slice(0, cut);
      const url = entry.slice(cut + 1);
      const parsed = URL.parse(url);
      if (
        !NAME.test(service) ||
        !/^postgres(ql)?:$/.test(parsed?.protocol ?? '') ||
        !parsed?.hostname ||
        !decodes(parsed.username + parsed.password + parsed.pathname)
      ) {
        throw new Error(
          'DATABASES must look like orders-db=postgresql://user:password@host:5432/name',
        );
      }
      return { service, url };
    });
  if (new Set(databases.map((it) => it.service)).size < databases.length) {
    throw new Error('DATABASES names a service twice');
  }
  return databases;
}
