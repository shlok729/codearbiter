import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  claimRun,
  completeRun,
  createRejudge,
  findRunLeases,
  loadJudgeInput,
  reapExpiredRuns,
  recordTestResult,
  releaseRun,
  renewLease,
  retryRun,
  startJudging,
  type Database,
  type Lease,
  type RunOutcome,
} from '../../src/index.ts';
import { claim, expireLease, makePublished, makeSubmission, snapshot, useDatabase } from './support.ts';

const database = useDatabase();
const db = () => database.db();

const outcome = (changes: Partial<RunOutcome> = {}): RunOutcome => ({
  from: 'JUDGING',
  verdict: 'WA',
  verdictReason: null,
  timeMs: 5,
  memoryKb: 6000,
  compileOutput: null,
  limits: { timeLimitMs: 1000, memoryLimitMb: 64 },
  sandboxRuntime: 'runc',
  sandboxImage: 'image',
  ...changes,
});

const passed = (testCaseId: string, stdout = 'out') => ({
  testCaseId,
  outcome: 'AC' as const,
  timeMs: 5,
  memoryKb: 6000,
  stdoutExcerpt: Buffer.from(stdout),
});

const runRow = (id: string) => db().judgeRun.findUniqueOrThrow({ where: { id } });
const results = (judgeRunId: string) =>
  db().submissionTestResult.findMany({
    where: { judgeRunId },
    orderBy: { testCase: { ordinal: 'asc' } },
  });
const RETRY = { retryBaseMs: 1000, error: 'docker is gone' };

/** Claims, judges and completes a run with one verdict on its first test. */
async function finish(judgeRunId: string, verdict: 'AC' | 'WA') {
  const lease = await claim(db(), judgeRunId);
  await startJudging(db(), lease);
  if (verdict === 'AC') {
    const { tests } = await loadJudgeInput(db(), judgeRunId);
    for (const test of tests) await recordTestResult(db(), lease, passed(test.id));
  }
  expect(await completeRun(db(), lease, outcome({ verdict }))).toBe(true);
}

describe('claiming a run', () => {
  it('has one winner among 20 concurrent workers', async () => {
    const { judgeRunId } = await makeSubmission(db());
    const claims = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        claimRun(db(), { judgeRunId, workerId: `w${i}`, leaseMs: 60_000 }),
      ),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    const run = await runRow(judgeRunId);
    expect(run).toMatchObject({ status: 'COMPILING', attempt: 1, leaseToken: 1n });
    expect(run.processingLeaseUntil?.getTime()).toBeGreaterThan(Date.now() + 30_000);
  });

  it('takes over an expired lease with a new token and drops earlier results', async () => {
    const { judgeRunId, tests } = await makeSubmission(db());
    const first = await claim(db(), judgeRunId);
    await startJudging(db(), first);
    await recordTestResult(db(), first, passed(tests[0]?.id ?? ''));
    await expireLease(db(), judgeRunId);

    const second = await claim(db(), judgeRunId, 'w2');
    expect(second).toMatchObject({ leaseToken: 2n, attempt: 2 });
    expect(await results(judgeRunId)).toEqual([]);
    expect(await runRow(judgeRunId)).toMatchObject({ status: 'COMPILING', lockedBy: 'w2' });
  });

  it('refuses finished runs, runs without attempts left, and unknown runs', async () => {
    const { judgeRunId } = await makeSubmission(db());
    await finish(judgeRunId, 'WA');
    const other = await makeSubmission(db());
    await db().judgeRun.update({ where: { id: other.judgeRunId }, data: { attempt: 3 } });
    for (const id of [judgeRunId, other.judgeRunId, randomUUID()]) {
      expect(await claimRun(db(), { judgeRunId: id, workerId: 'w', leaseMs: 1000 })).toBeNull();
    }
  });
});

