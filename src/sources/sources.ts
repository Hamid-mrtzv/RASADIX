import { createHash, randomBytes } from 'node:crypto';
import { type Event, KINDS } from '../events/event.js';
import type { PrismaClient } from '../generated/prisma/client.js';

/** What a source may report. Stored as JSON in source.scopes. */
export interface Scope {
  env: string;
  services: string[];
  kinds: string[];
}

const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

// The token is 256 random bits, so a plain hash is enough: there is nothing to guess.
const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');

/** Returns the token. This is the only time it exists in readable form. */
export async function addSource(
  db: PrismaClient,
  id: string,
  { env, services, kinds }: Scope,
): Promise<string> {
  if (![id, env, ...services].every((name) => NAME.test(name))) {
    throw new Error('Names may use letters, digits, "_", "." and "-"');
  }
  if (!services.length || !kinds.length) {
    throw new Error('Give at least one service and one kind');
  }
  if (!kinds.every((kind) => KINDS.some((known) => known === kind))) {
    throw new Error(`Kinds are: ${KINDS.join(', ')}`);
  }
  if (await db.source.findUnique({ where: { id } })) {
    throw new Error(`Source ${id} already exists`);
  }
  const token = newToken();
  await db.source.create({
    data: { id, tokenHash: hash(token), scopes: { env, services, kinds } },
  });
  return token;
}

/** Replaces the token of an active source. The old one stops working at once. */
export async function rotateToken(
  db: PrismaClient,
  id: string,
): Promise<string> {
  const token = newToken();
  const { count } = await db.source.updateMany({
    where: { id, disabledAt: null },
    data: { tokenHash: hash(token) },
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

export async function findSource(db: PrismaClient, token: string) {
  const source = await db.source.findUnique({
    where: { tokenHash: hash(token) },
  });
  if (!source || source.disabledAt) return null;
  return { id: source.id, scope: source.scopes as unknown as Scope };
}

export const allows = (scope: Scope, event: Event) =>
  scope.env === event.env &&
  scope.services.includes(event.service) &&
  scope.kinds.includes(event.kind);
