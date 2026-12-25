import { z } from 'zod';
import { Language, RunStatus, TestOutcome, Verdict, VerdictReason } from '../enums.ts';
import { page, PageQuery, StoredText, Timestamp, Uuid } from './common.ts';

/** Visible ASCII, so that the key survives any HTTP client unchanged. */
export const IdempotencyKey = z.string().regex(/^[!-~]{1,200}$/, 'use 1 to 200 visible characters');

/** The API also limits `sourceCode` to MAX_SOURCE_BYTES of UTF-8. */
export const CreateSubmissionRequest = z.strictObject({
  problemId: Uuid,
  language: Language,
  sourceCode: StoredText.min(1),
});
export type CreateSubmissionRequest = z.infer<typeof CreateSubmissionRequest>;

export const CreateSubmissionResponse = z.strictObject({
  submissionId: Uuid,
  judgeRunId: Uuid,
  status: RunStatus,
});
export type CreateSubmissionResponse = z.infer<typeof CreateSubmissionResponse>;

const metrics = {
  ordinal: z.int().min(1),
  outcome: TestOutcome,
  timeMs: z.int().optional(),
  memoryKb: z.int().optional(),
};

/** Only the sample variant has room for program output. Both reject unknown fields. */
export const SubmissionTest = z.discriminatedUnion('sample', [
  z.strictObject({ ...metrics, sample: z.literal(true), stdoutExcerpt: z.string().optional() }),
  z.strictObject({ ...metrics, sample: z.literal(false) }),
]);
export type SubmissionTest = z.infer<typeof SubmissionTest>;

const summary = {
  id: Uuid,
  problem: z.strictObject({ id: Uuid, slug: z.string(), title: z.string() }),
  language: Language,
  status: RunStatus,
  verdict: Verdict.nullable(),
  verdictReason: VerdictReason.nullable(),
  timeMs: z.int().nullable(),
  memoryKb: z.int().nullable(),
  createdAt: Timestamp,
};

export const SubmissionView = z.strictObject({
  ...summary,
  sourceCode: z.string(),
  compileOutput: z.string().nullable(),
  rejudgeInProgress: z.boolean(),
  tests: z.array(SubmissionTest),
});
export type SubmissionView = z.infer<typeof SubmissionView>;

/** What the event stream sends: the full view, without the source. */
export const SubmissionEvent = SubmissionView.omit({ sourceCode: true });
export type SubmissionEvent = z.infer<typeof SubmissionEvent>;

export const SubmissionSummary = z.strictObject(summary);
export type SubmissionSummary = z.infer<typeof SubmissionSummary>;

export const SubmissionList = page(SubmissionSummary);

export const MySubmissionsQuery = z.strictObject({
  ...PageQuery.shape,
  problemId: Uuid.optional(),
  /** The verdict of the current run. */
  verdict: Verdict.optional(),
  language: Language.optional(),
});
