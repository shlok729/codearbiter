export interface SeedProblem {
  slug: string;
  title: string;
  statementMd: string;
  timeLimitMs: number;
  memoryLimitMb: number;
  samples: [input: string, expectedOutput: string][];
  hidden: [input: string, expectedOutput: string][];
}

export const SEED_PROBLEMS: SeedProblem[] = [
  {
    slug: 'sum-of-two',
    title: 'Sum of Two Integers',
    statementMd:
      'Read two integers `a` and `b` (-10^18 <= a, b <= 10^18, and their sum fits in 64 bits). Print `a + b`.',
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['1 2\n', '3\n'],
      ['-5 5\n', '0\n'],
    ],
    hidden: [
      ['1000000000 1000000000\n', '2000000000\n'],
      ['-1000000000000000000 -1\n', '-1000000000000000001\n'],
      ['0 0\n', '0\n'],
    ],
  },
  {
    slug: 'maximum-of-list',
    title: 'Maximum of a List',
    statementMd:
      'The first line holds `n` (1 <= n <= 10^5). The second holds `n` integers, each at most 10^9 in absolute value. Print the largest.',
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['3\n1 5 2\n', '5\n'],
      ['1\n-7\n', '-7\n'],
    ],
    hidden: [
      ['5\n-3 -9 -1 -4 -8\n', '-1\n'],
      ['4\n1000000000 -1000000000 0 7\n', '1000000000\n'],
      ['6\n2 2 2 2 2 2\n', '2\n'],
    ],
  },
  {
    slug: 'reverse-a-word',
    title: 'Reverse a Word',
    statementMd:
      'Read one word of lower-case letters, at most 10^5 characters long. Print it backwards.',
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['hello\n', 'olleh\n'],
      ['a\n', 'a\n'],
    ],
    hidden: [
      ['arbiter\n', 'retibra\n'],
      ['level\n', 'level\n'],
      ['abcdefghij\n', 'jihgfedcba\n'],
    ],
  },
  {
    slug: 'count-primes',
    title: 'Count the Primes',
    statementMd: 'Read `n` (0 <= n <= 10^6). Print how many primes are less than or equal to `n`.',
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    samples: [
      ['10\n', '4\n'],
      ['2\n', '1\n'],
    ],
    hidden: [
      ['0\n', '0\n'],
      ['100\n', '25\n'],
      ['1000000\n', '78498\n'],
    ],
  },
];
