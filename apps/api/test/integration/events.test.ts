import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  claimRun,
  completeRun,
  createRejudge,
  recordTestResult,
  startJudging,
  type ClaimedRun,
  type RunOutcome,
} from '@codearbiter/database';
import { startRedis, type TestRedis } from '@codearbiter/database/testing';
import { SUBMISSION_HINTS } from '@codearbiter/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  publishProblem,
  redisReady,
  signUp,
  startApi,
  submit,
  type Account,
  type Api,
  type Problem,
} from '../support/api.ts';
import { EventStream } from '../support/events.ts';

const HIDDEN = { input: `in-${randomUUID()}`, expected: `out-${randomUUID()}`, stdout: `printed-${randomUUID()}` };
// Longer than any test, so an update can only come from a hint.
const NO_POLL = '600000';

let redis: TestRedis;
/** Learns about changes from hints only. */
let hinted: Api;
/** Has no Redis at all. */
let polling: Api;
let admin: Account;
let owner: Account;
let problem: Problem;

beforeAll(async () => {
  redis = await startRedis();
  hinted = await startApi({
    REDIS_URL: redis.url,
    SSE_POLL_INTERVAL_MS: NO_POLL,
    SSE_KEEPALIVE_MS: '100',
    SSE_MAX_STREAMS_PER_USER: '3',
  });
  admin = await signUp(hinted, 'ADMIN');
  owner = await signUp(hinted);
  problem = await publishProblem(admin, [
    { isSample: true, input: '1', expectedOutput: '1' },
    { isSample: false, input: HIDDEN.input, expectedOutput: HIDDEN.expected },
  ]);
  polling = await startApi({ SSE_POLL_INTERVAL_MS: '100' }, hinted.databaseUrl);
  await redisReady(hinted);
});
afterAll(async () => {
  await hinted.close();
  await polling.close();
  await redis.stop();
});

const hint = (submissionId: string) =>
  hinted.redis?.publish(SUBMISSION_HINTS, JSON.stringify({ submissionId }));

const outcome = (verdict: RunOutcome['verdict']): RunOutcome => ({
  from: 'JUDGING',
  verdict,
  verdictReason: null,
  timeMs: 5,
  memoryKb: 5000,
  compileOutput: null,
  limits: { timeLimitMs: 1000, memoryLimitMb: 64 },
  sandboxRuntime: 'runc',
  sandboxImage: 'x',
});

async function newSubmission() {
  const { body } = await submit(owner, problem.id);
  return body as { submissionId: string; judgeRunId: string };
}

async function claim(judgeRunId: string): Promise<ClaimedRun> {
  const run = await claimRun(hinted.db, { judgeRunId, workerId: 'test', leaseMs: 60_000 });
  if (!run) throw new Error('not claimed');
  return run;
}

async function judgeAs(run: ClaimedRun, verdict: 'AC' | 'WA') {
  await startJudging(hinted.db, run);
  const tests = await hinted.db.testCase.findMany({ where: { problemVersionId: problem.versionId } });
  for (const { id } of tests) {
    await recordTestResult(hinted.db, run, {
      testCaseId: id,
      outcome: verdict,
      timeMs: 5,
      memoryKb: 5000,
      stdoutExcerpt: Buffer.from(HIDDEN.stdout),
    });
  }
  await completeRun(hinted.db, run, outcome(verdict));
}

const states = (stream: EventStream) =>
  stream.events.map(({ event, data }) =>
    event === 'end' ? 'end' : `${data.status} ${data.verdict ?? '-'}${data.rejudgeInProgress ? ' rejudging' : ''}`,
  );

