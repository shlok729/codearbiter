import { describe, expect, it, beforeEach } from 'vitest';
import {
  claimOutboxEvents,
  createRejudge,
  findPublishedQueuedRuns,
  findRejudge,
  markEventPublished,
  pruneOutbox,
  pruneSessions,
  redispatchRun,
  returnEvent,
  type ClaimedEvent,
} from '../../src/index.ts';
import { claim, makePublished, makeSubmission, makeUser, useDatabase } from './support.ts';

const database = useDatabase();
const db = () => database.db();
const CLAIM = { limit: 10, staleMs: 60_000 };

// Claims look at the whole table.
beforeEach(() => db().outboxEvent.deleteMany());

async function submissions(count: number) {
  const problem = await makePublished(db());
  const made = [];
  for (let i = 0; i < count; i++) made.push(await makeSubmission(db(), problem));
  return made;
}

const age = (column: 'locked_at' | 'published_at', id: string) =>
  db().$executeRawUnsafe(
    `UPDATE outbox_events SET ${column} = now() - interval '1 hour' WHERE id = '${id}'`,
  );

describe('claiming events', () => {
  it('gives each event to one of several publishers and leaves none behind', async () => {
    const made = await submissions(60);
    const drain = async () => {
      const mine: ClaimedEvent[] = [];
      for (;;) {
        const events = await claimOutboxEvents(db(), { ...CLAIM, limit: 7 });
        if (events.length === 0) return mine;
        expect(events.length).toBeLessThanOrEqual(7);
        for (const event of events) await markEventPublished(db(), event);
        mine.push(...events);
      }
    };
    const claimed = (await Promise.all([drain(), drain(), drain(), drain()])).flat();
    expect(claimed.map((event) => event.judgeRunId).sort()).toEqual(
      made.map((one) => one.judgeRunId).sort(),
    );
    expect(await db().outboxEvent.count({ where: { status: { not: 'PUBLISHED' } } })).toBe(0);
  });

  it('puts live submissions before earlier rejudges, and skips events that are not due', async () => {
    const [first, second] = await submissions(2);
    if (!first || !second) throw new Error();
    await db().outboxEvent.updateMany({
      where: { judgeRunId: first.judgeRunId },
      data: { priority: 10, nextAttemptAt: new Date(Date.now() - 60_000) },
    });
    const [third] = await submissions(1);
    await db().outboxEvent.updateMany({
      where: { judgeRunId: third?.judgeRunId ?? '' },
      data: { nextAttemptAt: new Date(Date.now() + 60_000) },
    });
    const events = await claimOutboxEvents(db(), CLAIM);
    expect(events).toMatchObject([
      { judgeRunId: second.judgeRunId, submissionId: second.submissionId, priority: 1 },
      { judgeRunId: first.judgeRunId, priority: 10 },
    ]);
  });

  it('recovers events of a publisher that died, whose late writes then do nothing', async () => {
    await submissions(1);
    const [dead] = await claimOutboxEvents(db(), CLAIM);
    if (!dead) throw new Error();
    expect(await claimOutboxEvents(db(), CLAIM)).toEqual([]);
    await age('locked_at', dead.id);
    const [again] = await claimOutboxEvents(db(), CLAIM);
    expect(again).toMatchObject({ id: dead.id, attempts: 2 });

    await returnEvent(db(), dead, 'late');
    await markEventPublished(db(), dead);
    expect(await db().outboxEvent.findUnique({ where: { id: dead.id } })).toMatchObject({
      status: 'PUBLISHING',
      lastError: null,
    });
  });

  it('makes a returned event due again and keeps the error', async () => {
    await submissions(1);
    const [event] = await claimOutboxEvents(db(), CLAIM);
    if (!event) throw new Error();
    await returnEvent(db(), event, 'ECONNREFUSED');
    expect((await claimOutboxEvents(db(), CLAIM))[0]).toMatchObject({ id: event.id, attempts: 2 });
  });
});

describe('queued runs whose job may be lost', () => {
  const find = (after = null, limit = 10) =>
    findPublishedQueuedRuns(db(), { graceMs: 1000, limit, after });

  async function published() {
    const [made] = await submissions(1);
    const [event] = await claimOutboxEvents(db(), CLAIM);
    if (!made || !event) throw new Error();
    await markEventPublished(db(), event);
    return { ...made, event };
  }

  beforeEach(() => db().$executeRaw`UPDATE judge_runs SET status = 'COMPLETED', verdict = 'IE'`);

  it('are found only after the grace period, and not while an event waits', async () => {
    const [waiting] = await submissions(1);
    expect(await find()).toEqual([]);
    await db().outboxEvent.deleteMany({ where: { judgeRunId: waiting?.judgeRunId ?? '' } });
    await db().judgeRun.updateMany({ where: { status: 'QUEUED' }, data: { status: 'COMPLETED', verdict: 'IE' } });

    const { judgeRunId, event } = await published();
    expect(await find()).toEqual([]);
    await age('published_at', event.id);
    expect(await find()).toMatchObject([{ judgeRunId, outboxEventId: event.id }]);
  });

  it('are listed page by page', async () => {
    const ids = [];
    for (let i = 0; i < 5; i++) {
      const { judgeRunId, event } = await published();
      await age('published_at', event.id);
      ids.push(judgeRunId);
    }
    const seen = [];
    let after = null;
    for (;;) {
      const page = await findPublishedQueuedRuns(db(), { graceMs: 1000, limit: 2, after });
      if (page.length === 0) break;
      seen.push(...page.map((run) => run.judgeRunId));
      after = page.at(-1) ?? null;
    }
    expect(seen).toEqual(ids);
  });

  it('get one new event from concurrent reapers', async () => {
    const { judgeRunId } = await published();
    const sent = await Promise.all(Array.from({ length: 8 }, () => redispatchRun(db(), judgeRunId)));
    expect(sent.filter(Boolean)).toHaveLength(1);
    expect(await db().outboxEvent.count({ where: { judgeRunId, status: 'PENDING' } })).toBe(1);
  });

  it('are left alone once claimed', async () => {
    const { judgeRunId } = await published();
    await claim(db(), judgeRunId);
    expect(await redispatchRun(db(), judgeRunId)).toBe(false);
  });
});

