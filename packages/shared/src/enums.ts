import { z } from 'zod';

// Values match the database enums in docs/data-model.md.

export const Language = z.enum(['CPP20', 'JAVA', 'PYTHON']);
export type Language = z.infer<typeof Language>;

export const RunStatus = z.enum(['QUEUED', 'COMPILING', 'JUDGING', 'COMPLETED']);
export type RunStatus = z.infer<typeof RunStatus>;

export const Verdict = z.enum(['AC', 'WA', 'TLE', 'MLE', 'RE', 'CE', 'IE']);
export type Verdict = z.infer<typeof Verdict>;

export const TestOutcome = z.enum(['AC', 'WA', 'TLE', 'MLE', 'RE', 'SKIPPED']);
export type TestOutcome = z.infer<typeof TestOutcome>;

export const VerdictReason = z.enum(['OUTPUT_LIMIT', 'COMPILE_LIMIT']);
export type VerdictReason = z.infer<typeof VerdictReason>;
