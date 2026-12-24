import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { createDatabase, type Database } from '@codearbiter/database';
import {
  createTestDatabase,
  freePort,
  startRedis,
  type TestRedis,
} from '@codearbiter/database/testing';
import { Process, until } from './processes.ts';
import type { Test } from './programs.ts';

const ORIGIN = 'http://localhost:3000';

/** Short enough for a test to wait for, long enough for a busy machine. */
const FAST = {
  LOG_LEVEL: 'debug',
  LEASE_MS: '3000',
  RETRY_BASE_MS: '200',
  HEARTBEAT_INTERVAL_MS: '500',
  SWEEP_INTERVAL_MS: '1000',
  PUBLISH_INTERVAL_MS: '50',
  PUBLISH_STALE_MS: '2000',
  REAPER_INTERVAL_MS: '250',
  RECOVERY_INTERVAL_MS: '1000',
  RECOVERY_GRACE_MS: '1000',
};

export interface Submitted {
  submissionId: string;
  judgeRunId: string;
}

/** A signed-in user of the HTTP API. */
export interface User {
  id: string;
  request(method: string, path: string, body?: unknown, headers?: Record<string, string>): Promise<Response>;
  submit(problemId: string, sourceCode: string, language?: string): Promise<Submitted>;
  /** Follows the event stream to its end and returns every view it sent. */
  follow(submissionId: string): Promise<{ views: View[]; ended: boolean; text: string }>;
}

export interface View {
  status: string;
  verdict: string | null;
  rejudgeInProgress: boolean;
  compileOutput: string | null;
  tests: { ordinal: number; outcome: string; sample: boolean; stdoutExcerpt?: string }[];
}

/** The whole system: a database and Redis of its own, and real processes. */
export class Stack {
  readonly db: Database;
  readonly redis: TestRedis;
  readonly processes: Process[] = [];
  readonly #databaseUrl: string;
  /** The web origin that the APIs accept mutations from. */
  readonly #origin: string;
  #api = '';

  private constructor(databaseUrl: string, redis: TestRedis, origin: string) {
    this.#databaseUrl = databaseUrl;
    this.#origin = origin;
    this.redis = redis;
    this.db = createDatabase({ url: databaseUrl });
  }

  static async start(databaseUrl = createTestDatabase(), origin = ORIGIN): Promise<Stack> {
    const stack = new Stack(databaseUrl, await startRedis(), origin);
    stack.#api = await stack.api('api');
    return stack;
  }

