import {
  completeRun,
  recordTestResult,
  releaseRun,
  renewLease,
  retryRun,
  startJudging,
} from '@codearbiter/database';
import { freePort } from '@codearbiter/database/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scrape, until, type Process } from '../support/processes.ts';
import { SLOW, SLOW_TO_COMPILE, sums } from '../support/programs.ts';
import { containersOf, directoriesOf, Stack, type Submitted, type User } from '../support/stack.ts';

let stack: Stack;
let user: User;
let workers: Process[];
let problem: { id: string; versionId: string };
let publisherPort: string;

beforeAll(async () => {
  stack = await Stack.start();
  user = await stack.user();
  problem = await stack.problem(user, sums(4), { memoryLimitMb: 128 });
  publisherPort = String(await freePort());
  [workers] = await Promise.all([
    Promise.all(['a', 'b'].map((name) => stack.worker(name))),
    stack.publisher('publisher', { HEALTH_PORT: publisherPort }),
  ]);
});
afterAll(() => stack.close());

/** Waits until a worker has a container running for this stage of the run. */
async function ownerDuring(judgeRunId: string, status: 'COMPILING' | 'JUDGING'): Promise<Process> {
  const run = await until(`${status} with a container`, async () => {
    const row = await stack.run(judgeRunId);
    const stage = status === 'COMPILING' ? 'compile' : 'run';
    return row.status === status && containersOf(judgeRunId, stage).length > 0 ? row : null;
  });
  const owner = workers.find((worker) => worker.id === run.lockedBy);
  if (!owner) throw new Error(`unknown worker ${String(run.lockedBy)}`);
  return owner;
}

async function expectOneCleanResult({ judgeRunId, submissionId }: Submitted, dead: Process) {
  const run = await stack.finished(judgeRunId);
  expect(run).toMatchObject({ verdict: 'AC', attempt: 2 });
  expect(run.lockedBy).not.toBe(dead.id);
  expect(run.testResults.map((row) => row.outcome)).toEqual(['AC', 'AC', 'AC', 'AC']);
  expect(new Set(run.testResults.map((row) => row.testCaseId)).size).toBe(4);
  const submission = await stack.db.submission.findUniqueOrThrow({ where: { id: submissionId } });
  expect(submission.currentJudgeRunId).toBe(judgeRunId);
  expect(await stack.db.judgeRun.count({ where: { submissionId } })).toBe(1);
}

describe('SIGKILL of a worker', () => {
  it.each([
    ['COMPILING', SLOW_TO_COMPILE],
    ['JUDGING', SLOW],
  ] as const)('while %s gives one clean verdict from another worker', async (status, source) => {
    const submitted = await user.submit(problem.id, source);
    const { judgeRunId } = submitted;
    const victim = await ownerDuring(judgeRunId, status);
    await victim.kill();
    const orphans = containersOf(judgeRunId);
    // The kill must have left something, or the cleanup below proves nothing.
    expect(orphans.length).toBeGreaterThan(0);
    expect(directoriesOf(judgeRunId)).toHaveLength(1);

    await expectOneCleanResult(submitted, victim);
    await until('the leftovers to be removed', () =>
      containersOf(judgeRunId).length + directoriesOf(judgeRunId).length === 0,
    );
    const survivor = workers.find((worker) => worker.running);
    expect(survivor?.logged('removed a stale container', judgeRunId).length).toBeGreaterThan(0);
    workers = [...workers.filter((worker) => worker.running), await stack.worker('replacement')];
  });

  it('is cleaned up at startup by a new process with the same ID', async () => {
    const { judgeRunId } = await user.submit(problem.id, SLOW);
    const victim = await ownerDuring(judgeRunId, 'JUDGING');
    // Nobody else may clean up first.
    const others = workers.filter((worker) => worker !== victim);
    for (const other of others) await other.stop();
    await victim.kill();
    expect(containersOf(judgeRunId).length).toBeGreaterThan(0);
    const again = await stack.worker('same', {}, victim.id);
    expect(again.logged('removed containers of an earlier process')).toHaveLength(1);
    expect((await stack.finished(judgeRunId)).verdict).toBe('AC');
    workers = [again, await stack.worker('replacement')];
  });
});

