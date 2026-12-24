import { randomUUID } from 'node:crypto';
import { startRedis, type TestRedis } from '@codearbiter/database/testing';
import { PUBLISHER_HEARTBEATS, WORKER_HEARTBEATS } from '@codearbiter/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  publishProblem,
  redisReady,
  signUp,
  startApi,
  submit,
  type Account,
  type Api,
} from '../support/api.ts';

let redis: TestRedis;
let api: Api;
let admin: Account;
beforeAll(async () => {
  redis = await startRedis();
  api = await startApi({ REDIS_URL: redis.url });
  admin = await signUp(api, 'ADMIN');
  await redisReady(api);
});
afterAll(async () => {
  await api.close();
  await redis.stop();
});

const finish = (judgeRunId: string, verdict: 'AC' | 'WA') =>
  api.db.judgeRun.update({ where: { id: judgeRunId }, data: { status: 'COMPLETED', verdict } });

describe('rejudging', () => {
  it('queues every submission to the problem against its published version', async () => {
    const problem = await publishProblem(admin);
    const other = await publishProblem(admin);
    const user = await signUp(api);
    const first = (await submit(user, problem.id)).body;
    const second = (await submit(admin, problem.id)).body;
    await submit(user, other.id);
    await finish(first.judgeRunId, 'WA');
    await finish(second.judgeRunId, 'AC');

    const draft = await admin.post(`/api/v1/admin/problems/${problem.id}/versions`);
    await admin.post(`/api/v1/admin/versions/${draft.body.id}/publish`);
    const reply = await admin.post(`/api/v1/admin/problems/${problem.id}/rejudge`);
    expect(reply.status).toBe(202);
    expect(reply.body).toMatchObject({
      problemId: problem.id,
      targetVersionId: draft.body.id,
      total: 2,
      completed: 0,
      verdicts: {},
    });

    // Users still see the old verdict, and that a new one is coming.
    expect((await user.get(`/api/v1/submissions/${first.submissionId}`)).body).toMatchObject({
      status: 'COMPLETED',
      verdict: 'WA',
      rejudgeInProgress: true,
    });
    const runs = await api.db.judgeRun.findMany({ where: { rejudgeBatchId: reply.body.id } });
    await finish(runs[0]?.id ?? '', 'AC');
    const progress = await admin.get(`/api/v1/admin/rejudges/${reply.body.id}`);
    expect(progress.body).toMatchObject({ total: 2, completed: 1, verdicts: { AC: 1 } });

    // Repeating it adds only what is not already waiting.
    const again = await admin.post(`/api/v1/admin/problems/${problem.id}/rejudge`);
    expect(again.body.total).toBe(1);
  });

  it('needs a published version, an admin and the right origin', async () => {
    const problem = await publishProblem(admin);
    const path = `/api/v1/admin/problems/${problem.id}/rejudge`;
    expect((await (await signUp(api)).post(path)).status).toBe(403);
    expect((await admin.post(path, { origin: 'https://evil.example' })).status).toBe(403);
    await admin.post(`/api/v1/admin/problems/${problem.id}/unpublish`);
    const reply = await admin.post(path);
    expect([reply.status, reply.body.error.code]).toEqual([409, 'CONFLICT']);
    expect(await api.db.rejudgeBatch.count({ where: { problemId: problem.id } })).toBe(0);
  });
});

describe('the status page', () => {
  it('counts unfinished runs and waiting events, and lists live processes', async () => {
    const before = (await admin.get('/api/v1/admin/status')).body;
    expect(before).toMatchObject({ redis: 'up', workers: [], publishers: [] });
    await submit(admin, (await publishProblem(admin)).id);
    const now = new Date().toISOString();
    const worker = { id: 'w1', startedAt: now, seenAt: now, concurrency: 2, activeRuns: 1 };
    const publisher = { id: 'p1', startedAt: now, seenAt: now, queue: { waiting: 3, active: 1 } };
    await api.redis?.hset(WORKER_HEARTBEATS, 'w1', JSON.stringify(worker));
    await api.redis?.hset(PUBLISHER_HEARTBEATS, 'p1', JSON.stringify(publisher));

    const { body } = await admin.get('/api/v1/admin/status');
    expect(body.runs.QUEUED - before.runs.QUEUED).toBe(1);
    expect(body.outbox.pending - before.outbox.pending).toBe(1);
    expect(body.outbox.oldestDueSeconds).toBeGreaterThan(0);
    expect(body).toMatchObject({ workers: [worker], publishers: [publisher] });
  });

  it('still answers without Redis', async () => {
    const alone = await startApi();
    const reply = await (await signUp(alone, 'ADMIN')).get('/api/v1/admin/status');
    expect(reply.body).toMatchObject({
      redis: 'not_configured',
      workers: null,
      publishers: null,
      outbox: { pending: 0, oldestDueSeconds: null },
    });
    await alone.close();
  });

  it('is for admins only', async () => {
    expect((await (await signUp(api)).get('/api/v1/admin/status')).status).toBe(403);
    expect((await admin.get(`/api/v1/admin/rejudges/${randomUUID()}`)).status).toBe(404);
  });
});