describe('access', () => {
  it('needs a session, and hides submissions of other users', async () => {
    const { submissionId } = await newSubmission();
    const status = async (client: Parameters<typeof EventStream.open>[0], id: string) => {
      const stream = await EventStream.open(client, id);
      stream.close();
      return stream.response.status;
    };
    expect(await status(hinted.client(), submissionId)).toBe(401);
    expect(await status(await signUp(hinted), submissionId)).toBe(404);
    expect(await status(owner, randomUUID())).toBe(404);
    expect(await status(owner, 'not-an-id')).toBe(404);
    expect(await status(owner, submissionId)).toBe(200);
    expect(await status(admin, submissionId)).toBe(200);
    await expect.poll(() => hinted.updates.listenerCount()).toBe(0);
  });

  it('allows a few streams per user, and frees them again', async () => {
    const { submissionId } = await newSubmission();
    const open = () => EventStream.open(owner, submissionId);
    const streams = await Promise.all([open(), open(), open()]);
    const refused = await open();
    expect(refused.response.status).toBe(429);
    expect(refused.response.headers.get('retry-after')).toBe('5');
    // Another user is not affected.
    const other = await EventStream.open(admin, submissionId);
    expect(other.response.status).toBe(200);
    for (const stream of [...streams, other]) stream.close();
    await expect.poll(() => hinted.updates.listenerCount()).toBe(0);
    const again = await open();
    expect(again.response.status).toBe(200);
    again.close();
  });
});

describe('the stream', () => {
  it('starts with the current state, without the source, and stays open', async () => {
    const { submissionId } = await newSubmission();
    const stream = await EventStream.open(owner, submissionId);
    await expect.poll(() => states(stream)).toEqual(['QUEUED -']);
    expect(stream.response.headers.get('content-type')).toBe('text/event-stream');
    expect(stream.response.headers.get('cache-control')).toBe('no-cache, no-transform');
    expect(stream.events[0]?.data).not.toHaveProperty('sourceCode');
    await expect.poll(() => stream.text).toContain(': keepalive\n\n');
    expect(stream.ended).toBe(false);
    stream.close();
  });

  it('gives the final state at once if judging finished before it was opened', async () => {
    const { submissionId, judgeRunId } = await newSubmission();
    await judgeAs(await claim(judgeRunId), 'AC');
    const stream = await EventStream.open(owner, submissionId);
    await expect.poll(() => stream.ended).toBe(true);
    expect(states(stream)).toEqual(['COMPLETED AC', 'end']);
  });

  it('never misses a run that finishes while the stream opens', async () => {
    for (let round = 0; round < 10; round++) {
      const { submissionId, judgeRunId } = await newSubmission();
      const run = await claim(judgeRunId);
      const [stream] = await Promise.all([
        EventStream.open(owner, submissionId),
        judgeAs(run, 'AC').then(() => hint(submissionId)),
      ]);
      await expect.poll(() => stream.ended).toBe(true);
      expect(states(stream).slice(-2)).toEqual(['COMPLETED AC', 'end']);
    }
  });

  it.each([
    ['hints', () => hinted],
    ['polling, without Redis', () => polling],
  ])('follows a run by %s', async (_name, api) => {
    const { submissionId, judgeRunId } = await newSubmission();
    const client = api().client();
    client.cookie = owner.cookie;
    const stream = await EventStream.open(client, submissionId);
    await expect.poll(() => states(stream)).toEqual(['QUEUED -']);
    const run = await claim(judgeRunId);
    await hint(submissionId);
    await expect.poll(() => states(stream).at(-1)).toBe('COMPILING -');
    await startJudging(hinted.db, run);
    await hint(submissionId);
    await expect.poll(() => states(stream).at(-1)).toBe('JUDGING -');
    await completeRun(hinted.db, run, outcome('WA'));
    await hint(submissionId);
    await expect.poll(() => stream.ended).toBe(true);
    expect(states(stream)).toEqual(['QUEUED -', 'COMPILING -', 'JUDGING -', 'COMPLETED WA', 'end']);
  });

  it('never sends hidden data while judging, but does send sample output', async () => {
    const { submissionId, judgeRunId } = await newSubmission();
    const stream = await EventStream.open(owner, submissionId);
    await judgeAs(await claim(judgeRunId), 'WA');
    // Even if a faulty worker had stored it.
    await hinted.db.submissionTestResult.updateMany({
      where: { judgeRunId, testCase: { isSample: false } },
      data: { stdoutExcerpt: Buffer.from('hidden-stdout') },
    });
    await hint(submissionId);
    await expect.poll(() => stream.ended).toBe(true);
    const [sample, hidden] = stream.events.at(-2)?.data.tests ?? [];
    expect(sample).toMatchObject({ sample: true, stdoutExcerpt: HIDDEN.stdout });
    expect(Object.keys(hidden).sort()).toEqual(['memoryKb', 'ordinal', 'outcome', 'sample', 'timeMs']);
    for (const secret of [HIDDEN.input, HIDDEN.expected, 'hidden-stdout']) {
      expect(stream.text).not.toContain(secret);
    }
  });

  it('cleans up when the client disconnects', async () => {
    const { submissionId } = await newSubmission();
    const first = await EventStream.open(owner, submissionId);
    const second = await EventStream.open(owner, submissionId);
    expect(hinted.updates.listenerCount()).toBe(2);
    first.close();
    await expect.poll(() => hinted.updates.listenerCount()).toBe(1);
    second.close();
    await expect.poll(() => hinted.updates.listenerCount()).toBe(0);
  });

  it('ends after its maximum duration, and when the API shuts down, without `end`', async () => {
    const api = await startApi({ SSE_MAX_DURATION_MS: '300' }, hinted.databaseUrl);
    const client = api.client();
    client.cookie = owner.cookie;
    const { submissionId } = await newSubmission();
    const short = await EventStream.open(client, submissionId);
    await expect.poll(() => short.ended).toBe(true);
    expect(states(short)).toEqual(['QUEUED -']);
    expect(api.updates.listenerCount()).toBe(0);

    const cut = await EventStream.open(client, submissionId);
    api.updates.close();
    await expect.poll(() => cut.ended).toBe(true);
    expect(states(cut)).not.toContain('end');
    await api.close();
  });
});

