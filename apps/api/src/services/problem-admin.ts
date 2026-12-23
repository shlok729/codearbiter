// Every change to a draft locks its row first, so that edits and publishing of
// one version happen one at a time. The database triggers are the guarantee;
// these checks give friendlier errors.
import { isUniqueViolation, Prisma, type Database } from '@codearbiter/database';
import {
  MAX_EXPECTED_OUTPUT_BYTES,
  MAX_TEST_INPUT_BYTES,
  MAX_VERSION_TEST_BYTES,
  ProblemLimits,
  type CreateTestCaseRequest,
  type UpdateTestCaseRequest,
  type UpdateVersionRequest,
} from '@codearbiter/shared';
import { AppError, notFound } from '../errors.ts';

type Transaction = Prisma.TransactionClient;

const DEFAULT_LIMITS = { timeLimitMs: 1000, memoryLimitMb: 256 };
const TRANSACTION = { maxWait: 10_000, timeout: 60_000 };

export function createProblem(db: Database, adminId: string, slug: string, title: string) {
  return db
    .$transaction(async (tx) => {
      const problem = await tx.problem.create({ data: { slug, createdBy: adminId } });
      await tx.problemVersion.create({
        data: {
          problemId: problem.id,
          versionNumber: 1,
          title,
          statementMd: '',
          ...DEFAULT_LIMITS,
          createdBy: adminId,
        },
      });
      return problem.id;
    })
    .catch((error: unknown) => {
      if (!isUniqueViolation(error)) throw error;
      throw new AppError('CONFLICT', 'That slug is already taken');
    });
}

async function lockProblem(tx: Transaction, problemId: string): Promise<void> {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT id FROM problems WHERE id = ${problemId}::uuid FOR UPDATE`;
  if (rows.length === 0) throw notFound();
}

async function lockVersion(tx: Transaction, versionId: string) {
  await tx.$queryRaw`SELECT id FROM problem_versions WHERE id = ${versionId}::uuid FOR UPDATE`;
  const version = await tx.problemVersion.findUnique({ where: { id: versionId } });
  if (!version) throw notFound();
  return version;
}

async function lockDraft(tx: Transaction, versionId: string) {
  const version = await lockVersion(tx, versionId);
  if (version.state !== 'DRAFT') {
    throw new AppError('VERSION_IMMUTABLE', 'A published version cannot be changed');
  }
  return version;
}

/** Copies the latest version and its tests into a new draft. */
export function createDraft(db: Database, adminId: string, problemId: string) {
  return db.$transaction(async (tx) => {
    await lockProblem(tx, problemId);
    const latest = await tx.problemVersion.findFirst({
      where: { problemId },
      orderBy: { versionNumber: 'desc' },
    });
    if (!latest) throw notFound();
    if (latest.state === 'DRAFT') {
      throw new AppError('DRAFT_EXISTS', 'This problem already has a draft');
    }
    const draft = await tx.problemVersion.create({
      data: {
        problemId,
        versionNumber: latest.versionNumber + 1,
        title: latest.title,
        statementMd: latest.statementMd,
        timeLimitMs: latest.timeLimitMs,
        memoryLimitMb: latest.memoryLimitMb,
        ...(latest.languageOverrides === null
          ? {}
          : { languageOverrides: latest.languageOverrides }),
        createdBy: adminId,
      },
      select: { id: true },
    });
    // Inside the database, so hidden data is not loaded into this process.
    await tx.$executeRaw`
      INSERT INTO test_cases (problem_version_id, ordinal, is_sample, input, expected_output)
      SELECT ${draft.id}::uuid, ordinal, is_sample, input, expected_output
      FROM test_cases WHERE problem_version_id = ${latest.id}::uuid`;
    return draft.id;
  }, TRANSACTION);
}

export function updateDraft(db: Database, versionId: string, changes: UpdateVersionRequest) {
  const data = Object.fromEntries(
    Object.entries(changes).filter(([, value]) => value !== undefined),
  ) as Prisma.ProblemVersionUpdateInput;
  return db.$transaction(async (tx) => {
    await lockDraft(tx, versionId);
    await tx.problemVersion.update({ where: { id: versionId }, data, select: { id: true } });
  }, TRANSACTION);
}

function checkTestSizes(input: Buffer | undefined, expectedOutput: Buffer | undefined) {
  if (
    (input?.length ?? 0) > MAX_TEST_INPUT_BYTES ||
    (expectedOutput?.length ?? 0) > MAX_EXPECTED_OUTPUT_BYTES
  ) {
    throw new AppError('PAYLOAD_TOO_LARGE', 'The test data is too large');
  }
}

/** Puts samples before hidden tests and numbers them from 1. */
async function renumber(tx: Transaction, versionId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE test_cases t SET ordinal = n.position
    FROM (
      SELECT id, row_number() OVER (ORDER BY is_sample DESC, ordinal) AS position
      FROM test_cases WHERE problem_version_id = ${versionId}::uuid
    ) n
    WHERE t.id = n.id AND t.ordinal <> n.position`;
}

