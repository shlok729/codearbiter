import { describe, expect, it } from 'vitest';
import { JudgeResult, ProblemLimits } from '../src/index.ts';

describe('ProblemLimits', () => {
  it('accepts values inside the bounds', () => {
    expect(ProblemLimits.parse({ timeLimitMs: 1000, memoryLimitMb: 256 })).toEqual({
      timeLimitMs: 1000,
      memoryLimitMb: 256,
    });
  });

  it.each([
    { timeLimitMs: 0, memoryLimitMb: 256 },
    { timeLimitMs: 1000.5, memoryLimitMb: 256 },
    { timeLimitMs: 1000, memoryLimitMb: 8 },
    { timeLimitMs: 1000, memoryLimitMb: 1_000_000 },
    { timeLimitMs: '1000', memoryLimitMb: 256 },
    { timeLimitMs: 1000, memoryLimitMb: 256, extra: true },
  ])('rejects %j', (limits) => {
    expect(ProblemLimits.safeParse(limits).success).toBe(false);
  });
});

describe('JudgeResult', () => {
  it('rejects unknown fields, so program output cannot be attached by accident', () => {
    const result = {
      verdict: 'AC',
      verdictReason: null,
      timeMs: 1,
      memoryKb: 1,
      compileOutput: null,
      tests: [{ ordinal: 1, outcome: 'AC', timeMs: 1, memoryKb: 1 }],
    };
    expect(JudgeResult.safeParse(result).success).toBe(true);
    expect(JudgeResult.safeParse({ ...result, stdout: 'secret' }).success).toBe(false);
    const leaky = { ...result, tests: [{ ...result.tests[0], stderr: 'secret' }] };
    expect(JudgeResult.safeParse(leaky).success).toBe(false);
  });
});
