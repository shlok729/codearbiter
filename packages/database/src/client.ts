import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from './generated/prisma/client.ts';

export interface DatabaseOptions {
  url: string;
  maxConnections?: number;
  connectTimeoutMs?: number;
}

export function createDatabase({ url, maxConnections = 10, connectTimeoutMs = 3000 }: DatabaseOptions) {
  return new PrismaClient({
    adapter: new PrismaPg({
      connectionString: url,
      max: maxConnections,
      connectionTimeoutMillis: connectTimeoutMs,
    }),
  });
}

export type Database = ReturnType<typeof createDatabase>;