async function checkVersionSize(tx: Transaction, versionId: string): Promise<void> {
  const [row] = await tx.$queryRaw<{ bytes: bigint }[]>`
    SELECT coalesce(sum(octet_length(input) + octet_length(expected_output)), 0)::bigint AS bytes
    FROM test_cases WHERE problem_version_id = ${versionId}::uuid`;
  if (row && row.bytes > BigInt(MAX_VERSION_TEST_BYTES)) {
    throw new AppError('PAYLOAD_TOO_LARGE', 'This version holds too much test data');
  }
}

export function addTestCase(db: Database, versionId: string, test: CreateTestCaseRequest) {
  const input = Buffer.from(test.input);
  const expectedOutput = Buffer.from(test.expectedOutput);
  checkTestSizes(input, expectedOutput);
  return db.$transaction(async (tx) => {
    await lockDraft(tx, versionId);
    const last = await tx.testCase.aggregate({
      where: { problemVersionId: versionId },
      _max: { ordinal: true },
    });
    const created = await tx.testCase.create({
      data: {
        problemVersionId: versionId,
        ordinal: (last._max.ordinal ?? 0) + 1,
        isSample: test.isSample,
        input,
        expectedOutput,
      },
      select: { id: true },
    });
    await renumber(tx, versionId);
    await checkVersionSize(tx, versionId);
    return created.id;
  }, TRANSACTION);
}

/** Locks the draft that owns a test, then reads the test again under the lock. */
async function lockTestCase(tx: Transaction, testCaseId: string) {
  const where = { id: testCaseId };
  const select = { problemVersionId: true, isSample: true };
  const found = await tx.testCase.findUnique({ where, select });
  if (!found) throw notFound();
  await lockDraft(tx, found.problemVersionId);
  const test = await tx.testCase.findUnique({ where, select });
  if (!test) throw notFound();
  return test;
}

export function updateTestCase(db: Database, testCaseId: string, changes: UpdateTestCaseRequest) {
  const input = changes.input === undefined ? undefined : Buffer.from(changes.input);
  const expectedOutput =
    changes.expectedOutput === undefined ? undefined : Buffer.from(changes.expectedOutput);
  checkTestSizes(input, expectedOutput);
  return db.$transaction(async (tx) => {
    const test = await lockTestCase(tx, testCaseId);
    // Otherwise flipping the flag would reveal data that is meant to stay hidden.
    if (!test.isSample && changes.isSample === true && !(input && expectedOutput)) {
      throw new AppError(
        'VALIDATION_FAILED',
        'To make a hidden test a sample, send its input and expected output again',
      );
    }
    await tx.testCase.update({
      where: { id: testCaseId },
      data: {
        ...(changes.isSample === undefined ? {} : { isSample: changes.isSample }),
        ...(input ? { input } : {}),
        ...(expectedOutput ? { expectedOutput } : {}),
      },
      select: { id: true },
    });
    await renumber(tx, test.problemVersionId);
    await checkVersionSize(tx, test.problemVersionId);
    return testCaseId;
  }, TRANSACTION);
}

export function deleteTestCase(db: Database, testCaseId: string) {
  return db.$transaction(async (tx) => {
    const test = await lockTestCase(tx, testCaseId);
    await tx.testCase.delete({ where: { id: testCaseId }, select: { id: true } });
    await renumber(tx, test.problemVersionId);
  }, TRANSACTION);
}

/** Freezes a draft and makes it current. An already published one is only made current. */
export async function publishVersion(db: Database, versionId: string): Promise<void> {
  const found = await db.problemVersion.findUnique({
    where: { id: versionId },
    select: { problemId: true },
  });
  if (!found) throw notFound();
  await db.$transaction(async (tx) => {
    // Problem before version, the same order as everywhere else.
    await lockProblem(tx, found.problemId);
    const version = await lockVersion(tx, versionId);
    if (version.state === 'DRAFT') {
      const missing = [];
      if (!version.title.trim()) missing.push({ path: 'title', message: 'is empty' });
      if (!version.statementMd.trim()) missing.push({ path: 'statementMd', message: 'is empty' });
      const { timeLimitMs, memoryLimitMb } = version;
      if (!ProblemLimits.safeParse({ timeLimitMs, memoryLimitMb }).success) {
        missing.push({ path: 'limits', message: 'are out of range' });
      }
      if ((await tx.testCase.count({ where: { problemVersionId: versionId } })) === 0) {
        missing.push({ path: 'testCases', message: 'there are none' });
      }
      if (missing.length > 0) {
        throw new AppError('VERSION_NOT_PUBLISHABLE', 'This version cannot be published', {
          details: missing,
        });
      }
      await tx.problemVersion.update({
        where: { id: versionId },
        data: { state: 'PUBLISHED', publishedAt: new Date() },
        select: { id: true },
      });
    }
    await tx.problem.update({
      where: { id: found.problemId },
      data: { publishedVersionId: versionId },
      select: { id: true },
    });
  }, TRANSACTION);
}

export async function unpublishProblem(db: Database, problemId: string): Promise<void> {
  const { count } = await db.problem.updateMany({
    where: { id: problemId },
    data: { publishedVersionId: null },
  });
  if (count === 0) throw notFound();
}