describe('fencing', () => {
  const writes: [string, (db: Database, lease: Lease, testId: string) => Promise<unknown>][] = [
    ['renewLease', (d, lease) => renewLease(d, lease, 60_000)],
    ['startJudging', (d, lease) => startJudging(d, lease)],
    ['recordTestResult', (d, lease, test) => recordTestResult(d, lease, passed(test))],
    ['completeRun from COMPILING', (d, l) => completeRun(d, l, outcome({ from: 'COMPILING', verdict: 'CE' }))],
    ['completeRun from JUDGING', (d, lease) => completeRun(d, lease, outcome())],
    ['retryRun', (d, lease) => retryRun(d, lease, RETRY)],
    ['releaseRun', (d, lease) => releaseRun(d, lease)],
  ];

  it.each(writes)('%s with a stale token changes nothing in any state', async (_name, write) => {
    const { judgeRunId, tests } = await makeSubmission(db());
    const testId = tests[0]?.id ?? '';
    const stale = await claim(db(), judgeRunId, 'zombie');
    await expireLease(db(), judgeRunId);
    const current = await claim(db(), judgeRunId, 'owner');

    const attempt = async () => {
      const before = await snapshot(db(), judgeRunId);
      expect(await write(db(), stale, testId)).toBeFalsy();
      expect(await snapshot(db(), judgeRunId)).toBe(before);
    };
    await attempt(); // COMPILING
    await startJudging(db(), current);
    await attempt(); // JUDGING
    await completeRun(db(), current, outcome());
    await attempt(); // COMPLETED
  });

  it('also requires the expected status with a valid token', async () => {
    const { judgeRunId, tests } = await makeSubmission(db());
    const lease = await claim(db(), judgeRunId);
    const testId = tests[0]?.id ?? '';
    expect(await recordTestResult(db(), lease, passed(testId))).toBe(false);
    expect(await completeRun(db(), lease, outcome())).toBe(false);
    expect(await startJudging(db(), lease)).toBe(true);
    expect(await startJudging(db(), lease)).toBe(false);
    expect(await completeRun(db(), lease, outcome({ from: 'COMPILING', verdict: 'CE' }))).toBe(false);
    expect(await completeRun(db(), lease, outcome())).toBe(true);
    const before = await snapshot(db(), judgeRunId);
    for (const [, write] of writes) expect(await write(db(), lease, testId)).toBeFalsy();
    expect(await snapshot(db(), judgeRunId)).toBe(before);
  });
});

describe('results', () => {
  it('are stored once, with output for sample tests only', async () => {
    const { judgeRunId, tests } = await makeSubmission(db());
    const lease = await claim(db(), judgeRunId);
    await startJudging(db(), lease);
    for (const test of [...tests, ...tests]) {
      expect(await recordTestResult(db(), lease, passed(test.id, 'printed'))).toBe(true);
    }
    const stored = await results(judgeRunId);
    expect(stored.map((row) => row.stdoutExcerpt && Buffer.from(row.stdoutExcerpt).toString())).toEqual(
      ['printed', null],
    );
    expect(await completeRun(db(), lease, outcome({ verdict: 'AC' }))).toBe(true);
    expect(await runRow(judgeRunId)).toMatchObject({
      status: 'COMPLETED',
      verdict: 'AC',
      processingLeaseUntil: null,
      lockedBy: 'w1',
      effectiveTimeLimitMs: 1000,
      sandboxRuntime: 'runc',
    });
  });

  it('mark tests that did not run as skipped, but never under AC', async () => {
    const { judgeRunId, tests } = await makeSubmission(db());
    const lease = await claim(db(), judgeRunId);
    await startJudging(db(), lease);
    await recordTestResult(db(), lease, { ...passed(tests[0]?.id ?? ''), outcome: 'WA' });
    await expect(completeRun(db(), lease, outcome({ verdict: 'AC' }))).rejects.toThrow('not run');
    expect((await runRow(judgeRunId)).status).toBe('JUDGING');
    expect(await completeRun(db(), lease, outcome())).toBe(true);
    expect((await results(judgeRunId)).map((row) => row.outcome)).toEqual(['WA', 'SKIPPED']);
  });

  it('refuse a test of another version', async () => {
    const { judgeRunId } = await makeSubmission(db());
    const foreign = await makeSubmission(db());
    const lease = await claim(db(), judgeRunId);
    await startJudging(db(), lease);
    await recordTestResult(db(), lease, passed(foreign.tests[0]?.id ?? ''));
    expect(await results(judgeRunId)).toEqual([]);
  });
});