describe('a worker that lost its lease', () => {
  it('changes nothing when it resumes after being frozen, and is counted', async () => {
    // The only worker at first, so that it is the one to be frozen.
    for (const worker of workers) await worker.stop();
    workers = [await stack.worker('zombie')];
    const reapedBefore = (await scrape(publisherPort)).get('codearbiter_reaped_leases_total') ?? 0;
    const submitted = await user.submit(problem.id, SLOW);
    const { judgeRunId } = submitted;
    const zombie = await ownerDuring(judgeRunId, 'JUDGING');
    zombie.signal('SIGSTOP');
    workers.push(await stack.worker('heir'));
    await expectOneCleanResult(submitted, zombie);

    const before = await stack.snapshot(judgeRunId);
    zombie.signal('SIGCONT');
    await until('the zombie to give up', () =>
      zombie.logged('lease lost, run abandoned', judgeRunId).length > 0,
    );
    expect(zombie.logged('run completed', judgeRunId)).toEqual([]);
    expect(await stack.snapshot(judgeRunId)).toBe(before);
    const reaper = await scrape(publisherPort);
    expect(reaper.get('codearbiter_reaped_leases_total')).toBe(reapedBefore + 1);
    await until('its containers to be gone', () => containersOf(judgeRunId).length === 0);

    // It is healthy again and takes new work.
    const next = await Promise.all([1, 2, 3, 4].map(() => user.submit(problem.id, SLOW)));
    for (const one of next) expect((await stack.finished(one.judgeRunId)).verdict).toBe('AC');
    expect(zombie.logged('run completed').length).toBeGreaterThan(0);
  });

  it('has every write with its old token refused by PostgreSQL', async () => {
    const { judgeRunId } = await user.submit(problem.id, SLOW);
    const victim = await ownerDuring(judgeRunId, 'JUDGING');
    const { leaseToken, testResults } = await stack.run(judgeRunId);
    const stale = { judgeRunId, leaseToken };
    await victim.kill();
    await until('a new owner', async () => {
      const run = await stack.run(judgeRunId);
      return run.status === 'JUDGING' && run.leaseToken > leaseToken;
    });

    const [test] = await stack.db.testCase.findMany({
      where: { problemVersionId: problem.versionId },
      orderBy: { ordinal: 'desc' },
    });
    const { db } = stack;
    const outcome = {
      from: 'JUDGING' as const,
      verdict: 'WA' as const,
      verdictReason: null,
      timeMs: 1,
      memoryKb: 1,
      compileOutput: 'zombie',
      limits: { timeLimitMs: 1000, memoryLimitMb: 64 },
      sandboxRuntime: null,
      sandboxImage: null,
    };
    const forged = { outcome: 'WA' as const, timeMs: 1, memoryKb: 1, stdoutExcerpt: null };
    expect(await renewLease(db, stale, 60_000)).toBe(false);
    expect(await startJudging(db, stale)).toBe(false);
    expect(await recordTestResult(db, stale, { testCaseId: test?.id ?? '', ...forged })).toBe(false);
    expect(await completeRun(db, stale, outcome)).toBe(false);
    expect(await retryRun(db, stale, { retryBaseMs: 1, error: 'zombie' })).toBeNull();
    expect(await releaseRun(db, stale)).toBe(false);

    const run = await stack.finished(judgeRunId);
    expect(run).toMatchObject({ verdict: 'AC', attempt: 2, compileOutput: null });
    expect(run.testResults.map((row) => row.outcome)).toEqual(['AC', 'AC', 'AC', 'AC']);
    expect(testResults.length).toBeLessThan(4);
    await until('the leftovers to be removed', () =>
      containersOf(judgeRunId).length + directoriesOf(judgeRunId).length === 0,
    );
  });
});
