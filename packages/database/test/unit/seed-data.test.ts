import { MAX_EXPECTED_OUTPUT_BYTES, ProblemLimits, Slug } from '@codearbiter/shared';
import { describe, expect, it } from 'vitest';
import { SEED_PROBLEMS } from '../../src/seed-data.ts';

/** Independent solutions, so that a wrong expected output cannot slip in. */
const SOLVERS: Record<string, (words: string[]) => string> = {
  'sum-of-two': ([a = '', b = '']) => String(BigInt(a) + BigInt(b)),
  'maximum-of-list': ([, ...values]) => String(Math.max(...values.map(Number))),
  'reverse-a-word': ([word = '']) => Array.from(word).reverse().join(''),
  'count-primes': ([n = '']) => {
    let count = 0;
    for (let value = 2; value <= Number(n); value++) {
      let prime = true;
      for (let divisor = 2; divisor * divisor <= value; divisor++) {
        if (value % divisor === 0) {
          prime = false;
          break;
        }
      }
      if (prime) count++;
    }
    return String(count);
  },
};

describe('seed problems', () => {
  it('are 3 to 5 problems with valid slugs and limits', () => {
    expect(SEED_PROBLEMS.length).toBeGreaterThanOrEqual(3);
    expect(SEED_PROBLEMS.length).toBeLessThanOrEqual(5);
    for (const problem of SEED_PROBLEMS) {
      expect(Slug.safeParse(problem.slug).success).toBe(true);
      const { timeLimitMs, memoryLimitMb } = problem;
      expect(ProblemLimits.safeParse({ timeLimitMs, memoryLimitMb }).success).toBe(true);
    }
  });

  it.each(SEED_PROBLEMS)('$slug has correct sample and hidden outputs', (problem) => {
    const solve = SOLVERS[problem.slug];
    if (!solve) throw new Error('no reference solution');
    expect(problem.samples.length).toBeGreaterThan(0);
    expect(problem.hidden.length).toBeGreaterThan(0);
    for (const [input, expected] of [...problem.samples, ...problem.hidden]) {
      expect(`${solve(input.trim().split(/\s+/))}\n`).toBe(expected);
      expect(expected.length).toBeLessThan(MAX_EXPECTED_OUTPUT_BYTES);
    }
  });
});
