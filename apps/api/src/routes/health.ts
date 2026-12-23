import { z } from 'zod';
import type { Services } from '../dependencies.ts';
import { send, type Route } from '../http.ts';

const Health = z.strictObject({ status: z.literal('ok') });

const Readiness = z.strictObject({
  status: z.enum(['ok', 'degraded', 'unavailable']),
  postgres: z.enum(['up', 'down']),
  redis: z.enum(['up', 'down', 'not_configured']),
});

async function answers(check: Promise<unknown>, timeoutMs: number): Promise<boolean> {
  const failed = Symbol('failed');
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise((resolve) => (timer = setTimeout(resolve, timeoutMs, failed)));
  const result = await Promise.race([check.catch(() => failed), timeout]);
  clearTimeout(timer);
  return result !== failed;
}

/** Outside /api/v1, and not exposed by the public proxy. */
export function healthRoutes({ db, redis }: Services): Route[] {
  return [
    {
      method: 'get',
      path: '/healthz',
      access: 'public',
      handle: (_req, res) => {
        send(res, 200, Health, { status: 'ok' });
        return Promise.resolve();
      },
    },
    {
      method: 'get',
      path: '/readyz',
      access: 'public',
      handle: async (_req, res) => {
        const [postgres, redisUp] = await Promise.all([
          answers(db.$queryRaw`SELECT 1`, 2000),
          redis ? answers(redis.ping(), 1000) : Promise.resolve(false),
        ]);
        // Submissions need only PostgreSQL, so losing Redis does not unready us.
        send(res, postgres ? 200 : 503, Readiness, {
          status: !postgres ? 'unavailable' : redisUp ? 'ok' : 'degraded',
          postgres: postgres ? 'up' : 'down',
          redis: !redis ? 'not_configured' : redisUp ? 'up' : 'down',
        });
      },
    },
  ];
}
