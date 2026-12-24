import { execFileSync } from 'node:child_process';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { until } from '../support/processes.ts';
import { SLOW, SUM, sums } from '../support/programs.ts';
import { Stack, type Submitted, type User } from '../support/stack.ts';

let stack: Stack;
let user: User;
let problemId: string;

beforeAll(async () => {
  stack = await Stack.start();
  user = await stack.user();
  problemId = (await stack.problem(user, sums(2))).id;
  await stack.publisher();
});
afterAll(() => stack.close());

const docker = (...args: string[]) => execFileSync('docker', args, { stdio: 'pipe' });
const submitMany = (count: number, source = SUM) =>
  Promise.all(Array.from({ length: count }, () => user.submit(problemId, source)));
const backlog = () => stack.db.outboxEvent.count({ where: { status: { not: 'PUBLISHED' } } });

async function flush(): Promise<number> {
  const redis = new Redis(stack.redis.url);
  const keys = await redis.dbsize();
  await redis.flushall();
  redis.disconnect();
  return keys;
}

async function expectAllAccepted(submitted: Submitted[]) {
  for (const { judgeRunId } of submitted) {
    const run = await stack.finished(judgeRunId);
    expect(run.verdict).toBe('AC');
    expect(run.testResults).toHaveLength(2);
  }
}

describe('Redis', () => {
  it('may be flushed while runs are queued, without losing one', async () => {
    const submitted = await submitMany(8);
    await until('everything to be published', async () => (await backlog()) === 0);
    expect(await flush()).toBeGreaterThan(8);
    // Only now is there a worker, so the original jobs cannot have been used.
    await stack.worker('a');
    await expectAllAccepted(submitted);
    const events = await stack.db.outboxEvent.count({
      where: { judgeRunId: { in: submitted.map((one) => one.judgeRunId) } },
    });
    expect(events).toBeGreaterThanOrEqual(16);
  });

  it('may be flushed while runs are being judged', async () => {
    const submitted = await submitMany(5, SLOW);
    await until('one to be judged', async () =>
      (await stack.db.judgeRun.count({ where: { status: 'JUDGING' } })) > 0,
    );
    await flush();
    await expectAllAccepted(submitted);
  });

  it('may be down while submissions arrive, which are judged when it returns', async () => {
    const running = await submitMany(2, SLOW);
    await until('one to be judged', async () =>
      (await stack.db.judgeRun.count({ where: { status: 'JUDGING' } })) > 0,
    );
    docker('stop', '--time=1', stack.redis.id);
    const submitted = await submitMany(6);
    // A run that has started needs only PostgreSQL to finish.
    await until('the current run to finish', async () => {
      const runs = await Promise.all(running.map((one) => stack.run(one.judgeRunId)));
      return runs.some((run) => run.status === 'COMPLETED');
    });
    const waiting = await stack.db.outboxEvent.findMany({ where: { status: { not: 'PUBLISHED' } } });
    expect(waiting).toHaveLength(6);

    docker('start', stack.redis.id);
    await expectAllAccepted([...running, ...submitted]);
    expect(await backlog()).toBe(0);
  });
});

describe('a missing sandbox image', () => {
  it('is retried with backoff, then ends in IE, and the worker survives', async () => {
    for (const one of stack.processes.filter((process) => process.id.includes('-a-'))) await one.stop();
    const broken = await stack.worker('broken', {
      SANDBOX_IMAGE_CPP20: 'codearbiter/does-not-exist:none',
      RETRY_BASE_MS: '400',
    });
    const { submissionId, judgeRunId } = await user.submit(problemId, SUM);
    const { views, ended } = await user.follow(submissionId);
    expect(ended).toBe(true);
    expect(views.at(-1)).toMatchObject({ status: 'COMPLETED', verdict: 'IE', tests: [] });

    const run = await stack.run(judgeRunId);
    expect(run).toMatchObject({ attempt: 3, maxAttempts: 3, processingLeaseUntil: null });
    expect(run.testResults).toEqual([]);
    const events = await stack.db.outboxEvent.findMany({
      where: { judgeRunId },
      orderBy: { createdAt: 'asc' },
    });
    // The first dispatch, then one per retry, each later than the last.
    expect(events).toHaveLength(3);
    const delays = events.map((event) => event.nextAttemptAt.getTime() - event.createdAt.getTime());
    expect(delays[1]).toBeGreaterThanOrEqual(190);
    expect(delays[2]).toBeGreaterThanOrEqual(390);
    expect(events[1]?.lastError).toContain('cannot create container');
    expect(broken.running).toBe(true);

    // An IE is final. Only an admin's rejudge tries again.
    await broken.stop();
    const fixed = await stack.worker('fixed');
    const before = await stack.snapshot(judgeRunId);
    const { judgeRunId: later } = await user.submit(problemId, SUM);
    expect(await stack.finished(later)).toMatchObject({ verdict: 'AC', lockedBy: fixed.id });
    expect(await stack.snapshot(judgeRunId)).toBe(before);
  });
});
