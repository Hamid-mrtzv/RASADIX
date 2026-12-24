import { type Event, KINDS } from '../events/event.js';
import type { PrismaClient } from '../generated/prisma/client.js';
import { hashToken, newToken } from '../tokens.js';

/** What a source may report. Stored as JSON in source.scopes. */
export interface Scope {
  env: string;
  /** Names, or only '*' for every service of the environment. */
  services: string[];
  kinds: string[];
}

/** What a source of every service may send. These hold no traffic and no deploys. */
export const DISCOVERED = [
  ...['state', 'exit', 'disk', 'route'],
  ...['storage', 'backup', 'log', 'db'],
];
/** What a collector in Kubernetes files the domains of nobody under. */
export const CLUSTER = 'cluster';
/** How many services one such source may report within an hour. */
export const MAX_SERVICES = 200;

/** A source that should report every minute is silent after this long. */
export const STALE_AFTER = 3 * 60_000;

export const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** Returns the token. This is the only time it exists in readable form. */
export async function addSource(
  db: PrismaClient,
  id: string,
  { env, services, kinds }: Scope,
): Promise<string> {
  const everything = services.length === 1 && services[0] === '*';
  if (
    ![id, env, ...(everything ? [] : services)].every((name) => NAME.test(name))
  ) {
    throw new Error('Names may use letters, digits, "_", "." and "-"');
  }
  if (!services.length || !kinds.length) {
    throw new Error('Give at least one service and one kind');
  }
  if (!kinds.every((kind) => KINDS.some((known) => known === kind))) {
    throw new Error(`Kinds are: ${KINDS.join(', ')}`);
  }
  if (everything && !kinds.every((kind) => DISCOVERED.includes(kind))) {
    throw new Error(
      `A source of every service may only send: ${DISCOVERED.join(', ')}`,
    );
  }
  if (await db.source.findUnique({ where: { id } })) {
    throw new Error(`Source ${id} already exists`);
  }
  if (everything) await unwatched(db, id, env);
  const token = newToken();
  await db.source.create({
    data: { id, tokenHash: hashToken(token), scopes: { env, services, kinds } },
  });
  return token;
}

/**
 * Two servers may both have a service called "web". Only the environment tells them
 * apart, so each collector needs one of its own.
 */
async function unwatched(db: PrismaClient, id: string, env: string) {
  const other = await neighbour(db, id, env);
  if (other) {
    throw new Error(
      `${other.id} already watches ${env}. Give this server another MONITORED_ENV, or disable ${other.id}`,
    );
  }
}

/** Another active collector of the same environment. Older versions allowed one. */
export async function neighbour(db: PrismaClient, id: string, env: string) {
  const known = await collectors(db, new Date());
  return known.find((it) => it.env === env && it.id !== id);
}

/** Replaces the token of an active source. The old one stops working at once. */
export async function rotateToken(
  db: PrismaClient,
  id: string,
): Promise<string> {
  const token = newToken();
  const { count } = await db.source.updateMany({
    where: { id, disabledAt: null },
    data: { tokenHash: hashToken(token) },
  });
  if (count === 0) throw new Error(`No active source is called ${id}`);
  return token;
}

export async function disableSource(db: PrismaClient, id: string) {
  const { count } = await db.source.updateMany({
    where: { id },
    data: { disabledAt: new Date() },
  });
  if (count === 0) throw new Error(`No source is called ${id}`);
}

/**
 * Gives a collector its token without a person: keeps one that works, and makes
 * a new one otherwise. A source someone disabled stays disabled. A collector that
 * cannot send every kind has to say so, or it looks stale for the ones it never sends.
 */
export async function enroll(
  db: PrismaClient,
  id: string,
  env: string,
  token: string,
  kinds = DISCOVERED,
): Promise<string> {
  const scope = { env, services: ['*'], kinds };
  const source = await db.source.findUnique({ where: { id } });
  if (!source) return addSource(db, id, scope);
  if (source.disabledAt) throw new Error(`Source ${id} is disabled`);
  const known = source.scopes as unknown as Scope;
  if (!discovers(known)) {
    throw new Error(`Source ${id} already exists and names its services`);
  }
  // An older version may have enrolled it with other kinds.
  const same = String(known.kinds.toSorted()) === String(kinds.toSorted());
  if (known.env !== env || !same) {
    if (!kinds.every((kind) => DISCOVERED.includes(kind))) {
      throw new Error(`Kinds are: ${DISCOVERED.join(', ')}`);
    }
    if (!NAME.test(env)) throw new Error('The environment is not a valid name');
    if (known.env !== env) await unwatched(db, id, env);
    await db.source.update({ where: { id }, data: { scopes: { ...scope } } });
  }
  return source.tokenHash === hashToken(token) ? token : rotateToken(db, id);
}

export async function findSource(db: PrismaClient, token: string) {
  const source = await db.source.findUnique({
    where: { tokenHash: hashToken(token) },
  });
  if (!source || source.disabledAt) return null;
  return { id: source.id, scope: source.scopes as unknown as Scope };
}

/** Whether the source discovers services instead of naming them. */
export const discovers = ({ services }: Pick<Scope, 'services'>) =>
  services.includes('*');

const covers = (scope: Pick<Scope, 'services'>, service: string) =>
  discovers(scope) || scope.services.includes(service);

export const allows = (scope: Scope, event: Event) =>
  scope.env === event.env &&
  covers(scope, event.service) &&
  scope.kinds.includes(event.kind);

/**
 * The kinds a source should be sending. A collector may count the connections of a
 * database, but most never do, so their absence says nothing about it.
 */
export const expected = ({ services = [], kinds = [] }: Partial<Scope>) =>
  discovers({ services }) ? kinds.filter((kind) => kind !== 'db') : kinds;

/** The active sources that discover services, and whether they still report. */
export async function collectors(db: PrismaClient, now: Date) {
  const rows = await db.source.findMany({
    where: { disabledAt: null },
    orderBy: { id: 'asc' },
  });
  return rows.flatMap(({ id, scopes, lastSeenAt }) => {
    const { env = '', services = [] } = scopes as unknown as Partial<Scope>;
    if (!discovers({ services })) return [];
    const silent =
      !lastSeenAt || now.getTime() - lastSeenAt.getTime() >= STALE_AFTER;
    return { id, env, lastSeenAt, silent };
  });
}

/** The sources registered for one service, disabled ones included. */
export async function sourcesOf(
  db: PrismaClient,
  { env, service }: { env: string; service: string },
) {
  const rows = await db.source.findMany({ orderBy: { id: 'asc' } });
  return rows.flatMap(({ id, scopes, disabledAt }) => {
    const scope = scopes as unknown as Partial<Scope>;
    return scope.env === env &&
      covers({ services: scope.services ?? [] }, service)
      ? [{ id, kinds: expected(scope), disabled: disabledAt !== null }]
      : [];
  });
}
