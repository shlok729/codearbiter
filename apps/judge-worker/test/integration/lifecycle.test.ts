import { freePort } from '@codearbiter/database/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { until } from '../support/processes.ts';
import { SLOW, SUM, sums } from '../support/programs.ts';
import { containersOf, Stack, type User } from '../support/stack.ts';

let stack: Stack;
let admin: User;
let user: User;

beforeAll(async () => {
  stack = await Stack.start();
  [admin, user] = await Promise.all([stack.user('ADMIN'), stack.user()]);
  await stack.publisher();
});
afterAll(() => stack.close());

describe('stopping a worker', () => {
  it('lets a run finish within the grace period', async () => {
    const { id } = await stack.problem(user, sums(2));
    const worker = await stack.worker('drain');
    const { judgeRunId } = await user.submit(id, SLOW);
    await until('judging', async () => (await stack.run(judgeRunId)).status === 'JUDGING');
    expect(await worker.stop()).toBe(0);
    expect(await stack.run(judgeRunId)).toMatchObject({ verdict: 'AC', attempt: 1, lockedBy: worker.id });
  });

  it('gives an unfinished run back at once, without using an attempt', async () => {
    const { id } = await stack.problem(user, sums(8));
    const worker = await stack.worker('release', { SHUTDOWN_GRACE_MS: '100', LEASE_MS: '60000' });
    const { judgeRunId } = await user.submit(id, SLOW);
    await until('a running program', () => containersOf(judgeRunId, 'run').length > 0);
    expect(await worker.stop()).toBe(0);
    expect(worker.logged('shutting down, run released', judgeRunId)).toHaveLength(1);
    expect(containersOf(judgeRunId)).toEqual([]);
    expect(await stack.run(judgeRunId)).toMatchObject({ status: 'QUEUED', attempt: 0, testResults: [] });

    const next = await stack.worker('next');
    expect(await stack.finished(judgeRunId)).toMatchObject({ verdict: 'AC', attempt: 1, lockedBy: next.id });
    await next.stop();
  });
});

describe('a large rejudge', () => {
  it('does not hold up a new submission', async () => {
    const { id } = await stack.problem(user, sums(1));
    const earlier = await Promise.all(Array.from({ length: 40 }, () => user.submit(id, SUM)));
    await stack.db.judgeRun.updateMany({
      where: { id: { in: earlier.map((one) => one.judgeRunId) } },
      data: { status: 'COMPLETED', verdict: 'WA' },
    });
    const reply = await admin.request('POST', `/admin/problems/${id}/rejudge`);
    const batch = (await reply.json()) as { id: string; total: number };
    expect(batch.total).toBe(40);
    await until('the rejudge to be queued', async () =>
      (await stack.db.outboxEvent.count({ where: { status: { not: 'PUBLISHED' } } })) === 0,
    );

    const worker = await stack.worker('busy');
    await until('the rejudge to start', async () =>
      (await stack.db.judgeRun.count({ where: { rejudgeBatchId: batch.id, status: 'COMPLETED' } })) >= 1,
    );
    const { judgeRunId } = await user.submit(id, SUM);
    expect((await stack.finished(judgeRunId)).verdict).toBe('AC');
    const done = await stack.db.judgeRun.count({
      where: { rejudgeBatchId: batch.id, status: 'COMPLETED' },
    });
    expect(done).toBeLessThan(10);
    await worker.stop();
  });
});

describe('starting a worker', () => {
  it('is refused in production without gVisor', async () => {
    for (const SANDBOX_RUNTIME of ['', 'runc']) {
      await expect(stack.worker('open', { NODE_ENV: 'production', SANDBOX_RUNTIME })).rejects.toThrow(
        'must be runsc when NODE_ENV is production',
      );
    }
    await expect(stack.worker('typo', { SANDBOX_RUNTIME: 'gvisor' })).rejects.toThrow(
      'Invalid runner configuration',
    );
  });

  it('is refused in production when an image is missing', async () => {
    const env = { NODE_ENV: 'production', SANDBOX_RUNTIME: 'runsc' };
    await expect(
      stack.worker('bare', { ...env, SANDBOX_IMAGE_JAVA: 'codearbiter/does-not-exist:none' }),
    ).rejects.toThrow('no sandbox image for JAVA');
  });

  it('is refused when a sandbox does not work', async () => {
    // An image without a supervisor.
    await expect(
      stack.worker('broken', { SANDBOX_IMAGE_PYTHON: 'postgres:18-alpine' }),
    ).rejects.toThrow('PYTHON sandbox');
  });

  it('succeeds in production with gVisor, and records it', async () => {
    const worker = await stack.worker('safe', { NODE_ENV: 'production', SANDBOX_RUNTIME: 'runsc' });
    const { id } = await stack.problem(user, sums(1));
    const { judgeRunId } = await user.submit(id, SUM);
    expect(await stack.finished(judgeRunId)).toMatchObject({ verdict: 'AC', sandboxRuntime: 'runsc' });
    await worker.stop();
  });
});

describe('health', () => {
  it('is served on the configured port', async () => {
    const [workerPort, publisherPort] = [await freePort(), await freePort()];
    const [worker, publisher] = await Promise.all([
      stack.worker('health', { HEALTH_PORT: String(workerPort) }),
      stack.publisher('health', { HEALTH_PORT: String(publisherPort) }),
    ]);
    const health = async (port: number) => (await fetch(`http://127.0.0.1:${port}/healthz`)).json();
    // Not necessarily idle: runs left queued by the rejudge test above may be claimed at once.
    expect(await health(workerPort)).toMatchObject({
      status: 'ok',
      id: worker.id,
      activeRuns: expect.any(Number) as number,
    });
    expect(await health(publisherPort)).toMatchObject({ status: 'ok', id: 'health' });
    expect([await worker.stop(), await publisher.stop()]).toEqual([0, 0]);
  });

  it('stops a process from starting when its port is taken', async () => {
    const port = String(await freePort());
    const first = await stack.publisher('first', { HEALTH_PORT: port });
    await expect(stack.worker('second', { HEALTH_PORT: port })).rejects.toThrow('EADDRINUSE');
    await first.stop();
  });
});
