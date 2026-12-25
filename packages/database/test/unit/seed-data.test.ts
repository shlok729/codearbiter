import { MAX_EXPECTED_OUTPUT_BYTES, ProblemLimits, Slug } from '@codearbiter/shared';
import { describe, expect, it } from 'vitest';
import { SEED_PROBLEMS } from '../../src/seed-data.ts';

/** Fails a test whose input breaks what the statement promises. */
function must(holds: boolean, what: string): void {
  if (!holds) throw new Error(`the input breaks a constraint: ${what}`);
}

const within = (values: number[], least: number, most: number) =>
  values.every((value) => Number.isInteger(value) && value >= least && value <= most);

/**
 * Independent solutions, so that a wrong expected output cannot slip in. They
 * are written for clarity, mostly as brute force, not as model answers.
 */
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
  'two-sum': (words) => {
    const [n = 0, target = 0, ...values] = words.map(Number);
    must(values.length === n && n >= 2 && n <= 1e5, 'n');
    must(within(values, -1e9, 1e9) && within([target], -2e9, 2e9), 'values');
    const pairs = values.flatMap((first, i) =>
      values.flatMap((second, j) => (j > i && first + second === target ? [`${i} ${j}`] : [])),
    );
    must(pairs.length === 1, 'exactly one pair');
    return pairs.join();
  },
  'binary-search-range': (words) => {
    const [n = 0, q = 0, ...rest] = words.map(Number);
    const values = rest.slice(0, n);
    const queries = rest.slice(n);
    must(values.length === n && queries.length === q && n >= 1 && q >= 1, 'n and q');
    must(within(rest, -1e9, 1e9), 'values');
    must(values.every((value, i) => i === 0 || value >= (values[i - 1] ?? 0)), 'sorted');
    return queries.map((x) => `${values.indexOf(x)} ${values.lastIndexOf(x)}`).join('\n');
  },
  'valid-parentheses': ([word = '']) => {
    must(/^[()[\]{}]{1,100000}$/.test(word), 'characters and length');
    let left = word;
    let before = '';
    while (left !== before) {
      before = left;
      left = left.replace(/\(\)|\[\]|\{\}/g, '');
    }
    return left === '' ? 'YES' : 'NO';
  },
  'merge-intervals': (words) => {
    const [n = 0, ...numbers] = words.map(Number);
    must(numbers.length === 2 * n && n >= 1, 'n');
    must(within(numbers, -1e9, 1e9), 'values');
    // A sweep over the ends. At one point, starts come first, so touching merges.
    const events: [at: number, change: number][] = [];
    for (let i = 0; i < n; i++) {
      const [start = 0, end = 0] = numbers.slice(2 * i, 2 * i + 2);
      must(start <= end, 'start <= end');
      events.push([start, 1], [end, -1]);
    }
    events.sort(([a, x], [b, y]) => a - b || y - x);
    const merged: string[] = [];
    let open = 0;
    let from = 0;
    for (const [at, change] of events) {
      if (open === 0) from = at;
      open += change;
      if (open === 0) merged.push(`${from} ${at}`);
    }
    return [merged.length, ...merged].join('\n');
  },
  'coin-change': (words) => {
    const [n = 0, amount = -1, ...coins] = words.map(Number);
    must(coins.length === n && n >= 1 && n <= 100, 'n');
    must(within(coins, 1, 1e4) && within([amount], 0, 1e4), 'values');
    // Breadth first: every total reachable with one more coin than the last.
    const seen = new Set([0]);
    let frontier = [0];
    for (let used = 0; frontier.length > 0; used++) {
      if (seen.has(amount)) return String(frontier.includes(amount) ? used : -1);
      const next: number[] = [];
      for (const total of frontier) {
        for (const coin of coins) {
          const sum = total + coin;
          if (sum <= amount && !seen.has(sum)) {
            seen.add(sum);
            next.push(sum);
          }
        }
      }
      frontier = next;
    }
    return '-1';
  },
  'longest-increasing-subsequence': (words) => {
    const [n = 0, ...values] = words.map(Number);
    must(values.length === n && n >= 1, 'n');
    must(within(values, -1e9, 1e9), 'values');
    // The longest one ending at each element.
    const longest: number[] = [];
    values.forEach((value, i) => {
      let best = 0;
      for (let j = 0; j < i; j++) {
        if ((values[j] ?? 0) < value) best = Math.max(best, longest[j] ?? 0);
      }
      longest.push(best + 1);
    });
    return String(Math.max(...longest));
  },
  'shortest-path-binary-grid': ([r = '', c = '', ...grid]) => {
    const [rows, columns] = [Number(r), Number(c)];
    must(within([rows, columns], 1, 200) && grid.length === rows, 'size');
    must(grid.every((row) => row.length === columns && /^[01]+$/.test(row)), 'cells');
    // Improve every distance until nothing changes.
    const distance = grid.map((row) => Array.from(row, () => Infinity));
    let changed = true;
    while (changed) {
      changed = false;
      for (let y = 0; y < rows; y++) {
        for (let x = 0; x < columns; x++) {
          if (grid[y]?.[x] !== '0') continue;
          let best = y === 0 && x === 0 ? 1 : Infinity;
          for (const dy of [-1, 0, 1]) {
            for (const dx of [-1, 0, 1]) {
              if (dy !== 0 || dx !== 0) best = Math.min(best, (distance[y + dy]?.[x + dx] ?? Infinity) + 1);
            }
          }
          const line = distance[y];
          if (line && best < (line[x] ?? Infinity)) {
            line[x] = best;
            changed = true;
          }
        }
      }
    }
    const end = distance[rows - 1]?.[columns - 1] ?? Infinity;
    return String(end === Infinity ? -1 : end);
  },
  'course-schedule': (words) => {
    const [n = 0, m = 0, ...numbers] = words.map(Number);
    must(numbers.length === 2 * m && n >= 1 && n <= 1e5 && m <= 2e5, 'n and m');
    must(within(numbers, 0, n - 1), 'courses');
    // Finish every course that waits for nothing, until none is left to finish.
    let waiting = Array.from({ length: m }, (_, i) => numbers.slice(2 * i, 2 * i + 2));
    const finished = new Set<number>();
    let before = -1;
    while (finished.size > before) {
      before = finished.size;
      waiting = waiting.filter(([, needed = 0]) => !finished.has(needed));
      const blocked = new Set(waiting.map(([course]) => course));
      for (let course = 0; course < n; course++) if (!blocked.has(course)) finished.add(course);
    }
    return finished.size === n ? 'YES' : 'NO';
  },
};

describe('seed problems', () => {
  it('are 12 problems with different slugs and valid limits', () => {
    expect(SEED_PROBLEMS).toHaveLength(12);
    expect(new Set(SEED_PROBLEMS.map((problem) => problem.slug)).size).toBe(12);
    for (const problem of SEED_PROBLEMS) {
      expect(Slug.safeParse(problem.slug).success).toBe(true);
      const { timeLimitMs, memoryLimitMb } = problem;
      expect(ProblemLimits.safeParse({ timeLimitMs, memoryLimitMb }).success).toBe(true);
    }
  });

  it.each(SEED_PROBLEMS)('$slug has correct sample and hidden outputs', (problem) => {
    const solve = SOLVERS[problem.slug];
    if (!solve) throw new Error('no reference solution');
    expect(problem.samples).toHaveLength(2);
    expect(problem.hidden.length).toBeGreaterThanOrEqual(3);
    expect(problem.hidden.length).toBeLessThanOrEqual(8);
    for (const [input, expected] of [...problem.samples, ...problem.hidden]) {
      expect(`${solve(input.trim().split(/\s+/))}\n`).toBe(expected);
      expect(expected.length).toBeLessThan(MAX_EXPECTED_OUTPUT_BYTES);
    }
  });
});
