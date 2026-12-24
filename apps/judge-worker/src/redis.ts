import { SUBMISSION_HINTS } from '@codearbiter/shared';
import { Redis, type RedisOptions } from 'ioredis';
import type { Logger } from './logger.ts';

type Limits = Pick<
  RedisOptions,
  'enableOfflineQueue' | 'maxRetriesPerRequest' | 'commandTimeout'
>;

function connect(url: string, logger: Logger, options: Limits): Redis {
  const redis = new Redis(url, {
    connectTimeout: 1000,
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
    ...options,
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

/** Commands fail at once while Redis is down, so the caller decides what to do. */
export const createRedis = (url: string, logger: Logger) =>
  connect(url, logger, { enableOfflineQueue: false, maxRetriesPerRequest: 1, commandTimeout: 2000 });

/** For a BullMQ worker, which waits through an outage and blocks on commands. */
export const createWorkerRedis = (url: string, logger: Logger) =>
  connect(url, logger, { maxRetriesPerRequest: null });

export type SendHint = (submissionId: string) => void;

/** Tells the API to look at a submission again. Losing a hint only costs time. */
export function hintSender(redis: Redis, logger: Logger): SendHint {
  return (submissionId) => {
    redis.publish(SUBMISSION_HINTS, JSON.stringify({ submissionId })).catch((error: unknown) => {
      logger.debug({ err: error, submissionId }, 'hint not sent');
    });
  };
}
