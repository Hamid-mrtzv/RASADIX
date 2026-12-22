import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
} from '@nestjs/common';
import { RequestError, stored } from '../errors.js';
import type { Viewer } from './layout.js';
import { Sessions } from './sessions.js';

const COOKIE = '__Host-rasadix';

export interface WebRequest {
  method: string;
  headers: { cookie?: string; accept?: string };
  body?: unknown;
  viewer?: Viewer;
}

/** One text field of a form or JSON body. Anything else counts as empty. */
export function field(body: unknown, name: string): string {
  const value = Object(body)[name];
  return typeof value === 'string' ? value : '';
}

export function readToken({ headers }: WebRequest): string | undefined {
  const parts = headers.cookie?.split(/; */) ?? [];
  const found = parts.find((part) => part.startsWith(`${COOKIE}=`));
  return found?.slice(COOKIE.length + 1) || undefined;
}

// Browsers keep a __Host- cookie only when it is Secure, for this host and path /.
export const sessionCookie = (token: string) =>
  `${COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax`;

/** Follows from the cookie, which other sites can send but not read. */
export const csrfFor = (token: string) =>
  createHmac('sha256', token).update('csrf').digest('base64url');

export function checkCsrf(token: string | undefined, body: unknown) {
  const expected = Buffer.from(csrfFor(token ?? ''));
  const actual = Buffer.from(field(body, 'csrf'));
  if (
    !token ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  ) {
    throw new RequestError(403, 'bad_csrf');
  }
}

/** Reading needs a session. Everything else also needs an operator and a form token. */
export class AccessGuard implements CanActivate {
  constructor(@Inject(Sessions) private readonly sessions: Sessions) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<WebRequest>();
    const token = readToken(request);
    const user = token && (await stored(this.sessions.find(token)));
    if (!user) throw new RequestError(401, 'unauthorized');
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      if (user.role !== 'operator') throw new RequestError(403, 'forbidden');
      checkCsrf(token, request.body);
    }
    request.viewer = { user, csrf: csrfFor(token) };
    return true;
  }
}
