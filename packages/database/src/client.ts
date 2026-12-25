import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export interface DatabaseOptions {
  url: string;
  maxConnections?: number;
  connectTimeoutMs?: number;
  /** Longest a statement may run. PostgreSQL enforces it. Off when unset. */
  statementTimeoutMs?: number;
  /**
   * Longest to wait for an answer, for a server that stopped responding and so
   * enforces nothing itself. Make it longer than `statementTimeoutMs`.
   */
  queryTimeoutMs?: number;
}

export function createDatabase(options: DatabaseOptions) {
  const { url, maxConnections = 10, connectTimeoutMs = 3000 } = options;
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      max: maxConnections,
      connectionTimeoutMillis: connectTimeoutMs,
      statement_timeout: options.statementTimeoutMs ?? false,
      query_timeout: options.queryTimeoutMs,
    }),
  });
}

export type Database = ReturnType<typeof createDatabase>;
