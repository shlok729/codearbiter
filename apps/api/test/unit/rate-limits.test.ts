import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';
import { createMetrics } from '../../src/metrics.ts';
import { createRateLimits } from '../../src/rate-limits.ts';

const config = loadConfig({
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
  APP_ORIGIN: 'http://localhost:3000',
  RATE_LIMIT_SUBMISSIONS_PER_MINUTE: '5',
});

describe('rate limits without Redis', () => {
  it('allow half as many, per key, and say when to retry', async () => {
    const limit = createRateLimits(config, null, createMetrics());
    for (let i = 0; i < 3; i++) await limit('submissions', 'a');
    await expect(limit('submissions', 'a')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      retryAfterSeconds: expect.any(Number) as number,
    });
    await limit('submissions', 'b');
  });
});
