import { execFileSync } from 'node:child_process';
import { startPostgres, type TestPostgres } from '@codearbiter/database/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { until, type Process } from '../support/processes.ts';
import { SLOW, sums } from '../support/programs.ts';
import { containersOf, directoriesOf, Stack } from '../support/stack.ts';

// A server of its own, because freezing the shared one would stop other tests.
let postgres: TestPostgres;
let stack: Stack;
let worker: Process;
beforeAll(async () => {
  postgres = await startPostgres();
  stack = await Stack.start(postgres.createDatabase());
  [worker] = await Promise.all([stack.worker('only'), stack.publisher()]);
});
afterAll(async () => {
  await stack.close();
  await postgres.stop();
});

const docker = (...args: string[]) => execFileSync('docker', args, { stdio: 'pipe' });

describe('PostgreSQL', () => {
  it('stops answering for longer than a lease: the worker aborts, then the run is judged again', async () => {
    const user = await stack.user();
    const { id } = await stack.problem(user, sums(4));
    const { judgeRunId } = await user.submit(id, SLOW);
    await until('a running program', () => containersOf(judgeRunId, 'run').length > 0);

    docker('pause', postgres.id);
    try {
      // Without a renewal the worker must assume that someone else took over.
      await until('the container to be removed', () => containersOf(judgeRunId).length === 0, 15_000);
      await new Promise((resolve) => setTimeout(resolve, 4000));
      expect(containersOf(judgeRunId)).toEqual([]);
    } finally {
      docker('unpause', postgres.id);
    }

    const run = await stack.finished(judgeRunId);
    expect(run).toMatchObject({ verdict: 'AC', attempt: 2 });
    expect(run.testResults.map((row) => row.outcome)).toEqual(['AC', 'AC', 'AC', 'AC']);
    expect(worker.logged('lease lost, run abandoned', judgeRunId)).toHaveLength(1);
    expect(worker.running).toBe(true);
    await until('the job directory to be removed', () => directoriesOf(judgeRunId).length === 0);
  });

  it('drops every connection: the run still gets one clean verdict', async () => {
    const user = await stack.user();
    const { id } = await stack.problem(user, sums(4));
    const { judgeRunId } = await user.submit(id, SLOW);
    await until('a running program', () => containersOf(judgeRunId, 'run').length > 0);
    docker(
      'exec', postgres.id, 'psql', '-U', 'postgres', '-c',
      'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = \'client backend\'',
    );
    // This test's own connections were dropped too. Let its pool notice.
    await new Promise((resolve) => setTimeout(resolve, 200));
    const run = await stack.finished(judgeRunId);
    expect(run.verdict).toBe('AC');
    expect(run.testResults).toHaveLength(4);
    for (const one of stack.processes) expect(one.running).toBe(true);
  });
});