describe('infrastructure failures', () => {
  const pending = (judgeRunId: string) =>
    db().outboxEvent.findMany({ where: { judgeRunId }, orderBy: { createdAt: 'asc' } });

  it('requeue with growing delays, then end in IE without results', async () => {
    const { judgeRunId, submissionId, tests } = await makeSubmission(db());
    const delays: number[] = [];
    for (const attempt of [1, 2, 3]) {
      const lease = await claim(db(), judgeRunId);
      await startJudging(db(), lease);
      await recordTestResult(db(), lease, passed(tests[0]?.id ?? ''));
      const settled = await retryRun(db(), lease, { ...RETRY, retryBaseMs: 100_000 });
      expect(settled).toMatchObject({
        language: 'CPP20',
        rejudge: false,
        ageMs: expect.any(Number) as number,
        judgeRunId,
        submissionId,
        attempt,
        outcome: attempt < 3 ? 'requeued' : 'failed',
      });
      expect(await results(judgeRunId)).toEqual([]);
      if (attempt === 3) break;
      expect(await runRow(judgeRunId)).toMatchObject({
        status: 'QUEUED',
        lockedBy: null,
        processingLeaseUntil: null,
      });
      const event = (await pending(judgeRunId)).at(-1);
      expect(event).toMatchObject({ status: 'PENDING', priority: 1, lastError: 'docker is gone' });
      delays.push((event?.nextAttemptAt.getTime() ?? 0) - Date.now());
    }
    expect(delays[0]).toBeGreaterThan(45_000);
    expect(delays[0]).toBeLessThan(101_000);
    expect(delays[1]).toBeGreaterThan(95_000);
    expect(delays[1]).toBeLessThan(201_000);
    expect(await pending(judgeRunId)).toHaveLength(3);
    expect(await runRow(judgeRunId)).toMatchObject({ status: 'COMPLETED', verdict: 'IE', attempt: 3 });
  });

  it('give the attempt back when a worker shuts down', async () => {
    const { judgeRunId } = await makeSubmission(db());
    for (let i = 0; i < 5; i++) {
      const lease = await claim(db(), judgeRunId);
      expect(lease.attempt).toBe(1);
      expect(await releaseRun(db(), lease)).toBe(true);
    }
    expect(await runRow(judgeRunId)).toMatchObject({ status: 'QUEUED', attempt: 0 });
  });

  it('are reaped once each by concurrent reapers, and only after the lease expired', async () => {
    const problem = await makePublished(db());
    const ids: string[] = [];
    for (let i = 0; i < 12; i++) ids.push((await makeSubmission(db(), problem)).judgeRunId);
    const leases = await Promise.all(ids.map((id) => claim(db(), id)));
    for (const id of ids.slice(0, 10)) await expireLease(db(), id);
    // The first has no attempts left.
    await db().judgeRun.update({ where: { id: ids[0] ?? '' }, data: { attempt: 3 } });

    const reaped = await Promise.all(
      [1, 2, 3].map(() => reapExpiredRuns(db(), { limit: 100, retryBaseMs: 1 })),
    );
    expect(reaped.flat().map((run) => run.judgeRunId).sort()).toEqual(ids.slice(0, 10).sort());
    const runs = await Promise.all(ids.map(runRow));
    expect(runs[0]).toMatchObject({ status: 'COMPLETED', verdict: 'IE' });
    for (const run of runs.slice(1, 10)) {
      expect(run).toMatchObject({ status: 'QUEUED', leaseToken: 2n, attempt: 1 });
    }
    for (const run of runs.slice(10)) expect(run.status).toBe('COMPILING');
    // The old owner is shut out at once, before anyone claims again.
    expect(await renewLease(db(), leases[1] as Lease, 1000)).toBe(false);
  });
});

