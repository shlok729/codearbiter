// What a user sees of their own work: the status of each problem and the
// filters of the submission history.
import { randomUUID } from 'node:crypto';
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

type Verdict = 'AC' | 'WA' | 'CE';

/** Submits, then records a verdict as a worker would. Returns the submission ID. */
async function judged(
  user: Account,
  target: Problem,
  verdict: Verdict,
  language = 'CPP20',
): Promise<string> {
  const reply = await submit(user, target.id, { language });
  expect(reply.status).toBe(202);
  await api.db.judgeRun.update({
    where: { id: reply.body.judgeRunId },
    data: { status: 'COMPLETED', verdict },
  });
  return reply.body.submissionId;
}

/** `userStatus` on the problem page and in the list, which must agree. */
async function statusOf(client: ReturnType<Api['client']>, target: Problem) {
  const detail = await client.get(`/api/v1/problems/${target.slug}`);
  const list = await client.get('/api/v1/problems?limit=100');
  expect([detail.status, list.status]).toEqual([200, 200]);
  const listed = list.body.items.find((one: { id: string }) => one.id === target.id);
  expect(listed.userStatus).toBe(detail.body.userStatus);
  expect('userStatus' in listed).toBe('userStatus' in detail.body);
  return 'userStatus' in detail.body ? (detail.body.userStatus as string | null) : 'absent';
}

describe('problem status', () => {
  it('is left out for visitors, and for a session that has ended', async () => {
    const visitor = api.client();
    expect(await statusOf(visitor, problem)).toBe('absent');
    visitor.cookie = 'codearbiter_session=not-a-session';
    expect(await statusOf(visitor, problem)).toBe('absent');

    const user = await signUp(api);
    await judged(user, problem, 'AC');
    await api.db.session.updateMany({
      where: { userId: user.userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect(await statusOf(user, problem)).toBe('absent');
  });

  it('goes from none to attempted to solved, and stays solved', async () => {
    const user = await signUp(api);
    expect(await statusOf(user, problem)).toBeNull();

    // Waiting to be judged is already an attempt.
    await submit(user, problem.id);
    expect(await statusOf(user, problem)).toBe('ATTEMPTED');
    await judged(user, problem, 'CE');
    expect(await statusOf(user, problem)).toBe('ATTEMPTED');
    await judged(user, problem, 'AC');
    expect(await statusOf(user, problem)).toBe('SOLVED');
    await judged(user, problem, 'WA');
    expect(await statusOf(user, problem)).toBe('SOLVED');
  });

  it('shows nobody the status of another user, not even an admin', async () => {
    const solver = await signUp(api);
    await judged(solver, problem, 'AC');
    expect(await statusOf(await signUp(api), problem)).toBeNull();
    expect(await statusOf(await signUp(api, 'ADMIN'), problem)).toBeNull();
  });

  it('follows the current run through a new version and a rejudge', async () => {
    const own = await publishProblem(admin);
    const user = await signUp(api);
    const submissionId = await judged(user, own, 'AC');

    const draft = await admin.post(`/api/v1/admin/problems/${own.id}/versions`);
    await admin.post(`/api/v1/admin/versions/${draft.body.id}/publish`);
    // Solved on an earlier version still counts.
    expect(await statusOf(user, own)).toBe('SOLVED');

    const batch = await admin.post(`/api/v1/admin/problems/${own.id}/rejudge`);
    // The old run is the current one until the new run has finished.
    expect(await statusOf(user, own)).toBe('SOLVED');
    const run = await api.db.judgeRun.findFirstOrThrow({
      where: { submissionId, rejudgeBatchId: batch.body.id },
    });
    await api.db.judgeRun.update({
      where: { id: run.id },
      data: { status: 'COMPLETED', verdict: 'WA' },
    });
    await api.db.submission.update({
      where: { id: submissionId },
      data: { currentJudgeRunId: run.id },
    });
    expect(await statusOf(user, own)).toBe('ATTEMPTED');
  });
});

describe('submission filters', () => {
  interface Page {
    items: { id: string }[];
    nextCursor: string | null;
  }

  it('narrow by verdict, language and both, one page at a time', async () => {
    const user = await signUp(api);
    const cppWrong = await judged(user, problem, 'WA');
    const javaWrong = await judged(user, problem, 'WA', 'JAVA');
    const javaRight = await judged(user, problem, 'AC', 'JAVA');
    const queued = (await submit(user, problem.id, { language: 'PYTHON' })).body.submissionId;
    // Someone else's work never appears, whatever the filter.
    await judged(await signUp(api), problem, 'WA', 'JAVA');

    const read = async (query: string): Promise<Page> => {
      const reply = await user.get(`/api/v1/me/submissions?${query}`);
      expect(reply.status, reply.text).toBe(200);
      return reply.body as Page;
    };
    const ids = async (query: string) => (await read(query)).items.map((item) => item.id);

    expect(await ids('')).toEqual([queued, javaRight, javaWrong, cppWrong]);
    expect(await ids('verdict=WA')).toEqual([javaWrong, cppWrong]);
    expect(await ids('language=JAVA')).toEqual([javaRight, javaWrong]);
    expect(await ids('verdict=WA&language=JAVA')).toEqual([javaWrong]);
    expect(await ids('verdict=TLE')).toEqual([]);
    expect(await ids(`language=JAVA&problemId=${randomUUID()}`)).toEqual([]);

    const first = await read('verdict=WA&limit=1');
    expect(first.items.map((item) => item.id)).toEqual([javaWrong]);
    const second = await read(`verdict=WA&limit=1&cursor=${first.nextCursor ?? ''}`);
    expect(second.items.map((item) => item.id)).toEqual([cppWrong]);
    expect(second.nextCursor).toBeNull();
  });

  it('rejects values that are not verdicts or languages', async () => {
    const user = await signUp(api);
    for (const query of ['verdict=OK', 'verdict=', 'language=RUBY', 'verdict=WA&verdict=AC']) {
      const reply = await user.get(`/api/v1/me/submissions?${query}`);
      expect([reply.status, reply.body.error.code], query).toEqual([400, 'VALIDATION_FAILED']);
    }
  });
});
