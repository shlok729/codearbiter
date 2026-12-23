import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { until } from '../support/processes.ts';
import { SLOW, sums } from '../support/programs.ts';
import { containersOf, Stack } from '../support/stack.ts';

let stack: Stack;
beforeAll(async () => {
  stack = await Stack.start();
});
afterAll(() => stack.close());

it('releases its run and exits when stopped during a Redis outage', async () => {
  const user = await stack.user();
  const { id } = await stack.problem(user, sums(8));
  const [worker, publisher] = await Promise.all([
    stack.worker('outage', { SHUTDOWN_GRACE_MS: '100', LEASE_MS: '60000' }),
    stack.publisher(),
  ]);
  const { judgeRunId } = await user.submit(id, SLOW);
  await until('a running program', () => containersOf(judgeRunId, 'run').length > 0);
  execFileSync('docker', ['stop', '--time=1', stack.redis.id], { stdio: 'pipe' });

  const started = Date.now();
  const codes = await Promise.all([worker.stop(), publisher.stop()]);
  const elapsed = Date.now() - started;
  expect(await stack.run(judgeRunId)).toMatchObject({ status: 'QUEUED', attempt: 0 });
  expect(containersOf(judgeRunId)).toEqual([]);
  expect(codes).toEqual([0, 0]);
  expect(elapsed).toBeLessThan(8000);
});