describe('a rejudge', () => {
  it('shows the old verdict until the new run finishes', async () => {
    const { submissionId, judgeRunId } = await newSubmission();
    await judgeAs(await claim(judgeRunId), 'WA');
    const batch = await createRejudge(hinted.db, {
      problemId: problem.id,
      requestedBy: admin.userId,
    });
    if (batch.kind !== 'created') throw new Error(batch.kind);
    const next = await hinted.db.judgeRun.findFirstOrThrow({
      where: { submissionId, rejudgeBatchId: batch.batchId },
    });

    const stream = await EventStream.open(owner, submissionId);
    await expect.poll(() => states(stream)).toEqual(['COMPLETED WA rejudging']);
    const run = await claim(next.id);
    await startJudging(hinted.db, run);
    await hint(submissionId);
    expect((await owner.get(`/api/v1/submissions/${submissionId}`)).body).toMatchObject({
      status: 'COMPLETED',
      verdict: 'WA',
      rejudgeInProgress: true,
    });
    expect(stream.ended).toBe(false);
    await judgeAs(run, 'AC');
    await hint(submissionId);
    await expect.poll(() => stream.ended).toBe(true);
    expect(states(stream)).toEqual(['COMPLETED WA rejudging', 'COMPLETED AC', 'end']);
  });
});

describe('a Redis outage', () => {
  it('ends with every stream looking again, so lost hints do not matter', async () => {
    const { submissionId, judgeRunId } = await newSubmission();
    const stream = await EventStream.open(owner, submissionId);
    await expect.poll(() => states(stream)).toEqual(['QUEUED -']);
    execFileSync('docker', ['stop', '--time=1', redis.id], { stdio: 'pipe' });
    await judgeAs(await claim(judgeRunId), 'AC');
    execFileSync('docker', ['start', redis.id], { stdio: 'pipe' });
    await expect.poll(() => stream.ended, { timeout: 20_000 }).toBe(true);
    expect(states(stream)).toEqual(['QUEUED -', 'COMPLETED AC', 'end']);
  });
});
