import { type Database } from '@codearbiter/database';
import type { AdminProblem, AdminTestCase, AdminVersion } from '@codearbiter/shared';
import { notFound } from '../errors.ts';

export const PROBLEM_FIELDS = {
  id: true,
  slug: true,
  publishedVersionId: true,
  createdAt: true,
  versions: {
    orderBy: { versionNumber: 'asc' },
    select: {
      id: true,
      versionNumber: true,
      state: true,
      title: true,
      createdAt: true,
      publishedAt: true,
    },
  },
} as const;

type ProblemRow = NonNullable<Awaited<ReturnType<typeof findProblem>>>;

function findProblem(db: Database, id: string) {
  return db.problem.findUnique({ where: { id }, select: PROBLEM_FIELDS });
}

export function toAdminProblem(row: ProblemRow): AdminProblem {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    versions: row.versions.map((version) => ({
      ...version,
      createdAt: version.createdAt.toISOString(),
      publishedAt: version.publishedAt?.toISOString() ?? null,
    })),
  };
}

export async function problemView(db: Database, id: string): Promise<AdminProblem> {
  const row = await findProblem(db, id);
  if (!row) throw notFound();
  return toAdminProblem(row);
}

interface TestCaseRow {
  id: string;
  ordinal: number;
  is_sample: boolean;
  input: Uint8Array | null;
  expected_output: Uint8Array | null;
  input_bytes: number;
  expected_output_bytes: number;
  input_sha256: string;
  expected_output_sha256: string;
}

/**
 * Sizes and hashes are computed by PostgreSQL, and data is selected for sample
 * tests only, so hidden data never reaches this process.
 */
async function testCases(
  db: Database,
  by: { versionId: string } | { testCaseId: string },
): Promise<AdminTestCase[]> {
  const versionId = 'versionId' in by ? by.versionId : null;
  const testCaseId = 'testCaseId' in by ? by.testCaseId : null;
  const rows = await db.$queryRaw<TestCaseRow[]>`
    SELECT id, ordinal, is_sample,
           CASE WHEN is_sample THEN input END AS input,
           CASE WHEN is_sample THEN expected_output END AS expected_output,
           octet_length(input) AS input_bytes,
           octet_length(expected_output) AS expected_output_bytes,
           encode(sha256(input), 'hex') AS input_sha256,
           encode(sha256(expected_output), 'hex') AS expected_output_sha256
    FROM test_cases
    WHERE problem_version_id = ${versionId}::uuid OR id = ${testCaseId}::uuid
    ORDER BY ordinal`;

  return rows.map((row) => {
    const metadata = {
      id: row.id,
      ordinal: row.ordinal,
      inputBytes: row.input_bytes,
      expectedOutputBytes: row.expected_output_bytes,
      inputSha256: row.input_sha256,
      expectedOutputSha256: row.expected_output_sha256,
    };
    if (!row.is_sample) return { ...metadata, isSample: false };
    return {
      ...metadata,
      isSample: true,
      input: Buffer.from(row.input ?? []).toString(),
      expectedOutput: Buffer.from(row.expected_output ?? []).toString(),
    };
  });
}

export async function testCaseView(db: Database, testCaseId: string): Promise<AdminTestCase> {
  const [test] = await testCases(db, { testCaseId });
  if (!test) throw notFound();
  return test;
}

export async function versionView(db: Database, versionId: string): Promise<AdminVersion> {
  const version = await db.problemVersion.findUnique({
    where: { id: versionId },
    select: {
      id: true,
      problemId: true,
      versionNumber: true,
      state: true,
      title: true,
      statementMd: true,
      timeLimitMs: true,
      memoryLimitMb: true,
      createdAt: true,
      publishedAt: true,
    },
  });
  if (!version) throw notFound();
  return {
    ...version,
    createdAt: version.createdAt.toISOString(),
    publishedAt: version.publishedAt?.toISOString() ?? null,
    testCases: await testCases(db, { versionId }),
  };
}
