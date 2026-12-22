import { argon2, randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { PrismaClient } from '../generated/prisma/client.js';
import { NAME } from '../sources/sources.js';

export const ROLES = ['viewer', 'operator'] as const;

const argon2id = (password: string, salt: Buffer) =>
  // The minimum OWASP recommends for Argon2id.
  promisify(argon2)('argon2id', {
    message: password,
    nonce: salt,
    memory: 19 * 1024,
    passes: 2,
    parallelism: 1,
    tagLength: 32,
  });

async function hash(password: string) {
  const salt = randomBytes(16);
  const key = await argon2id(password, salt);
  return `${salt.toString('base64url')}.${key.toString('base64url')}`;
}

// Checked for unknown names too, so the answer takes as long as for known ones.
const NOBODY = await hash(randomBytes(16).toString('hex'));

/** Generated, not chosen, so it cannot be guessed or reused elsewhere. */
const newPassword = () => randomBytes(18).toString('base64url');

/** Returns the password. This is the only time it exists in readable form. */
export async function addUser(
  db: PrismaClient,
  login: string,
  role: string,
): Promise<string> {
  // The audit trail uses "system" for changes nobody made by hand.
  if (!NAME.test(login) || login === 'system') {
    throw new Error('Names may use letters, digits, "_", "." and "-"');
  }
  if (!ROLES.some((known) => known === role)) {
    throw new Error(`Roles are: ${ROLES.join(', ')}`);
  }
  if (await db.user.findUnique({ where: { login } })) {
    throw new Error(`User ${login} already exists`);
  }
  const password = newPassword();
  await db.user.create({
    data: { login, role, passwordHash: await hash(password) },
  });
  return password;
}

/** Replaces the password of an active user and signs them out everywhere. */
export async function resetPassword(
  db: PrismaClient,
  login: string,
): Promise<string> {
  const password = newPassword();
  const passwordHash = await hash(password);
  await db.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { login, disabledAt: null },
      data: { passwordHash },
    });
    if (count === 0) throw new Error(`No active user is called ${login}`);
    await tx.session.deleteMany({ where: { user: { login } } });
  });
  return password;
}

export async function disableUser(db: PrismaClient, login: string) {
  const { count } = await db.user.updateMany({
    where: { login },
    data: { disabledAt: new Date() },
  });
  if (count === 0) throw new Error(`No user is called ${login}`);
}

export async function checkPassword(
  db: PrismaClient,
  login: string,
  password: string,
) {
  const user = NAME.test(login)
    ? await db.user.findUnique({ where: { login } })
    : null;
  const [salt = '', key = ''] = (user?.passwordHash ?? NOBODY).split('.');
  const actual = await argon2id(password, Buffer.from(salt, 'base64url'));
  const correct = timingSafeEqual(actual, Buffer.from(key, 'base64url'));
  return correct && user && !user.disabledAt ? user : null;
}
