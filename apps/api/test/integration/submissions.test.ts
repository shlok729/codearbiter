import { randomUUID } from 'node:crypto';
import { MAX_SOURCE_BYTES } from '@codearbiter/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  publishProblem,
  signUp,
  startApi,
  submit,
  type Account,
  type Api,
  type Problem,
} from '../support/api.ts';

let api: Api;
let admin: Account;
let problem: Problem;
beforeAll(async () => {
  api = await startApi();
  admin = await signUp(api, 'ADMIN');
  problem = await publishProblem(admin);
});
afterAll(() => api.close());

describe('POST /submissions', () => {
  it('returns 202 and stores the submission, run and outbox event', async () => {
    const user = await signUp(api);
    const reply = await submit(user, problem.id);
    expect(reply.status).toBe(202);
    expect(reply.headers.get('idempotent-replay')).toBeNull();
    expect(reply.body).toMatchObject({ status: 'QUEUED' });

    const { submissionId, judgeRunId } = reply.body;
    const stored = await api.db.submission.findUniqueOrThrow({
      where: { id: submissionId },
      include: { judgeRuns: { include: { outboxEvents: true } } },
    });
    expect(stored).toMatchObject({ userId: user.userId, problemVersionId: problem.versionId });
    expect(stored.currentJudgeRunId).toBe(judgeRunId);
    expect(stored.judgeRuns[0]?.outboxEvents).toHaveLength(1);
    const logged = api.logs.find((line) => line.includes(judgeRunId)) ?? '';
    expect(logged).toContain(submissionId);
    // Every line of a request carries its ID, the one the client was given.
    const requestId = reply.headers.get('x-request-id');
    const lines = api.logs.map((line) => JSON.parse(line) as Record<string, unknown>);
    const ofRequest = lines.filter((line) => line['requestId'] === requestId);
    expect(ofRequest.map((line) => line['msg'])).toEqual(['submission', 'request completed']);
    expect(api.logs.join('')).not.toContain('int main');
  });

  it('replays the same key and body, and rejects a different body', async () => {
    const user = await signUp(api);
    const key = randomUUID();
    const first = await submit(user, problem.id, { key });
    const again = await submit(user, problem.id, { key });
    expect([again.status, again.headers.get('idempotent-replay')]).toEqual([202, 'true']);
    expect(again.body).toEqual(first.body);

    const different = await submit(user, problem.id, { key, sourceCode: 'other' });
    expect([different.status, different.body.error.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    expect(await api.db.submission.count({ where: { userId: user.userId } })).toBe(1);
  });

  it('creates one submission for concurrent requests with one key', async () => {
    const user = await signUp(api);
    const key = randomUUID();
    const replies = await Promise.all(
      Array.from({ length: 20 }, () => submit(user, problem.id, { key })),
    );
    expect(new Set(replies.map((r) => r.status))).toEqual(new Set([202]));
    expect(new Set(replies.map((r) => r.body.submissionId)).size).toBe(1);
    expect(replies.filter((r) => r.headers.get('idempotent-replay') === null)).toHaveLength(1);
    expect(
      await api.db.outboxEvent.count({
        where: { judgeRun: { submission: { userId: user.userId } } },
      }),
    ).toBe(1);
  });

  it.each(['CPP20', 'JAVA', 'PYTHON'])('accepts %s', async (language) => {
    const user = await signUp(api);
    const reply = await user.post('/api/v1/submissions', {
      body: { problemId: problem.id, language, sourceCode: 'x' },
      headers: { 'Idempotency-Key': randomUUID() },
    });
    expect(reply.status).toBe(202);
  });

  it('validates the key, the body, the size and the language', async () => {
    const user = await signUp(api);
    const body = { problemId: problem.id, language: 'CPP20', sourceCode: 'x' };
    const post = (extra: object, key: string | null = randomUUID()) =>
      user.post('/api/v1/submissions', {
        body: { ...body, ...extra },
        headers: key === null ? {} : { 'Idempotency-Key': key },
      });
    const outcome = async (extra: object, key?: string | null) => {
      const reply = await post(extra, key);
      return [reply.status, reply.body.error?.code];
    };

    expect(await outcome({}, null)).toEqual([400, 'VALIDATION_FAILED']);
    expect(await outcome({}, 'has space')).toEqual([400, 'VALIDATION_FAILED']);
    expect(await outcome({ sourceCode: '' })).toEqual([400, 'VALIDATION_FAILED']);
    expect(await outcome({ sourceCode: 'a\0b' })).toEqual([400, 'VALIDATION_FAILED']);
    expect(await outcome({ sourceCode: '\ud800' })).toEqual([400, 'VALIDATION_FAILED']);
    // The client cannot choose a version.
    expect(await outcome({ problemVersionId: problem.versionId })).toEqual([
      400,
      'VALIDATION_FAILED',
    ]);
    expect(await outcome({ language: 'RUBY' })).toEqual([400, 'VALIDATION_FAILED']);
    expect(await outcome({ problemId: randomUUID() })).toEqual([404, 'NOT_FOUND']);
    // The limit counts UTF-8 bytes, not characters.
    const half = MAX_SOURCE_BYTES / 2;
    expect(await outcome({ sourceCode: 'é'.repeat(half + 1) })).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    expect(await outcome({ sourceCode: 'a'.repeat(MAX_SOURCE_BYTES + 1) })).toEqual([
      413,
      'PAYLOAD_TOO_LARGE',
    ]);
    expect(await outcome({ sourceCode: 'a'.repeat(600_000) })).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    expect(await api.db.submission.count({ where: { userId: user.userId } })).toBe(0);
    expect((await post({ sourceCode: 'é'.repeat(half) })).status).toBe(202);

    expect((await submit(api.client(), problem.id)).status).toBe(401);
  });
});

describe('reading submissions', () => {
  it('shows a submission to its owner and admins, and 404 to everyone else', async () => {
    const owner = await signUp(api);
    const other = await signUp(api);
    const { submissionId } = (await submit(owner, problem.id)).body;
    const path = `/api/v1/submissions/${submissionId}`;

    const view = await owner.get(path);
    expect(view.body).toMatchObject({
      id: submissionId,
      problem: { id: problem.id, slug: problem.slug, title: 'A sum' },
      sourceCode: 'int main() {}',
      status: 'QUEUED',
      verdict: null,
      timeMs: null,
      rejudgeInProgress: false,
      tests: [],
    });
    expect((await admin.get(path)).body.sourceCode).toBe('int main() {}');
    expect((await api.client().get(path)).status).toBe(401);

    const denied = await other.get(path);
    const absent = await other.get(`/api/v1/submissions/${randomUUID()}`);
    const strip = ({ error }: { error: { requestId?: string } }) => ({
      ...error,
      requestId: undefined,
    });
    expect([denied.status, absent.status]).toEqual([404, 404]);
    expect(strip(denied.body)).toEqual(strip(absent.body));
    expect((await other.get('/api/v1/me/submissions')).body).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it('pages through a user’s history, newest first, even with equal times', async () => {
    const user = await signUp(api);
    const second = await publishProblem(admin);
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      ids.push((await submit(user, i === 0 ? second.id : problem.id)).body.submissionId);
    }

    const readAll = async (query: string) => {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const after: string = cursor === null ? '' : `&cursor=${cursor}`;
        const reply = await user.get(`/api/v1/me/submissions?limit=2${query}${after}`);
        expect(reply.status).toBe(200);
        expect(reply.body.items.length).toBeLessThanOrEqual(2);
        for (const item of reply.body.items) {
          expect(item).not.toHaveProperty('sourceCode');
          seen.push(item.id);
        }
        cursor = reply.body.nextCursor;
      } while (cursor !== null);
      return seen;
    };

    expect(await readAll('')).toEqual([...ids].reverse());
    expect(await readAll(`&problemId=${second.id}`)).toEqual([ids[0]]);

    await api.db.submission.updateMany({
      where: { userId: user.userId },
      data: { createdAt: new Date('2026-01-01T00:00:00Z') },
    });
    expect((await readAll('')).sort()).toEqual([...ids].sort());

    for (const query of ['cursor=junk', 'limit=0', 'limit=1000', 'extra=1']) {
      expect((await user.get(`/api/v1/me/submissions?${query}`)).status).toBe(400);
    }
  });

  // M3 writes results. These rows stand in for a worker.
  it('shows results without hidden output, and keeps them during a rejudge', async () => {
    const user = await signUp(api);
    const three = await publishProblem(admin, [
      { isSample: true, input: '1', expectedOutput: '1' },
      { isSample: false, input: '2', expectedOutput: '2' },
      { isSample: false, input: '3', expectedOutput: '3' },
    ]);
    const { submissionId, judgeRunId } = (await submit(user, three.id)).body;
    await api.db.judgeRun.update({
      where: { id: judgeRunId },
      data: {
        status: 'COMPLETED',
        verdict: 'WA',
        maxTimeMs: 12,
        maxMemoryKb: 4096,
        sandboxImage: 'internal-image',
      },
    });
    const tests = await api.db.testCase.findMany({
      where: { problemVersionId: three.versionId },
      orderBy: { ordinal: 'asc' },
    });
    const outcomes = ['AC', 'WA', 'SKIPPED'] as const;
    await api.db.submissionTestResult.createMany({
      data: tests.map((test, index) => ({
        judgeRunId,
        testCaseId: test.id,
        outcome: outcomes[index] ?? 'SKIPPED',
        ...(index < 2 ? { timeMs: 10, memoryKb: 4096 } : {}),
        // A worker must never store output for hidden tests. If one did, the
        // API still must not show it.
        stdoutExcerpt: Buffer.from(index === 0 ? 'visible-stdout' : 'leaked-stdout'),
      })),
    });
    const path = `/api/v1/submissions/${submissionId}`;
    const view = await user.get(path);
    expect(view.body).toMatchObject({ status: 'COMPLETED', verdict: 'WA', timeMs: 12 });
    expect(view.body.tests).toEqual([
      {
        ordinal: 1,
        sample: true,
        outcome: 'AC',
        timeMs: 10,
        memoryKb: 4096,
        stdoutExcerpt: 'visible-stdout',
      },
      { ordinal: 2, sample: false, outcome: 'WA', timeMs: 10, memoryKb: 4096 },
      { ordinal: 3, sample: false, outcome: 'SKIPPED' },
    ]);
    for (const reply of [view, await admin.get(path)]) {
      expect(reply.text).not.toContain('leaked-stdout');
      expect(reply.text).not.toContain('internal-image');
    }

    await api.db.judgeRun.create({
      data: { submissionId, runNumber: 2, problemVersionId: three.versionId },
    });
    expect((await user.get(path)).body).toMatchObject({
      verdict: 'WA',
      rejudgeInProgress: true,
    });
  });
});

describe('public problem pages', () => {
  it('show sample tests and nothing about hidden ones', async () => {
    const reply = await api.client().get(`/api/v1/problems/${problem.slug}`);
    expect(reply.body).toEqual({
      id: problem.id,
      slug: problem.slug,
      title: 'A sum',
      statementMd: 'Add them.',
      timeLimitMs: 1000,
      memoryLimitMb: 256,
      languages: ['CPP20', 'JAVA', 'PYTHON'],
      samples: [{ ordinal: 1, input: '1 2\n', expectedOutput: '3\n' }],
    });
  });
});
