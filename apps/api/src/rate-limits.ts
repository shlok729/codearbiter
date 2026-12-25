import type { Redis } from 'ioredis';
import { RateLimiterMemory, RateLimiterRedis, RateLimiterRes } from 'rate-limiter-flexible';
import type { Config } from './config.ts';
import { AppError } from './errors.ts';
import type { Metrics } from './metrics.ts';

export type LimitName = 'authIp' | 'authAccount' | 'submissions';

export type RateLimits = (name: LimitName, key: string) => Promise<void>;

const WINDOW_SECONDS = 60;

export function createRateLimits(
  config: Config,
  redis: Redis | null,
  { rateLimited }: Pick<Metrics, 'rateLimited'>,
): RateLimits {
  const limiter = (name: LimitName, points: number) => {
    // Used without Redis. Stricter, because each API process counts on its own.
    const local = new RateLimiterMemory({
      keyPrefix: `codearbiter:${name}`,
      points: Math.ceil(points / 2),
      duration: WINDOW_SECONDS,
    });
    if (!redis) return local;
    return new RateLimiterRedis({
      storeClient: redis,
      keyPrefix: `codearbiter:${name}`,
      points,
      duration: WINDOW_SECONDS,
      rejectIfRedisNotReady: true,
      insuranceLimiter: local,
    });
  };
  const limiters = {
    authIp: limiter('authIp', config.RATE_LIMIT_AUTH_IP_PER_MINUTE),
    authAccount: limiter('authAccount', config.RATE_LIMIT_AUTH_ACCOUNT_PER_MINUTE),
    submissions: limiter('submissions', config.RATE_LIMIT_SUBMISSIONS_PER_MINUTE),
  };

  return async (name, key) => {
    try {
      await limiters[name].consume(key);
    } catch (rejection) {
      if (!(rejection instanceof RateLimiterRes)) throw rejection;
      rateLimited.inc({ limit: name });
      throw new AppError('RATE_LIMITED', 'Too many requests', {
        retryAfterSeconds: Math.max(1, Math.ceil(rejection.msBeforeNext / 1000)),
      });
    }
  };
}
