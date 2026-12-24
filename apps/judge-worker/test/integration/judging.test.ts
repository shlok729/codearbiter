import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { until, type Process } from '../support/processes.ts';
import { SUM, sums, VERDICTS } from '../support/programs.ts';
import { containersOf, directoriesOf, Stack, type User } from '../support/stack.ts';

let stack: Stack;
let admin: User;
let user: User;
let worker: Process;
let problem: { id: string; versionId: string };

beforeAll(async () => {
  stack = await Stack.start();
  [admin, user] = await Promise.all([stack.user('ADMIN'), stack.user()]);
  problem = await stack.problem(admin, sums(3), { timeLimitMs: 500 });
  [worker] = await Promise.all([stack.worker('w', { WORKER_CONCURRENCY: '2' }), stack.publisher()]);
});
afterAll(() => stack.close());

describe('a submission', () => {
  it.each(VERDICTS)('gets $verdict from HTTP to the event stream, in one attempt', async ({ verdict, source }) => {
    const { submissionId, judgeRunId } = await user.submit(problem.id, source);
    const { views, ended, text } = await user.follow(submissionId);

    expect(ended).toBe(true);
    expect(views.at(-1)).toMatchObject({ status: 'COMPLETED', verdict, rejudgeInProgress: false });
    const order = ['QUEUED', 'COMPILING', 'JUDGING', 'COMPLETED'];
    const seen = views.map((view) => order.indexOf(view.status));
    expect(seen).toEqual([...seen].sort((a, b) => a - b));

    const outcomes =
      verdict === 'AC'
        ? ['AC', 'AC', 'AC']
        : verdict === 'CE'
          ? ['SKIPPED', 'SKIPPED', 'SKIPPED']
          : [verdict, 'SKIPPED', 'SKIPPED'];
    expect(views.at(-1)?.tests.map((test) => test.outcome)).toEqual(outcomes);

    const run = await stack.run(judgeRunId);
    expect(run).toMatchObject({
      attempt: 1,
      verdict,
      lockedBy: worker.id,
      processingLeaseUntil: null,
      effectiveTimeLimitMs: 500,
      sandboxRuntime: process.env['SANDBOX_RUNTIME'] || 'runc',
    });
    expect(run.sandboxImage).toMatch(/^sha256:/);
    expect(run.testResults.map((row) => row.outcome)).toEqual(outcomes);
    // One dispatch, so nothing was retried.
    expect(await stack.db.outboxEvent.count({ where: { judgeRunId } })).toBe(1);
    if (verdict === 'CE') expect(views.at(-1)?.compileOutput).toContain('undefined_name');
    // The program printed the hidden sums 14003 and 14005 only into the comparator.
    for (const hidden of ['2 7001', '7003', '3 7002', '7005']) expect(text).not.toContain(hidden);
    expect([...containersOf(judgeRunId), ...directoriesOf(judgeRunId)]).toEqual([]);
  });

  it.each([
    {
      language: 'JAVA',
      source: `import java.util.*; class Main { public static void main(String[] a) {
        var in = new Scanner(System.in); System.out.println(in.nextLong() + in.nextLong()); } }`,
      broken: 'class Main { int undefined_name = ; }',
      limits: { effectiveTimeLimitMs: 800, effectiveMemoryLimitMb: 224 },
    },
    {
      language: 'PYTHON',
      source: 'print(sum(map(int, input().split())))',
      broken: 'undefined_name = = 1',
      limits: { effectiveTimeLimitMs: 550, effectiveMemoryLimitMb: 64 },
    },
  ])('is judged in $language, and stores the limits it really had', async ({ language, source, broken, limits }) => {
    const { judgeRunId } = await user.submit(problem.id, source, language);
    const run = await stack.finished(judgeRunId);
    expect(run).toMatchObject({ verdict: 'AC', attempt: 1, ...limits });
    expect(run.sandboxImage).toMatch(/^sha256:/);

    const failed = await stack.finished((await user.submit(problem.id, broken, language)).judgeRunId);
    expect(failed).toMatchObject({ verdict: 'CE', attempt: 1 });
    expect(failed.compileOutput).toContain('undefined_name');
  });

  it('keeps program output for sample tests only', async () => {
    const { submissionId, judgeRunId } = await user.submit(problem.id, SUM);
    const { views } = await user.follow(submissionId);
    expect(views.at(-1)?.tests.map((test) => test.stdoutExcerpt)).toEqual(['7001\n', undefined, undefined]);
    const { testResults } = await stack.run(judgeRunId);
    expect(testResults.map((row) => row.stdoutExcerpt !== null)).toEqual([true, false, false]);
  });

  it('never puts source, test data or program output in the logs', async () => {
    const marker = 'secret_marker_in_source';
    const source = SUM.replace('int main', `int ${marker}; int main`);
    const { judgeRunId } = await user.submit(problem.id, source);
    await stack.finished(judgeRunId);
    const logs = stack.processes.map((one) => one.output).join('');
    expect(logs).toContain(judgeRunId);
    for (const secret of [marker, '7001', '7003', '7005']) {
      expect(logs.replaceAll(/"(time|pid|responseTime)":\d+/g, '')).not.toMatch(
        new RegExp(`(?<![0-9a-f-])${secret}(?![0-9a-f-])`),
      );
    }
  });
});

describe('a rejudge', () => {
  it('uses the new version and keeps the old verdict visible until it is done', async () => {
    const wrongTests = sums(2).map((test) => ({ ...test, expectedOutput: '0\n' }));
    const { id } = await stack.problem(admin, wrongTests);
    const { submissionId, judgeRunId } = await user.submit(id, SUM);
    expect((await stack.finished(judgeRunId)).verdict).toBe('WA');

    const fixed = await stack.problem(admin, sums(2), { id });
    const reply = await admin.request('POST', `/admin/problems/${id}/rejudge`);
    expect(reply.status).toBe(202);
    const batch = (await reply.json()) as { id: string; total: number };
    expect(batch.total).toBe(1);

    const { views, ended } = await user.follow(submissionId);
    expect(ended).toBe(true);
    // The old verdict is replaced in one step, never by an unfinished run.
    expect(views.map((view) => `${view.status} ${view.verdict ?? ''}`)).toEqual([
      'COMPLETED WA',
      'COMPLETED AC',
    ]);
    const progress = await admin.request('GET', `/admin/rejudges/${batch.id}`);
    expect(await progress.json()).toMatchObject({ total: 1, completed: 1, verdicts: { AC: 1 } });

    const runs = await stack.db.judgeRun.findMany({
      where: { submissionId },
      orderBy: { runNumber: 'asc' },
    });
    expect(runs.map((run) => [run.verdict, run.attempt])).toEqual([['WA', 1], ['AC', 1]]);
    expect(runs[1]?.problemVersionId).toBe(fixed.versionId);
  });
});

describe('the status page', () => {
  it('lists the running worker and publisher', async () => {
    const status = await until('both heartbeats', async () => {
      const reply = await admin.request('GET', '/admin/status');
      const body = (await reply.json()) as { workers: unknown[]; publishers: unknown[] };
      return body.workers.length > 0 && body.publishers.length > 0 ? body : null;
    });
    expect(status).toMatchObject({
      redis: 'up',
      workers: [{ id: worker.id, concurrency: 2 }],
      publishers: [{ id: 'publisher' }],
    });
  });
});
