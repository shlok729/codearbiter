import { randomUUID } from 'node:crypto';
import { JUDGE_QUEUE, judgeJobId, type JudgeJob } from '@codearbiter/shared';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { until, type Process } from '../support/processes.ts';
import { SLOW, SUM, sums, WRONG } from '../support/programs.ts';
import { Stack, type User } from '../support/stack.ts';

let stack: Stack;
let user: User;
let workers: Process[];
let problemId: string;

beforeAll(async () => {
  stack = await Stack.start();
  user = await stack.user();
  problemId = (await stack.problem(user, sums(3))).id;
  workers = await Promise.all(['a', 'b', 'c'].map((name) => stack.worker(name)));
});
afterAll(() => stack.close());

describe('three workers and two publishers on one queue', () => {
  it('share the work and judge every submission exactly once', async () => {
    const submitted = await Promise.all(
      Array.from({ length: 24 }, async (_, i) => ({
        verdict: i % 3 === 0 ? 'WA' : 'AC',
        ...(await user.submit(problemId, i % 3 === 0 ? WRONG : SUM)),
      })),
    );
    // Started together, so that they compete for the backlog.
    await Promise.all([stack.publisher('p1'), stack.publisher('p2')]);

    const judges = new Map<string, number>();
    for (const { judgeRunId, verdict } of submitted) {
      const run = await stack.finished(judgeRunId);
      expect(run).toMatchObject({ verdict, attempt: 1 });
      expect(run.testResults).toHaveLength(3);
      judges.set(run.lockedBy ?? '', (judges.get(run.lockedBy ?? '') ?? 0) + 1);
    }
    console.log(`runs per worker: ${[...judges.values()].join(', ')}`);
    expect([...judges.keys()].every((id) => workers.some((worker) => worker.id === id))).toBe(true);
    expect(judges.size).toBeGreaterThan(1);
    const events = await stack.db.outboxEvent.findMany();
    expect(events).toHaveLength(24);
    expect(events.every((event) => event.status === 'PUBLISHED')).toBe(true);
  });
});

describe('the same run delivered many times', () => {
  it('is judged once, with one set of results', async () => {
    const redis = new Redis(stack.redis.url, { maxRetriesPerRequest: null });
    const queue = new Queue<JudgeJob>(JUDGE_QUEUE, { connection: redis });
    const { submissionId, judgeRunId } = await user.submit(problemId, SLOW);
    const deliver = (count: number) =>
      queue.addBulk(
        Array.from({ length: count }, () => {
          const outboxEventId = randomUUID();
          return {
            name: 'judge',
            data: { submissionId, judgeRunId, outboxEventId },
            opts: { jobId: judgeJobId(judgeRunId, outboxEventId), removeOnComplete: true },
          };
        }),
      );
    await deliver(12);
    await until('judging', async () => (await stack.run(judgeRunId)).status === 'JUDGING');
    await deliver(12);
    const run = await stack.finished(judgeRunId);
    expect(run).toMatchObject({ verdict: 'AC', attempt: 1, leaseToken: 1n });

    // Again after it finished.
    const before = await stack.snapshot(judgeRunId);
    await deliver(12);
    const drained = async () => {
      const counts = await queue.getJobCounts();
      return Object.values(counts).every((count) => count === 0);
    };
    await until('every job to be handled', drained);
    expect(await stack.snapshot(judgeRunId)).toBe(before);

    const count = (message: string) =>
      workers.reduce((sum, worker) => sum + worker.logged(message, judgeRunId).length, 0);
    expect(count('run claimed')).toBe(1);
    // 36 extra jobs and the publisher's own, less the one that won.
    expect(count('run is finished or owned by another worker')).toBe(36);
    await queue.close();
    redis.disconnect();
  });
});
