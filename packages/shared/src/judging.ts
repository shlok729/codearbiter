import { z } from 'zod';
import { TestOutcome, Verdict, VerdictReason } from './enums.ts';

const KIB = 1024;
const MIB = 1024 * KIB;

/** Size limits from docs/api-contract.md. */
export const MAX_SOURCE_BYTES = 64 * KIB;
export const MAX_TEST_INPUT_BYTES = 16 * MIB;
export const MAX_EXPECTED_OUTPUT_BYTES = 8 * MIB;
export const MAX_VERSION_TEST_BYTES = 64 * MIB;

/** Limits a problem may set for one test. */
export const ProblemLimits = z.strictObject({
  timeLimitMs: z.int().min(50).max(20_000),
  memoryLimitMb: z.int().min(16).max(1024),
});
export type ProblemLimits = z.infer<typeof ProblemLimits>;

const nonNegativeInt = z.int().min(0);

export const TestResult = z.strictObject({
  ordinal: z.int().min(1),
  outcome: TestOutcome,
  /** CPU time. Null for skipped tests, or if the sandbox died before reporting. */
  timeMs: nonNegativeInt.nullable(),
  /** Peak container memory: an upper bound on the program's own use. */
  memoryKb: nonNegativeInt.nullable(),
});
export type TestResult = z.infer<typeof TestResult>;

/** The outcome of judging one submission. Never contains test data or program output. */
export const JudgeResult = z.strictObject({
  verdict: Verdict,
  verdictReason: VerdictReason.nullable(),
  /** Highest values among executed tests. */
  timeMs: nonNegativeInt.nullable(),
  memoryKb: nonNegativeInt.nullable(),
  compileOutput: z.string().nullable(),
  tests: z.array(TestResult),
});
export type JudgeResult = z.infer<typeof JudgeResult>;
