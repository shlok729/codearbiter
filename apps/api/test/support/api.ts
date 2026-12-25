import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createDatabase, type Database } from '@codearbiter/database';
import { createTestDatabase } from '@codearbiter/database/testing';
import type { Redis } from 'ioredis';
import { Writable } from 'node:stream';
import { createApp } from '../../src/app.ts';
import { loadConfig } from '../../src/config.ts';
import { createLogger } from '../../src/logger.ts';
import { createMetrics, type Metrics } from '../../src/metrics.ts';
import { createRedis } from '../../src/redis.ts';
import { createSubmissionUpdates, type SubmissionUpdates } from '../../src/updates.ts';

export const ORIGIN = 'http://localhost:3000';
export const PASSWORD = 'correct horse battery';

export interface Reply {
  status: number;
  headers: Headers;
  text: string;
  // Tests read many shapes; the server validates them against the contracts.
  body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
}

export interface RequestOptions {
  body?: unknown;
  /** Sent exactly as given, for malformed requests. */
  rawBody?: string;
  headers?: Record<string, string>;
  /** Null sends no Origin header. */
  origin?: string | null;
}

/** A browser-like client that keeps the session cookie. */
export class Client {
  cookie: string | undefined;
  readonly base: string;

  constructor(base: string) {
    this.base = base;
  }

  async request(method: string, path: string, options: RequestOptions = {}): Promise<Reply> {
    const headers: Record<string, string> = { ...options.headers };
    const origin = options.origin === undefined ? ORIGIN : options.origin;
    if (origin !== null) headers['Origin'] = origin;
    if (this.cookie) headers['Cookie'] = this.cookie;
    const body =
      options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body));
    if (body !== undefined) headers['Content-Type'] ??= 'application/json';

    const response = await fetch(this.base + path, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
    });
    const [cookie] = response.headers.getSetCookie();
    if (cookie) {
      const pair = cookie.split(';')[0] ?? '';
      this.cookie = pair.endsWith('=') ? undefined : pair;
    }
    const text = await response.text();
    const json = response.headers.get('content-type')?.includes('application/json');
    return {
      status: response.status,
      headers: response.headers,
      text,
      body: json ? JSON.parse(text) : null,
    };
  }

  get = (path: string, options?: RequestOptions) => this.request('GET', path, options);
  post = (path: string, options?: RequestOptions) => this.request('POST', path, options);
  patch = (path: string, options?: RequestOptions) => this.request('PATCH', path, options);
  delete = (path: string, options?: RequestOptions) => this.request('DELETE', path, options);
}

export interface Api {
  base: string;
  databaseUrl: string;
  db: Database;
  redis: Redis | null;
  updates: SubmissionUpdates;
  metrics: Metrics;
  /** Every line the API logged. */
  logs: string[];
  client(): Client;
  close(): Promise<void>;
}

export async function startApi(
  env: Record<string, string> = {},
  databaseUrl = createTestDatabase(),
): Promise<Api> {
  const config = loadConfig({
    DATABASE_URL: databaseUrl,
    APP_ORIGIN: ORIGIN,
    COOKIE_SECURE: 'false',
    REGISTRATION_ENABLED: 'true',
    RATE_LIMIT_AUTH_IP_PER_MINUTE: '100000',
    RATE_LIMIT_AUTH_ACCOUNT_PER_MINUTE: '100000',
    RATE_LIMIT_SUBMISSIONS_PER_MINUTE: '100000',
    ...env,
  });
  const logs: string[] = [];
  const logger = createLogger(
    'debug',
    new Writable({
      write(chunk, _encoding, done) {
        logs.push(String(chunk));
        done();
      },
    }),
  );
  const db = createDatabase({
    url: config.DATABASE_URL,
    statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
    queryTimeoutMs: config.DB_QUERY_TIMEOUT_MS,
  });
  const redis = config.REDIS_URL ? createRedis(config.REDIS_URL, logger) : null;
  const updates = createSubmissionUpdates(config.REDIS_URL, logger);
  const metrics = createMetrics();
  const app = createApp({ config, db, redis, logger, updates, metrics });
  const server = await new Promise<Server>((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => {
      resolve(listening);
    });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    base,
    databaseUrl,
    db,
    redis,
    updates,
    metrics,
    logs,
    client: () => new Client(base),
    close: async () => {
      updates.close();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      redis?.disconnect();
      await db.$disconnect();
    },
  };
}

/** Waits for the API's Redis connection, which it does not need to start. */
export async function redisReady({ redis }: Api): Promise<void> {
  if (redis && redis.status !== 'ready') await once(redis, 'ready');
}

export interface Account extends Client {
  userId: string;
  email: string;
}

export async function signUp(api: Api, role: 'USER' | 'ADMIN' = 'USER'): Promise<Account> {
  const client = api.client() as Account;
  const username = `u${randomUUID().slice(0, 12)}`;
  const email = `${username}@example.test`;
  const reply = await client.post('/api/v1/auth/register', {
    body: { username, email, password: PASSWORD },
  });
  if (reply.status !== 201) throw new Error(reply.text);
  // As in production, the role is granted outside the API.
  if (role === 'ADMIN') await api.db.user.update({ where: { email }, data: { role } });
  client.userId = reply.body.user.id;
  client.email = email;
  return client;
}

export interface Problem {
  id: string;
  slug: string;
  versionId: string;
}

/** Creates and publishes a problem through the admin API. */
export async function publishProblem(
  admin: Client,
  tests: { isSample: boolean; input: string; expectedOutput: string }[] = [
    { isSample: true, input: '1 2\n', expectedOutput: '3\n' },
    { isSample: false, input: '2 2\n', expectedOutput: '4\n' },
  ],
): Promise<Problem> {
  const slug = `p-${randomUUID().slice(0, 12)}`;
  const created = await admin.post('/api/v1/admin/problems', { body: { slug, title: 'A sum' } });
  if (created.status !== 201) throw new Error(created.text);
  const id: string = created.body.id;
  const versionId: string = created.body.versions[0].id;
  await expectStatus(
    admin.patch(`/api/v1/admin/versions/${versionId}`, { body: { statementMd: 'Add them.' } }),
    200,
  );
  for (const test of tests) {
    await expectStatus(
      admin.post(`/api/v1/admin/versions/${versionId}/test-cases`, { body: test }),
      201,
    );
  }
  await expectStatus(admin.post(`/api/v1/admin/versions/${versionId}/publish`), 200);
  return { id, slug, versionId };
}

async function expectStatus(request: Promise<Reply>, status: number): Promise<Reply> {
  const reply = await request;
  if (reply.status !== status) throw new Error(`${reply.status}: ${reply.text}`);
  return reply;
}

export function submit(
  client: Client,
  problemId: string,
  options: { key?: string; sourceCode?: string; language?: string } = {},
): Promise<Reply> {
  const { key = randomUUID(), sourceCode = 'int main() {}', language = 'CPP20' } = options;
  return client.post('/api/v1/submissions', {
    headers: { 'Idempotency-Key': key },
    body: { problemId, language, sourceCode },
  });
}
