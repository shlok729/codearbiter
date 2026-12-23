import { z } from 'zod';
import { ProblemLimits } from '../judging.ts';
import { page, StoredText, Timestamp, UnicodeText, Uuid } from './common.ts';
import { Slug } from './problems.ts';

export const VersionState = z.enum(['DRAFT', 'PUBLISHED']);
export type VersionState = z.infer<typeof VersionState>;

const Title = StoredText.max(200);
const Statement = StoredText.max(100_000);

export const CreateProblemRequest = z.strictObject({ slug: Slug, title: Title.default('') });

export const UpdateVersionRequest = z
  .strictObject({
    title: Title,
    statementMd: Statement,
    ...ProblemLimits.shape,
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0, 'nothing to change');
export type UpdateVersionRequest = z.infer<typeof UpdateVersionRequest>;

/** Test data is UTF-8 text. The server assigns ordinals, with samples first. */
export const CreateTestCaseRequest = z.strictObject({
  isSample: z.boolean(),
  input: UnicodeText,
  expectedOutput: UnicodeText,
});
export type CreateTestCaseRequest = z.infer<typeof CreateTestCaseRequest>;

/** Making a hidden test a sample needs both texts again, so that it cannot be read back. */
export const UpdateTestCaseRequest = CreateTestCaseRequest.partial().refine(
  (body) => Object.keys(body).length > 0,
  'nothing to change',
);
export type UpdateTestCaseRequest = z.infer<typeof UpdateTestCaseRequest>;

const testMetadata = {
  id: Uuid,
  ordinal: z.int().min(1),
  inputBytes: z.int().min(0),
  expectedOutputBytes: z.int().min(0),
  inputSha256: z.string(),
  expectedOutputSha256: z.string(),
};

/** Hidden tests are write-only: their data never leaves the API, even for admins. */
export const AdminTestCase = z.discriminatedUnion('isSample', [
  z.strictObject({
    ...testMetadata,
    isSample: z.literal(true),
    input: z.string(),
    expectedOutput: z.string(),
  }),
  z.strictObject({ ...testMetadata, isSample: z.literal(false) }),
]);
export type AdminTestCase = z.infer<typeof AdminTestCase>;

export const AdminVersionSummary = z.strictObject({
  id: Uuid,
  versionNumber: z.int().min(1),
  state: VersionState,
  title: z.string(),
  createdAt: Timestamp,
  publishedAt: Timestamp.nullable(),
});

export const AdminVersion = z.strictObject({
  ...AdminVersionSummary.shape,
  problemId: Uuid,
  statementMd: z.string(),
  timeLimitMs: z.int(),
  memoryLimitMb: z.int(),
  testCases: z.array(AdminTestCase),
});
export type AdminVersion = z.infer<typeof AdminVersion>;

export const AdminProblem = z.strictObject({
  id: Uuid,
  slug: z.string(),
  publishedVersionId: Uuid.nullable(),
  createdAt: Timestamp,
  versions: z.array(AdminVersionSummary),
});
export type AdminProblem = z.infer<typeof AdminProblem>;

export const AdminProblemList = page(AdminProblem);
