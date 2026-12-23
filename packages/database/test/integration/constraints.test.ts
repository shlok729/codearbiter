import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { isUniqueViolation, sqlState } from '../../src/index.ts';
import { makeDraft, makePublished, makeUser, useDatabase } from './support.ts';

const database = useDatabase();

async function failure(work: PromiseLike<unknown>): Promise<unknown> {
  return Promise.resolve(work).then(
    () => {
      throw new Error('the database accepted the change');
    },
    (reason: unknown) => reason,
  );
}

async function makeRun() {
  const db = database.db();
  const { user, version } = await makePublished(db);
  const submission = await db.submission.create({
    data: {
      userId: user.id,
      problemVersionId: version.id,
      language: 'CPP20',
      sourceCode: 'x',
      idempotencyKey: randomUUID(),
      requestHash: 'h',
    },
  });
  const run = await db.judgeRun.create({
    data: { submissionId: submission.id, runNumber: 1, problemVersionId: version.id },
  });
  return { user, version, submission, run };
}

describe('judge runs', () => {
  it('hold a verdict only when completed', async () => {
    const db = database.db();
    const { run } = await makeRun();
    const where = { id: run.id };

    for (const status of ['QUEUED', 'COMPILING', 'JUDGING'] as const) {
      const error = await failure(db.judgeRun.update({ where, data: { status, verdict: 'AC' } }));
      expect(sqlState(error)).toBe('23514');
    }
    const missing = await failure(db.judgeRun.update({ where, data: { status: 'COMPLETED' } }));
    expect(sqlState(missing)).toBe('23514');
    await db.judgeRun.update({ where, data: { status: 'COMPLETED', verdict: 'AC' } });
  });

  it('are unique per submission and number, with bounded attempts', async () => {
    const db = database.db();
    const { run, submission, version } = await makeRun();
    const duplicate = await failure(
      db.judgeRun.create({
        data: { submissionId: submission.id, runNumber: 1, problemVersionId: version.id },
      }),
    );
    expect(isUniqueViolation(duplicate)).toBe(true);
    const tooMany = await failure(
      db.judgeRun.update({ where: { id: run.id }, data: { attempt: 4 } }),
    );
    expect(sqlState(tooMany)).toBe('23514');
  });

  it('have at most one result per test', async () => {
    const db = database.db();
    const { run, version } = await makeRun();
    const test = await db.testCase.findFirstOrThrow({ where: { problemVersionId: version.id } });
    const data = { judgeRunId: run.id, testCaseId: test.id, outcome: 'AC' as const };
    await db.submissionTestResult.create({ data });
    expect(isUniqueViolation(await failure(db.submissionTestResult.create({ data })))).toBe(true);
    expect(await db.submissionTestResult.count({ where: { judgeRunId: run.id } })).toBe(1);
  });
});

describe('unique keys', () => {
  it('allow one submission per user and idempotency key', async () => {
    const db = database.db();
    const { submission, user, version } = await makeRun();
    const data = {
      userId: user.id,
      problemVersionId: version.id,
      language: 'CPP20' as const,
      sourceCode: 'y',
      idempotencyKey: submission.idempotencyKey,
      requestHash: 'other',
    };
    expect(isUniqueViolation(await failure(db.submission.create({ data })))).toBe(true);
    // The same key belongs to each user separately.
    const other = await makeUser(db);
    await db.submission.create({ data: { ...data, userId: other.id } });
  });

  it('ignore case in usernames and store emails in lower case', async () => {
    const db = database.db();
    const data = { username: 'Casey', email: 'casey@example.test', passwordHash: 'x' };
    await db.user.create({ data });
    const sameName = await failure(
      db.user.create({ data: { ...data, username: 'cASEY', email: 'two@example.test' } }),
    );
    expect(isUniqueViolation(sameName)).toBe(true);
    const upper = await failure(
      db.user.create({ data: { ...data, username: 'other', email: 'Casey@example.test' } }),
    );
    expect(sqlState(upper)).toBe('23514');
  });

  it('allow one draft per problem and no repeated test ordinal', async () => {
    const db = database.db();
    const { problem, version, user } = await makeDraft(db);
    const secondDraft = await failure(
      db.problemVersion.create({
        data: {
          problemId: problem.id,
          versionNumber: 2,
          title: 't',
          statementMd: 's',
          timeLimitMs: 1000,
          memoryLimitMb: 64,
          createdBy: user.id,
        },
      }),
    );
    expect(isUniqueViolation(secondDraft)).toBe(true);
    const repeated = await failure(
      db.testCase.updateMany({ where: { problemVersionId: version.id }, data: { ordinal: 1 } }),
    );
    expect(sqlState(repeated)).toBe('23505');
  });
});

describe('a problem', () => {
  it('can only point to its own published version', async () => {
    const db = database.db();
    const draft = await makeDraft(db);
    const published = await makePublished(db);
    const where = { id: draft.problem.id };
    for (const publishedVersionId of [draft.version.id, published.version.id]) {
      const error = await failure(db.problem.update({ where, data: { publishedVersionId } }));
      expect(sqlState(error)).toBe('CA002');
    }
    const stored = await db.problem.findUniqueOrThrow({ where });
    expect(stored.publishedVersionId).toBeNull();
  });
});
