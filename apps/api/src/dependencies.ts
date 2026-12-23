import type { Database } from '@codearbiter/database';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import type { Config } from './config.ts';
import type { RateLimits } from './rate-limits.ts';

export interface Dependencies {
  config: Config;
  db: Database;
  /** Null when no Redis is configured. */
  redis: Redis | null;
  logger: Logger;
}

export interface Services extends Dependencies {
  limit: RateLimits;
}
