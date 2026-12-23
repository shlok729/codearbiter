import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import { createSubmission, type NewSubmission } from '../../src/index.ts';
import { makePublished, useDatabase } from './support.ts';

const database = useDatabase();

async function request(): Promise<NewSubmission> {
  const { user, problem } = await makePublished(database.db());
  return {
    userId: user.id,
    problemId: problem.id,
    language: 'CPP20',
    sourceCode: 'int main() {}',
    idempotencyKey: randomUUID(),
  };
}

async function rowsFor(userId: string) {
  const db = database.db();
  const submissions = await db.submission.findMany({ where: { userId } });
  const runs = await db.judgeRun.findMany({ where: { submission: { userId } } });
  const events = await db.outboxEvent.findMany({ where: { judgeRun: { submission: { userId } } } });
  return { submissions, runs, events };
}

async function totals() {
  const db = database.db();
  return Promise.all([db.submission.count(), db.judgeRun.count(), db.outboxEvent.count()]);
}

describe('createSubmission', () => {
  it('writes the submission, its run and one outbox event together', async () => {
    const input = await request();
    const result = await createSubmission(database.db(), input);
    if (result.kind !== 'created') throw new Error(result.kind);

    const { submissions, runs, events } = await rowsFor(input.userId);
    expect(submissions).toHaveLength(1);
    expect(submissions[0]?.currentJudgeRunId).toBe(result.judgeRunId);
    expect(runs).toMatchObject([
      { id: result.judgeRunId, runNumber: 1, status: 'QUEUED', verdict: null, attempt: 0 },
    ]);
    expect(events).toMatchObject([
      {
        judgeRunId: result.judgeRunId,
        status: 'PENDING',
        attempts: 0,
        priority: 1,
        payload: { submissionId: result.submissionId, judgeRunId: result.judgeRunId },
      },
    ]);
  });

  it('creates one submission for 20 concurrent requests with one key', async () => {
    const input = await request();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => createSubmission(database.db(), input)),
    );

    expect(results.filter((result) => result.kind === 'created')).toHaveLength(1);
    expect(results.filter((result) => result.kind === 'replayed')).toHaveLength(19);
    const ids = new Set(results.map((r) => ('submissionId' in r ? r.submissionId : r.kind)));
    expect(ids.size).toBe(1);
    const rows = await rowsFor(input.userId);
    expect([rows.submissions.length, rows.runs.length, rows.events.length]).toEqual([1, 1, 1]);
  });

  it('lets one of two different bodies win a shared key', async () => {
    const input = await request();
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, index) =>
        createSubmission(database.db(), { ...input, sourceCode: `// ${index % 2}` }),
      ),
    );
    const kinds = results.map((result) => result.kind);
    expect(kinds.filter((kind) => kind === 'created')).toHaveLength(1);
    expect(kinds.filter((kind) => kind === 'replayed')).toHaveLength(4);
    expect(kinds.filter((kind) => kind === 'key_reused')).toHaveLength(5);
    expect((await rowsFor(input.userId)).submissions).toHaveLength(1);
  });

  it('replays after the problem is unpublished, but accepts nothing new', async () => {
    const input = await request();
    const first = await createSubmission(database.db(), input);
    await database.db().problem.update({
      where: { id: input.problemId },
      data: { publishedVersionId: null },
    });
    expect(await createSubmission(database.db(), input)).toEqual({ ...first, kind: 'replayed' });
    expect(
      await createSubmission(database.db(), { ...input, idempotencyKey: randomUUID() }),
    ).toEqual({ kind: 'problem_not_found' });
  });
});

describe('a failure at any step', () => {
  const steps = [
    ['inserting the submission', 'submissions', 'INSERT'],
    ['inserting the judge run', 'judge_runs', 'INSERT'],
    ['setting the current run', 'submissions', 'UPDATE'],
    ['inserting the outbox event', 'outbox_events', 'INSERT'],
  ] as const;

  afterEach(async () => {
    await database.db().$executeRawUnsafe('DROP FUNCTION IF EXISTS test_fail() CASCADE');
  });

  it.each(steps)('leaves no rows when %s fails', async (_step, table, event) => {
    const db = database.db();
    const input = await request();
    const before = await totals();
    await db.$executeRawUnsafe(
      `CREATE FUNCTION test_fail() RETURNS trigger LANGUAGE plpgsql AS
       $$ BEGIN RAISE EXCEPTION 'injected failure'; END $$`,
    );
    await db.$executeRawUnsafe(
      `CREATE TRIGGER test_fail BEFORE ${event} ON ${table}
       FOR EACH ROW EXECUTE FUNCTION test_fail()`,
    );

    await expect(createSubmission(db, input)).rejects.toThrow('injected failure');
    expect(await totals()).toEqual(before);

    // The same key works once the fault is gone, so nothing was half-stored.
    await db.$executeRawUnsafe('DROP FUNCTION test_fail() CASCADE');
    expect((await createSubmission(db, input)).kind).toBe('created');
  });
});
