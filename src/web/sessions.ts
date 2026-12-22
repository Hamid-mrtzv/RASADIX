import type { PrismaClient } from '../generated/prisma/client.js';
import { hashToken, newToken } from '../tokens.js';
import { checkPassword } from './users.js';

const LIFETIME_MS = 12 * 60 * 60_000;

export interface User {
  login: string;
  role: string;
}

export class Sessions {
  constructor(
    private readonly db: PrismaClient,
    private readonly clock: () => Date,
  ) {}

  /** Replaces `current`. Returns null for a wrong name or password. */
  async open(
    login: string,
    password: string,
    current: string,
  ): Promise<string | null> {
    const user = await checkPassword(this.db, login, password);
    if (!user) return null;
    await this.close(current);
    const now = this.clock();
    await this.db.session.deleteMany({ where: { expiresAt: { lte: now } } });
    const token = newToken();
    await this.db.session.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(now.getTime() + LIFETIME_MS),
      },
    });
    return token;
  }

  /** Reads the user every time, so disabling one works at once. */
  async find(token: string): Promise<User | null> {
    const session = await this.db.session.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { user: true },
    });
    if (!session || session.expiresAt <= this.clock()) return null;
    const { login, role, disabledAt } = session.user;
    return disabledAt ? null : { login, role };
  }

  async close(token: string) {
    await this.db.session.deleteMany({
      where: { tokenHash: hashToken(token) },
    });
  }
}
