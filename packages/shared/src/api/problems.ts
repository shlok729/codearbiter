import { z } from 'zod';
import { Language } from '../enums.ts';
import { page, Uuid } from './common.ts';

export const Slug = z
  .string()
  .max(64)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'use lower-case letters, digits and single hyphens');

/** How far the signed-in user has got with a problem. */
export const ProblemStatus = z.enum(['SOLVED', 'ATTEMPTED']);
export type ProblemStatus = z.infer<typeof ProblemStatus>;

export const ProblemSummary = z.strictObject({
  id: Uuid,
  slug: z.string(),
  title: z.string(),
  timeLimitMs: z.int(),
  memoryLimitMb: z.int(),
  /** Absent for visitors. Null before the signed-in user has submitted anything. */
  userStatus: ProblemStatus.nullable().optional(),
});
export type ProblemSummary = z.infer<typeof ProblemSummary>;

export const ProblemList = page(ProblemSummary);

export const SampleTest = z.strictObject({
  ordinal: z.int().min(1),
  input: z.string(),
  expectedOutput: z.string(),
});

/** What anyone may see. It never mentions hidden tests, not even their number. */
export const ProblemDetail = z.strictObject({
  ...ProblemSummary.shape,
  statementMd: z.string(),
  languages: z.array(Language),
  samples: z.array(SampleTest),
});
export type ProblemDetail = z.infer<typeof ProblemDetail>;