describe('pruning', () => {
  it('removes old published events of finished runs only', async () => {
    const made = await submissions(3);
    const events = await claimOutboxEvents(db(), CLAIM);
    for (const event of events) await markEventPublished(db(), event);
    const [finishedOld, queuedOld] = made;
    for (const one of [finishedOld, queuedOld]) {
      const event = events.find((candidate) => candidate.judgeRunId === one?.judgeRunId);
      await age('published_at', event?.id ?? '');
    }
    await db().judgeRun.updateMany({
      where: { id: { in: [made[0]?.judgeRunId ?? '', made[2]?.judgeRunId ?? ''] } },
      data: { status: 'COMPLETED', verdict: 'AC' },
    });
    expect(await pruneOutbox(db(), { retentionMs: 60_000, limit: 100 })).toBe(1);
    const left = await db().outboxEvent.findMany({ select: { judgeRunId: true } });
    expect(left.map((row) => row.judgeRunId).sort()).toEqual(
      [made[1]?.judgeRunId, made[2]?.judgeRunId].sort(),
    );
  });

  it('removes expired sessions only', async () => {
    const user = await makeUser(db());
    for (const [tokenHash, offset] of [['old', -1000], ['valid', 60_000]] as const) {
      await db().session.create({
        data: { userId: user.id, tokenHash, expiresAt: new Date(Date.now() + offset) },
      });
    }
    expect(await pruneSessions(db(), 100)).toBe(1);
    expect(await db().session.findMany({ select: { tokenHash: true } })).toEqual([
      { tokenHash: 'valid' },
    ]);
  });
});

describe('rejudging', () => {
  it('adds one run and one low-priority event per submission, and keeps current runs', async () => {
    const made = await submissions(3);
    const [first] = made;
    if (!first) throw new Error();
    await db().judgeRun.updateMany({
      where: { submissionId: { in: made.slice(0, 2).map((one) => one.submissionId) } },
      data: { status: 'COMPLETED', verdict: 'WA' },
    });
    await db().outboxEvent.deleteMany();
    const result = await createRejudge(db(), {
      problemId: first.problem.id,
      requestedBy: first.user.id,
    });
    if (result.kind !== 'created') throw new Error(result.kind);

    // The third still has an unfinished run against the same version.
    const runs = await db().judgeRun.findMany({ where: { rejudgeBatchId: result.batchId } });
    expect(runs.map((run) => run.submissionId).sort()).toEqual(
      made.slice(0, 2).map((one) => one.submissionId).sort(),
    );
    for (const run of runs) expect(run).toMatchObject({ runNumber: 2, status: 'QUEUED' });
    const events = await db().outboxEvent.findMany();
    expect(events.map((event) => event.judgeRunId).sort()).toEqual(runs.map((run) => run.id).sort());
    expect(new Set(events.map((event) => event.priority))).toEqual(new Set([10]));
    for (const one of made) {
      const row = await db().submission.findUniqueOrThrow({ where: { id: one.submissionId } });
      expect(row.currentJudgeRunId).toBe(one.judgeRunId);
    }
    await db().judgeRun.update({
      where: { id: runs[0]?.id ?? '' },
      data: { status: 'COMPLETED', verdict: 'AC' },
    });
    expect(await findRejudge(db(), result.batchId)).toMatchObject({
      total: 2,
      completed: 1,
      verdicts: { AC: 1 },
    });
  });

  it('does not queue the same work twice when requested several times at once', async () => {
    const [made] = await submissions(1);
    if (!made) throw new Error();
    await db().judgeRun.update({
      where: { id: made.judgeRunId },
      data: { status: 'COMPLETED', verdict: 'WA' },
    });
    const request = { problemId: made.problem.id, requestedBy: made.user.id };
    await Promise.all(Array.from({ length: 5 }, () => createRejudge(db(), request)));
    const runs = await db().judgeRun.findMany({ where: { submissionId: made.submissionId } });
    expect(runs.map((run) => run.runNumber).sort()).toEqual([1, 2]);
  });

  it('needs a published version', async () => {
    const { user, problem } = await makePublished(db());
    await db().problem.update({ where: { id: problem.id }, data: { publishedVersionId: null } });
    const request = { problemId: problem.id, requestedBy: user.id };
    expect(await createRejudge(db(), request)).toEqual({ kind: 'not_published' });
    expect(await createRejudge(db(), { ...request, problemId: user.id })).toEqual({
      kind: 'problem_not_found',
    });
  });
});
