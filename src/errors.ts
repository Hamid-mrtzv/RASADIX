import { randomUUID } from 'node:crypto';
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import type { Rejections } from './events/rejections.js';
import { errorPage } from './web/error-page.js';

/** Browsers ask for a page. Everything else gets JSON. */
export const wantsPage = (request: {
  headers: { accept?: string | undefined };
}) => request.headers.accept?.includes('text/html') ?? false;

/** A refusal with a short, fixed code. Never put request content in the code. */
export class RequestError extends Error {
  /** The authenticated sender of a refused event. */
  source?: string;

  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

const CODES: Record<number, string> = {
  400: 'invalid_json',
  404: 'not_found',
  413: 'too_large',
};

/**
 * Answers every failure with a code and a request ID. Framework and parser
 * messages quote the request body, so they are neither sent nor logged.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('Request');

  constructor(private readonly rejections: Rejections) {}

  catch(error: unknown, host: ArgumentsHost) {
    const { status, code } = describe(error);
    const requestId = randomUUID();
    const line = `${status} ${code} request=${requestId}`;
    if (status < 500) this.logger.warn(line);
    else this.logger.error(`${line} cause=${causeOf(error)}`);

    const response = host.switchToHttp().getResponse();
    if (status === 429) response.setHeader('Retry-After', '1');
    const request = host.switchToHttp().getRequest();
    if (request.method === 'POST' && request.path === '/v1/events') {
      this.rejections.add(code, (error as RequestError)?.source);
    }
    if (!wantsPage(request)) {
      response.status(status).json({ error: code, requestId });
    } else if (status === 401) {
      response.redirect(303, '/login');
    } else {
      const page = errorPage(code, requestId, request.params?.id);
      response.status(status).type('html').send(page);
    }
  }
}

function describe(error: unknown): { status: number; code: string } {
  if (error instanceof RequestError) return error;
  const status =
    error instanceof HttpException
      ? error.getStatus()
      : Number((error as { status?: unknown })?.status);
  if (status >= 400 && status < 500) {
    return { status, code: CODES[status] ?? 'bad_request' };
  }
  return { status: 500, code: 'internal' };
}

// The class and code only: Prisma messages can include query arguments.
export function causeOf(error: unknown): string {
  const cause = (error as Error)?.cause ?? error;
  const { name, code } = Object(cause);
  return `${name ?? 'unknown'}${code ? `:${code}` : ''}`;
}

/** Turns a database failure into 503, so the caller knows to try again. */
export async function stored<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof RequestError) throw error;
    const unavailable = new RequestError(503, 'unavailable');
    unavailable.cause = error;
    throw unavailable;
  }
}
