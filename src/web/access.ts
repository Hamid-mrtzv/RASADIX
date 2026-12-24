import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
} from '@nestjs/common';
import { RequestError, stored } from '../errors.js';
import { LANGUAGES } from '../language.js';
import { Sessions, type User } from './sessions.js';
import type { Frame } from './ui/render.js';

const COOKIE = '__Host-rasadix';

export interface Viewer {
  user: User;
  csrf: string;
}

export interface WebRequest {
  method: string;
  originalUrl: string;
  headers: { cookie?: string; accept?: string };
  body?: unknown;
  viewer?: Viewer;
}

/** One text field of a form or JSON body. Anything else counts as empty. */
export function field(body: unknown, name: string): string {
  const value = Object(body)[name];
  return typeof value === 'string' ? value : '';
}

function readCookie({ headers }: WebRequest, name: string) {
  const parts = headers.cookie?.split(/; */) ?? [];
  const found = parts.find((part) => part.startsWith(`${name}=`));
  return found?.slice(name.length + 1) || undefined;
}

export const readToken = (request: WebRequest) => readCookie(request, COOKIE);

export const THEMES = ['light', 'dark'] as const;

/** A preference that is one of the known ones, or nothing. */
export const known = <T extends string>(values: readonly T[], value: unknown) =>
  values.find((it) => it === value);

/** A path of this application, whatever was asked for. */
export function ownPath(path: string) {
  const base = 'http://localhost';
  const url = URL.canParse(path, base) ? new URL(path, base) : null;
  if (url?.origin !== base) return '/';
  // Two slashes at the start would name another host.
  return url.pathname.replace(/^\/+/, '/') + url.search;
}

/** How a page looks for who asked for it. */
export const frameOf = (request: WebRequest): Frame => ({
  language: known(LANGUAGES, readCookie(request, 'lang')) ?? 'fa',
  theme: known(THEMES, readCookie(request, 'theme')) ?? null,
  // Only a page can be opened again.
  back: request.method === 'GET' ? ownPath(request.originalUrl) : '/',
  viewer: request.viewer,
});

/** Read by every page and by the script. It says nothing about the person. */
export const preferenceCookie = (name: string, value: string) =>
  `${name}=${value}; Path=/; Max-Age=31536000; SameSite=Lax`;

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