  /** Starts an API process on a free port and returns its address. */
  async api(name: string, env: Record<string, string> = {}): Promise<string> {
    const port = String(await freePort());
    const spawned = this.#spawn(name, 'api/src/main.ts', {
      API_PORT: port,
      APP_ORIGIN: this.#origin,
      COOKIE_SECURE: 'false',
      REGISTRATION_ENABLED: 'true',
      RATE_LIMIT_AUTH_IP_PER_MINUTE: '100000',
      RATE_LIMIT_SUBMISSIONS_PER_MINUTE: '100000',
      SSE_POLL_INTERVAL_MS: '1000',
      ...env,
    });
    await spawned.started('API listening');
    return `http://127.0.0.1:${port}`;
  }

  get apiUrl(): string {
    return this.#api;
  }

  #spawn(name: string, entrypoint: string, env: Record<string, string>): Process {
    const spawned = new Process(name, entrypoint, {
      DATABASE_URL: this.#databaseUrl,
      REDIS_URL: this.redis.url,
      ...env,
    });
    this.processes.push(spawned);
    return spawned;
  }

  /** Pass the ID of an earlier worker as `id` to restart that worker. */
  worker(
    name: string,
    env: Record<string, string> = {},
    id = `${process.env['TEST_SUITE'] ?? ''}-${name}-${randomUUID().slice(0, 8)}`,
  ): Promise<Process> {
    return this.#spawn(id, 'judge-worker/src/worker.ts', {
      ...FAST,
      WORKER_ID: id,
      WORKER_CONCURRENCY: '1',
      JUDGE_JOB_ROOT: process.env['JUDGE_JOB_ROOT'] ?? '',
      JUDGE_CPUSET: process.env['JUDGE_CPUSET'] ?? '',
      SANDBOX_RUNTIME: process.env['SANDBOX_RUNTIME'] ?? '',
      ...env,
    }).started('worker started');
  }

  publisher(name = 'publisher', env: Record<string, string> = {}): Promise<Process> {
    return this.#spawn(name, 'judge-worker/src/publisher.ts', {
      ...FAST,
      PUBLISHER_ID: name,
      ...env,
    }).started('publisher started');
  }

  async close(): Promise<void> {
    await Promise.all(this.processes.map((one) => one.stop()));
    await this.db.$disconnect();
    await this.redis.stop();
  }

  async user(role: 'USER' | 'ADMIN' = 'USER'): Promise<User> {
    const base = this.#api;
    const origin = this.#origin;
    const name = `u${randomUUID().slice(0, 12)}`;
    const email = `${name}@example.test`;
    let cookie = '';
    const request: User['request'] = (method, path, body, headers = {}) =>
      fetch(`${base}/api/v1${path}`, {
        method,
        headers: { Origin: origin, Cookie: cookie, 'Content-Type': 'application/json', ...headers },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const registered = await request('POST', '/auth/register', {
      username: name,
      email,
      password: 'correct horse battery',
    });
    if (registered.status !== 201) throw new Error(await registered.text());
    cookie = registered.headers.getSetCookie()[0]?.split(';')[0] ?? '';
    // As in production, the admin role is granted outside the API.
    const { id } = await this.db.user.update({ where: { email }, data: { role } });

    return {
      id,
      request,
      submit: async (problemId, sourceCode, language = 'CPP20') => {
        const reply = await request(
          'POST',
          '/submissions',
          { problemId, language, sourceCode },
          { 'Idempotency-Key': randomUUID() },
        );
        if (reply.status !== 202) throw new Error(await reply.text());
        return (await reply.json()) as Submitted;
      },
      follow: async (submissionId) => {
        const reply = await request('GET', `/submissions/${submissionId}/events`);
        const text = await reply.text();
        const views = [...text.matchAll(/^event: submission\ndata: (.*)$/gm)].map(
          (match) => JSON.parse(match[1] ?? '') as View,
        );
        return { views, ended: text.endsWith('event: end\ndata: {}\n\n'), text };
      },
    };
  }

  /** A published problem. Pass an existing one to publish a new version of it. */
  async problem(
    owner: User,
    tests: Test[],
    options: { id?: string; timeLimitMs?: number; memoryLimitMb?: number } = {},
  ): Promise<{ id: string; versionId: string }> {
    const { db } = this;
    const id =
      options.id ??
      (await db.problem.create({ data: { slug: `p-${randomUUID()}`, createdBy: owner.id } })).id;
    const version = await db.problemVersion.create({
      data: {
        problemId: id,
        versionNumber: (await db.problemVersion.count({ where: { problemId: id } })) + 1,
        title: 'Sum',
        statementMd: 'Add.',
        timeLimitMs: options.timeLimitMs ?? 2000,
        memoryLimitMb: options.memoryLimitMb ?? 64,
        createdBy: owner.id,
      },
    });
    await db.testCase.createMany({
      data: tests.map(({ isSample, input, expectedOutput }, index) => ({
        problemVersionId: version.id,
        ordinal: index + 1,
        isSample,
        input: Buffer.from(input),
        expectedOutput: Buffer.from(expectedOutput),
      })),
    });
    await db.problemVersion.update({
      where: { id: version.id },
      data: { state: 'PUBLISHED', publishedAt: new Date() },
    });
    await db.problem.update({ where: { id }, data: { publishedVersionId: version.id } });
    return { id, versionId: version.id };
  }

  run(judgeRunId: string) {
    return this.db.judgeRun.findUniqueOrThrow({
      where: { id: judgeRunId },
      include: { testResults: { orderBy: { testCase: { ordinal: 'asc' } } } },
    });
  }

  finished(judgeRunId: string, timeoutMs?: number) {
    return until(
      `run ${judgeRunId} to finish`,
      async () => {
        const run = await this.run(judgeRunId);
        return run.status === 'COMPLETED' ? run : null;
      },
      timeoutMs,
    );
  }

  /** Every column of a run, its results and its submission, for "nothing changed" checks. */
  async snapshot(judgeRunId: string): Promise<string> {
    const run = await this.db.judgeRun.findUniqueOrThrow({
      where: { id: judgeRunId },
      include: { testResults: { orderBy: { id: 'asc' } }, submission: true },
    });
    return JSON.stringify(run, (_key, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );
  }
}

/** Job directories on this host for one run. */
export const directoriesOf = (judgeRunId: string): string[] =>
  readdirSync(process.env['JUDGE_JOB_ROOT'] ?? '').filter((name) => name.includes(judgeRunId));

/** Sandbox containers made for one run, by any worker. */
export function containersOf(judgeRunId: string, stage?: 'compile' | 'run'): string[] {
  const stageFilter = stage ? [`--filter=label=codearbiter.stage=${stage}`] : [];
  const args = ['ps', '--all', '--quiet', `--filter=label=codearbiter.judge-run=${judgeRunId}`];
  return execFileSync('docker', [...args, ...stageFilter], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
}
