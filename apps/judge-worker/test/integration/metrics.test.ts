import { freePort } from '@codearbiter/database/testing';
import { execFileSync } from 'node:child_process';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scrape, until } from '../support/processes.ts';
import { SUM, sums, WRONG } from '../support/programs.ts';
import { Stack, type User } from '../support/stack.ts';

let stack: Stack;
let user: User;
let ports: { worker: string; publisher: string };

beforeAll(async () => {
  stack = await Stack.start();
  user = await stack.user();
  ports = { worker: String(await freePort()), publisher: String(await freePort()) };
  await Promise.all([
    stack.worker('w', { HEALTH_PORT: ports.worker, WORKER_CONCURRENCY: '2' }),
    stack.publisher('p', { HEALTH_PORT: ports.publisher }),
  ]);
});
afterAll(() => stack.close());

describe('judge metrics', () => {
  it('start at zero, so that Prometheus sees the first event', async () => {
    const [worker, publisher] = [await scrape(ports.worker), await scrape(ports.publisher)];
    for (const series of [
      'verdicts_total{language="JAVA",trigger="rejudge",verdict="IE"}',
      'time_to_verdict_seconds_count{language="CPP20",trigger="submission"}',
      'queue_wait_seconds_count{language="CPP20",trigger="submission"}',
      'sandbox_start_seconds_count{stage="run"}',
      'sandbox_execute_seconds_count{stage="run",language="PYTHON"}',
      'infrastructure_failures_total{source="worker",outcome="requeued"}',
    ]) {
      expect(worker.get(`codearbiter_${series}`), series).toBe(0);
    }
    expect(
      publisher.get('codearbiter_infrastructure_failures_total{source="reaper",outcome="failed"}'),
    ).toBe(0);
  });

  it('follow runs from the queue to the verdict', async () => {
    const { id } = await stack.problem(user, sums(2));
    const submitted = [await user.submit(id, SUM), await user.submit(id, WRONG)];
    const runs = [];
    for (const { judgeRunId } of submitted) runs.push(await stack.finished(judgeRunId));
    await until('both runs to be counted', async () =>
      (await scrape(ports.worker)).get('codearbiter_active_runs') === 0,
    );

    const worker = await scrape(ports.worker);
    const one = 'language="CPP20",trigger="submission"';
    expect(worker.get(`codearbiter_verdicts_total{language="CPP20",trigger="submission",verdict="AC"}`)).toBe(1);
    expect(worker.get(`codearbiter_verdicts_total{language="CPP20",trigger="submission",verdict="WA"}`)).toBe(1);
    expect(worker.get(`codearbiter_time_to_verdict_seconds_count{${one}}`)).toBe(2);
    expect(worker.get(`codearbiter_queue_wait_seconds_count{${one}}`)).toBe(2);
    // Two compilations, then two tests for AC and one for WA.
    expect(worker.get('codearbiter_sandbox_start_seconds_count{stage="compile"}')).toBe(2);
    expect(worker.get('codearbiter_sandbox_execute_seconds_count{stage="run",language="CPP20"}')).toBe(3);
    expect(worker.get('codearbiter_worker_capacity')).toBe(2);
    expect(worker.get('codearbiter_fenced_writes_total')).toBe(0);

    // The worker's clock agrees with the database.
    const stored = runs.reduce(
      (sum, run) => sum + ((run.completedAt?.getTime() ?? 0) - run.createdAt.getTime()) / 1000,
      0,
    );
    const measured = worker.get(`codearbiter_time_to_verdict_seconds_sum{${one}}`) ?? 0;
    expect(Math.abs(measured - stored)).toBeLessThan(0.25);
  });

  it('count a run that ends in IE', async () => {
    const { id } = await stack.problem(user, sums(1));
    const { submissionId, judgeRunId: first } = await user.submit(id, SUM);
    const { problemVersionId } = await stack.finished(first);
    // A second run, abandoned in its last attempt. It has no job, so no worker can take it.
    const { id: judgeRunId } = await stack.db.judgeRun.create({
      data: {
        submissionId,
        problemVersionId,
        runNumber: 2,
        status: 'JUDGING',
        attempt: 3,
        processingLeaseUntil: new Date(0),
      },
    });
    expect((await stack.finished(judgeRunId)).verdict).toBe('IE');
    const publisher = await scrape(ports.publisher);
    expect(publisher.get('codearbiter_reaped_leases_total')).toBe(1);
    expect(
      publisher.get('codearbiter_infrastructure_failures_total{source="reaper",outcome="failed"}'),
    ).toBe(1);
    expect(
      publisher.get('codearbiter_verdicts_total{language="CPP20",trigger="submission",verdict="IE"}'),
    ).toBe(1);
  });

  it('show the backlog, and no old numbers while it cannot be read', async () => {
    const healthy = await scrape(ports.publisher);
    expect(healthy.get('codearbiter_backlog_readable')).toBe(1);
    expect(healthy.get('codearbiter_outbox_events{status="pending"}')).toBe(0);
    expect(healthy.get('codearbiter_outbox_oldest_due_seconds')).toBe(0);
    expect(healthy.get('codearbiter_unfinished_runs{status="QUEUED"}')).toBe(0);
    execFileSync('docker', ['stop', stack.redis.id], { stdio: 'ignore' });
    const down = await scrape(ports.publisher);
    expect(down.get('codearbiter_backlog_readable')).toBe(0);
    expect([...down.keys()].filter((name) => name.startsWith('codearbiter_outbox'))).toEqual([]);
    execFileSync('docker', ['start', stack.redis.id], { stdio: 'ignore' });
    await until('Redis to return', async () =>
      (await scrape(ports.publisher)).get('codearbiter_backlog_readable') === 1,
    );
  });
});
