import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  migrate,
  PG_READY,
  startContainer,
  startRedis,
  waitUntilReady,
  type TestRedis,
} from '@codearbiter/database/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  PASSWORD,
  publishProblem,
  signUp,
  startApi,
  submit,
  type Api,
} from '../support/api.ts';

const docker = (...args: string[]) => execFileSync('docker', args, { stdio: 'pipe' });

async function until(check: () => Promise<boolean>) {
  const deadline = Date.now() + 20_000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('condition not reached');
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

let redis: TestRedis;
let redisUrl: string;

beforeAll(async () => {
  redis = await startRedis();
  redisUrl = redis.url;
});
afterAll(() => redis.stop());

const readiness = async (api: Api) => {
  const reply = await api.client().get('/readyz');
  return { code: reply.status, ...reply.body };
};
const HEALTHY = { code: 200, status: 'ok', postgres: 'up', redis: 'up' };
const DEGRADED = { code: 200, status: 'degraded', postgres: 'up', redis: 'down' };

describe('rate limits', () => {
  it('limit logins by account and address, and submissions by user', async () => {
    const api = await startApi({
      REDIS_URL: redisUrl,
      RATE_LIMIT_AUTH_ACCOUNT_PER_MINUTE: '3',
      RATE_LIMIT_AUTH_IP_PER_MINUTE: '12',
      RATE_LIMIT_SUBMISSIONS_PER_MINUTE: '2',
    });
    await until(async () => (await readiness(api)).status === 'ok');
    const login = (email: string) =>
      api.client().post('/api/v1/auth/login', { body: { email, password: PASSWORD } });

    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await login('a@example.test')).status);
    expect(statuses).toEqual([401, 401, 401, 429]);
    const limited = await login('a@example.test');
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // Another account from the same address has its own budget.
    expect((await login('b@example.test')).status).toBe(401);
    // Until the address runs out.
    const rest = [];
    for (let i = 0; i < 10; i++) rest.push((await login(`c${i}@example.test`)).status);
    expect(rest.at(-1)).toBe(429);
    expect(await api.redis?.keys('codearbiter:*')).toContain('codearbiter:authIp:127.0.0.1');
    await api.redis?.flushall();

    const admin = await signUp(api, 'ADMIN');
    const problem = await publishProblem(admin);
    const [first, second] = [await signUp(api), await signUp(api)];
    const burst = [];
    for (let i = 0; i < 3; i++) burst.push((await submit(first, problem.id)).status);
    expect(burst).toEqual([202, 202, 429]);
    expect((await submit(second, problem.id)).status).toBe(202);
    await api.redis?.flushall();
    await api.close();
  });
});

describe('readiness without Redis', () => {
  it('is degraded, not unready, when none is configured', async () => {
    const api = await startApi();
    expect(await readiness(api)).toEqual({
      code: 200,
      status: 'degraded',
      postgres: 'up',
      redis: 'not_configured',
    });
    await api.close();
  });

  it('stays ready and accepts submissions while Redis is stopped or frozen', async () => {
    const api = await startApi({
      REDIS_URL: redisUrl,
      RATE_LIMIT_SUBMISSIONS_PER_MINUTE: '4',
    });
    await until(async () => (await readiness(api)).status === 'ok');
    expect(await readiness(api)).toEqual(HEALTHY);
    const admin = await signUp(api, 'ADMIN');
    const problem = await publishProblem(admin);

    for (const [down, up] of [
      ['stop', 'start'],
      ['pause', 'unpause'],
    ] as const) {
      const user = await signUp(api);
      docker(down, redis.id);
      try {
        expect(await readiness(api)).toEqual(DEGRADED);
        const started = Date.now();
        const replies = [];
        for (let i = 0; i < 3; i++) replies.push((await submit(user, problem.id)).status);
        // The fallback allows half as many, counted in this process.
        expect(replies).toEqual([202, 202, 429]);
        expect(Date.now() - started).toBeLessThan(5000);
        expect(await api.db.outboxEvent.count({ where: { status: 'PENDING' } })).toBeGreaterThan(0);
      } finally {
        docker(up, redis.id);
      }
      await until(async () => (await readiness(api)).status === 'ok');
    }
    await api.close();
  });
});

describe('without PostgreSQL', () => {
  it('is unready and answers 503, then recovers', async () => {
    const secret = randomBytes(12).toString('hex');
    const postgres = await startContainer({
      image: 'postgres:18-alpine',
      containerPort: 5432,
      dockerArgs: [`--env=POSTGRES_PASSWORD=${secret}`],
      ready: PG_READY,
    });
    try {
      const url = `postgresql://postgres:${secret}@127.0.0.1:${postgres.port}/postgres`;
      migrate(url);
      const api = await startApi(
        { REDIS_URL: redisUrl, DB_STATEMENT_TIMEOUT_MS: '1000', DB_QUERY_TIMEOUT_MS: '1500' },
        url,
      );
      await until(async () => (await readiness(api)).status === 'ok');
      const user = await signUp(api);

      docker('stop', postgres.id);
      expect(await readiness(api)).toEqual({
        code: 503,
        status: 'unavailable',
        postgres: 'down',
        redis: 'up',
      });
      expect((await api.client().get('/healthz')).status).toBe(200);
      for (const reply of [
        await api.client().get('/api/v1/problems'),
        await user.get('/api/v1/auth/me'),
        await submit(user, randomUUID()),
      ]) {
        expect([reply.status, reply.body.error.code]).toEqual([503, 'SERVICE_UNAVAILABLE']);
        expect(reply.text).not.toContain('127.0.0.1');
      }

      docker('start', postgres.id);
      await waitUntilReady(postgres.id, PG_READY);
      await until(async () => (await readiness(api)).status === 'ok');
      expect((await user.get('/api/v1/auth/me')).status).toBe(200);

      // A server that accepts connections and then says nothing.
      docker('pause', postgres.id);
      const started = Date.now();
      const replies = await Promise.all([
        api.client().get('/api/v1/problems'),
        user.get('/api/v1/auth/me'),
        submit(user, randomUUID()),
      ]);
      const waitedMs = Date.now() - started;
      docker('unpause', postgres.id);
      for (const reply of replies) {
        expect([reply.status, reply.body.error.code]).toEqual([503, 'SERVICE_UNAVAILABLE']);
      }
      expect(waitedMs).toBeLessThan(6000);
      await until(async () => (await readiness(api)).status === 'ok');
      expect((await user.get('/api/v1/auth/me')).status).toBe(200);
      await api.close();
    } finally {
      await postgres.stop();
    }
  }, 90_000);
});