describe('the current run of a submission', () => {
  const current = async (id: string) =>
    (await db().submission.findUniqueOrThrow({ where: { id } })).currentJudgeRunId;

  /** A submission with a finished or unfinished first run, plus `count` rejudges. */
  async function rejudged(first: 'AC' | 'WA' | null, count: number) {
    const made = await makeSubmission(db());
    if (first) await finish(made.judgeRunId, first);
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const run = await db().judgeRun.create({
        data: { submissionId: made.submissionId, runNumber: i + 2, problemVersionId: made.version.id },
      });
      ids.push(run.id);
    }
    return { ...made, ids };
  }

  it('stays until the rejudge finishes', async () => {
    const { submissionId, judgeRunId, ids } = await rejudged('AC', 1);
    const [next = ''] = ids;
    const lease = await claim(db(), next);
    await startJudging(db(), lease);
    expect(await current(submissionId)).toBe(judgeRunId);
    await completeRun(db(), lease, outcome());
    expect(await current(submissionId)).toBe(next);
  });

  it('never moves back to an older run that finishes late', async () => {
    const { submissionId, judgeRunId, ids } = await rejudged(null, 2);
    const [second = '', third = ''] = ids;
    await finish(third, 'AC');
    await finish(second, 'WA');
    await finish(judgeRunId, 'WA');
    expect(await current(submissionId)).toBe(third);
  });

  it('is not replaced by an IE, unless it is one', async () => {
    const { submissionId, judgeRunId, ids } = await rejudged('WA', 1);
    const [next = ''] = ids;
    await db().judgeRun.update({ where: { id: next }, data: { maxAttempts: 1 } });
    await retryRun(db(), await claim(db(), next), RETRY);
    expect((await runRow(next)).verdict).toBe('IE');
    expect(await current(submissionId)).toBe(judgeRunId);

    await db().judgeRun.update({ where: { id: judgeRunId }, data: { verdict: 'IE' } });
    const later = await db().judgeRun.create({
      data: {
        submissionId,
        runNumber: 3,
        maxAttempts: 1,
        problemVersionId: (await runRow(judgeRunId)).problemVersionId,
      },
    });
    await retryRun(db(), await claim(db(), later.id), RETRY);
    expect(await current(submissionId)).toBe(later.id);
  });

  it('is the newest when several rejudges finish at the same moment', async () => {
    for (let round = 0; round < 5; round++) {
      const { submissionId, ids } = await rejudged('AC', 4);
      const leases = await Promise.all(ids.map((id) => claim(db(), id)));
      await Promise.all(leases.map((lease) => startJudging(db(), lease)));
      await Promise.all(leases.map((lease) => completeRun(db(), lease, outcome())));
      expect(await current(submissionId)).toBe(ids.at(-1));
    }
  });
});

describe('lookups', () => {
  it('report leases of known runs only', async () => {
    const { judgeRunId } = await makeSubmission(db());
    const lease = await claim(db(), judgeRunId);
    const found = await findRunLeases(db(), [judgeRunId, randomUUID()]);
    expect([...found]).toEqual([[judgeRunId, { leaseToken: lease.leaseToken, active: true }]]);
  });

  it('load tests in order from the version being judged, not the one submitted against', async () => {
    const made = await makeSubmission(db());
    const version = await db().problemVersion.create({
      data: {
        problemId: made.problem.id,
        versionNumber: 2,
        title: 'T',
        statementMd: 'S',
        timeLimitMs: 2000,
        memoryLimitMb: 32,
        createdBy: made.user.id,
      },
    });
    await db().testCase.create({
      data: {
        problemVersionId: version.id,
        ordinal: 1,
        isSample: false,
        input: Buffer.from('new'),
        expectedOutput: Buffer.from('newer'),
      },
    });
    await db().problemVersion.update({
      where: { id: version.id },
      data: { state: 'PUBLISHED', publishedAt: new Date() },
    });
    await db().problem.update({
      where: { id: made.problem.id },
      data: { publishedVersionId: version.id },
    });
    const batch = await createRejudge(db(), { problemId: made.problem.id, requestedBy: made.user.id });
    if (batch.kind !== 'created') throw new Error(batch.kind);
    const run = await db().judgeRun.findFirstOrThrow({ where: { rejudgeBatchId: batch.batchId } });
    const input = await loadJudgeInput(db(), run.id);
    expect(input.limits).toEqual({ timeLimitMs: 2000, memoryLimitMb: 32 });
    expect(input.tests.map((test) => Buffer.from(test.input).toString())).toEqual(['new']);
  });
});
