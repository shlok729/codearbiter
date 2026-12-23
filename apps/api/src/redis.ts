import { Redis } from 'ioredis';
import type { Logger } from 'pino';

/**
 * Redis holds rate-limit counters, hints and heartbeats. Commands fail at once while it is
 * down, instead of queueing, so no request waits for it.
 */
export function createRedis(url: string, logger: Logger): Redis {
  const redis = new Redis(url, {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 1000,
    commandTimeout: 500,
    retryStrategy: () => 1000,
  });
  let reported = false;
  redis.on('error', (error: Error) => {
    // Once per outage, not on every reconnect attempt.
    if (!reported) logger.warn({ reason: error.name }, 'Redis is unavailable');
    reported = true;
  });
  redis.on('ready', () => {
    if (reported) logger.info('Redis is available again');
    reported = false;
  });
  return redis;
}
