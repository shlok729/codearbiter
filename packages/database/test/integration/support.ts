import { afterAll, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { claimRun, createDatabase, createSubmission, type Database } from '../../src/index.ts';
import { createTestDatabase } from '../../src/testing/index.ts';

/** A migrated database of its own for the calling test file. */
export function useDatabase(): { db: () => Database; url: () => string } {
  let db: Database;
  let url: string;
  beforeAll(() => {
    url = createTestDatabase();
    db = createDatabase({ url });
  });
  afterAll(() => db.$disconnect());
  return { db: () => db, url: () => url };
}

let counter = 0;
const next = () => `n${++counter}`;

export async function makeUser(db: Database) {
  const name = next();
  return db.user.create({
    data: { username: name, email: `${name}@example.test`, passwordHash: 'unused' },
  });
}

/** A problem with one draft version holding one sample and one hidden test. */
export async function makeDraft(db: Database) {
  const user = await makeUser(db);
  const problem = await db.problem.create({ data: { slug: next(), createdBy: user.id } });
  const version = await db.problemVersion.create({
    data: {
      problemId: problem.id,
      versionNumber: 1,
      title: 'Title',
      statementMd: 'Statement',
      timeLimitMs: 1000,
      memoryLimitMb: 64,
      createdBy: user.id,
    },
  });
  await db.testCase.createMany({
    data: [true, false].map((isSample, index) => ({
      problemVersionId: version.id,
      ordinal: index + 1,
      isSample,
      input: Buffer.from('in'),
      expectedOutput: Buffer.from('out'),
    })),
  });
  return { user, problem, version };
}

export async function publish(db: Database, problemId: string, versionId: string) {
  await db.problemVersion.update({
    where: { id: versionId },
    data: { state: 'PUBLISHED', publishedAt: new Date() },
  });
  await db.problem.update({ where: { id: problemId }, data: { publishedVersionId: versionId } });
}

export async function makePublished(db: Database) {
  const draft = await makeDraft(db);
  await publish(db, draft.problem.id, draft.version.id);
  return draft;
}

/** A published problem with one queued submission. */
export async function makeSubmission(db: Database, published?: Awaited<ReturnType<typeof makePublished>>) {
  const { user, problem, version } = published ?? (await makePublished(db));
  const result = await createSubmission(db, {
    userId: user.id,
    problemId: problem.id,
    language: 'CPP20',
    sourceCode: 'int main() {}',
    idempotencyKey: randomUUID(),
  });
  if (result.kind !== 'created') throw new Error(result.kind);
  const tests = await db.testCase.findMany({
    where: { problemVersionId: version.id },
    orderBy: { ordinal: 'asc' },
  });
  return { user, problem, version, tests, ...result };
}

export async function claim(db: Database, judgeRunId: string, workerId = 'w1') {
  const run = await claimRun(db, { judgeRunId, workerId, leaseMs: 60_000 });
  if (!run) throw new Error('not claimed');
  return run;
}

export const expireLease = (db: Database, judgeRunId: string) =>
  db.$executeRaw`UPDATE judge_runs SET processing_lease_until = now() - interval '1 second'
                 WHERE id = ${judgeRunId}::uuid`;

/** Every column of a run, its submission, results and events, to prove nothing changed. */
export async function snapshot(db: Database, judgeRunId: string) {
  const run = await db.judgeRun.findUniqueOrThrow({
    where: { id: judgeRunId },
    include: { testResults: true, outboxEvents: true, submission: true },
  });
  return JSON.stringify(run, (_key, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
}
