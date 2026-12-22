import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.js';

const TIMEOUT_MS = 2000;

export function createDatabase(url: string): PrismaClient {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      connectionTimeoutMillis: TIMEOUT_MS,
      // The driver adapter reads every timestamp as UTC, whatever the server says.
      options: '-c TimeZone=UTC',
      // The server gives up first, so the transaction can still be rolled back.
      statement_timeout: TIMEOUT_MS,
      query_timeout: TIMEOUT_MS + 500,
      // If the database froze instead, it drops the abandoned transaction itself.
      idle_in_transaction_session_timeout: TIMEOUT_MS,
    }),
  });
}
