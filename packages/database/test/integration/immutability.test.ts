import { describe, expect, it } from 'vitest';
import { sqlState, VERSION_IMMUTABLE_STATE } from '../../src/index.ts';
import { makeDraft, makePublished, publish, useDatabase } from './support.ts';

const database = useDatabase();

async function expectState(work: PromiseLike<unknown>, state: string) {
  const error = await Promise.resolve(work).then(
    () => null,
    (reason: unknown) => reason,
  );
  expect(error, 'the database accepted the change').not.toBeNull();
  expect(sqlState(error)).toBe(state);
}

describe('a published version', () => {
  it('cannot be changed, unpublished or deleted', async () => {
    const db = database.db();
    const { version } = await makePublished(db);
    const where = { id: version.id };
    const before = await db.problemVersion.findUniqueOrThrow({ where });

    for (const data of [
      { title: 'changed' },
      { statementMd: 'changed' },
      { timeLimitMs: 2000 },
      { memoryLimitMb: 128 },
      { state: 'DRAFT' as const, publishedAt: null },
      { publishedAt: new Date() },
    ]) {
      await expectState(db.problemVersion.update({ where, data }), VERSION_IMMUTABLE_STATE);
    }
    await expectState(db.problemVersion.delete({ where }), VERSION_IMMUTABLE_STATE);
    expect(await db.problemVersion.findUniqueOrThrow({ where })).toEqual(before);
  });

  it('rejects any change to its tests', async () => {
    const db = database.db();
    const { version } = await makePublished(db);
    const other = await makeDraft(db);
    const [test] = await db.testCase.findMany({ where: { problemVersionId: version.id } });
    if (!test) throw new Error('no test');
    const where = { id: test.id };
    const bytes = Buffer.from('changed');

    await expectState(db.testCase.update({ where, data: { input: bytes } }), 'CA001');
    await expectState(db.testCase.update({ where, data: { expectedOutput: bytes } }), 'CA001');
    await expectState(db.testCase.update({ where, data: { isSample: false } }), 'CA001');
    await expectState(db.testCase.delete({ where }), 'CA001');
    // Moving a test out of a published version, or into one.
    await expectState(
      db.testCase.update({ where, data: { problemVersionId: other.version.id, ordinal: 9 } }),
      'CA001',
    );
    const draftTest = await db.testCase.findFirstOrThrow({
      where: { problemVersionId: other.version.id },
    });
    await expectState(
      db.testCase.update({
        where: { id: draftTest.id },
        data: { problemVersionId: version.id, ordinal: 9 },
      }),
      'CA001',
    );
    await expectState(
      db.testCase.create({
        data: {
          problemVersionId: version.id,
          ordinal: 9,
          isSample: false,
          input: bytes,
          expectedOutput: bytes,
        },
      }),
      'CA001',
    );
    expect(await db.testCase.count({ where: { problemVersionId: version.id } })).toBe(2);
  });

  it('cannot be truncated away, and a version cannot start published', async () => {
    const db = database.db();
    const { user, problem } = await makePublished(db);
    await expectState(db.$executeRawUnsafe('TRUNCATE problem_versions CASCADE'), 'CA001');
    await expectState(db.$executeRawUnsafe('TRUNCATE test_cases CASCADE'), 'CA001');
    await expectState(
      db.problemVersion.create({
        data: {
          problemId: problem.id,
          versionNumber: 2,
          state: 'PUBLISHED',
          publishedAt: new Date(),
          title: 't',
          statementMd: 's',
          timeLimitMs: 1000,
          memoryLimitMb: 64,
          createdBy: user.id,
        },
      }),
      'CA001',
    );
  });

  it('does not take a test from a transaction racing the publish', async () => {
    const db = database.db();
    const { problem, version } = await makeDraft(db);
    let finishPublish: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => (finishPublish = resolve));
    let published: () => void = () => undefined;
    const updated = new Promise<void>((resolve) => (published = resolve));

    const publishing = db.$transaction(async (tx) => {
      await tx.problemVersion.update({
        where: { id: version.id },
        data: { state: 'PUBLISHED', publishedAt: new Date() },
      });
      published();
      await hold;
    });
    await updated;

    // The publish is not committed, so this insert must wait for it and then fail.
    const insert = db.testCase.create({
      data: {
        problemVersionId: version.id,
        ordinal: 3,
        isSample: false,
        input: Buffer.from('late'),
        expectedOutput: Buffer.from('late'),
      },
    });
    const outcome = expectState(insert, 'CA001');
    await waitForLockWaiter();
    finishPublish();
    await publishing;
    await outcome;
    expect(await db.testCase.count({ where: { problemVersionId: version.id } })).toBe(2);
    expect(problem.id).toBeDefined();
  });

  it('leaves drafts editable and can be published once', async () => {
    const db = database.db();
    const { problem, version } = await makeDraft(db);
    await db.problemVersion.update({ where: { id: version.id }, data: { title: 'new' } });
    await db.testCase.deleteMany({ where: { problemVersionId: version.id, isSample: false } });
    await publish(db, problem.id, version.id);
    const stored = await db.problem.findUniqueOrThrow({ where: { id: problem.id } });
    expect(stored.publishedVersionId).toBe(version.id);
  });
});

async function waitForLockWaiter() {
  for (let attempt = 0; attempt < 200; attempt++) {
    const [row] = await database.db().$queryRaw<{ waiting: number }[]>`
      SELECT count(*)::int AS waiting FROM pg_stat_activity
      WHERE datname = current_database() AND wait_event_type = 'Lock'`;
    if (row && row.waiting > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('the insert never waited for a lock');
}
