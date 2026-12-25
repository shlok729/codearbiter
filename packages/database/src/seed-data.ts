type SeedCase = [input: string, expectedOutput: string];

export interface SeedProblem {
  slug: string;
  title: string;
  statementMd: string;
  timeLimitMs: number;
  memoryLimitMb: number;
  samples: SeedCase[];
  hidden: SeedCase[];
}

// Large tests are generated, so that their expected outputs follow from how
// they are built. The same input is made every time.
const lines = (...rows: (string | number)[]) => rows.map((row) => `${row}\n`).join('');
const range = (count: number, value: (index: number) => number) =>
  Array.from({ length: count }, (_, index) => value(index));

/** `count` even numbers and one odd one, so that only one pair has an odd sum. */
function oneOddPair(count: number): SeedCase {
  const values = range(count, (i) => ((i * 7919) % count) * 2);
  values.splice(700, 0, 12345);
  const partner = values.indexOf(2024);
  const [first, second] = [Math.min(partner, 700), Math.max(partner, 700)];
  return [lines(`${values.length} ${12345 + 2024}`, values.join(' ')), lines(`${first} ${second}`)];
}

/** `runs` blocks of equal values 0, 10, 20 and so on, each `length` long. */
function runsOfValues(runs: number, length: number): SeedCase {
  const values = range(runs * length, (i) => Math.floor(i / length) * 10);
  const queries = [0, (runs - 1) * 10, 70, 75, -1];
  const answer = (query: number) =>
    query >= 0 && query < runs * 10 && query % 10 === 0
      ? `${(query / 10) * length} ${(query / 10 + 1) * length - 1}`
      : '-1 -1';
  return [
    lines(`${values.length} ${queries.length}`, values.join(' '), ...queries),
    lines(...queries.map(answer)),
  ];
}

/** A chain of overlapping intervals, listed from last to first. */
function overlappingChain(count: number): SeedCase {
  const rows = range(count, (i) => (count - 1 - i) * 5).map((start) => `${start} ${start + 7}`);
  return [lines(count, ...rows), lines(1, `0 ${(count - 1) * 5 + 7}`)];
}

/** Falling blocks that rise from one to the next: one element from each. */
function fallingBlocks(blocks: number, length: number): SeedCase {
  const values = range(blocks * length, (i) => Math.floor(i / length) * 1000 - (i % length));
  return [lines(values.length, values.join(' ')), lines(blocks)];
}

/**
 * Open rows joined by one gap at alternating ends. A path may cut each corner
 * diagonally, which saves a cell at both ends of every open row.
 */
function winding(size: number): SeedCase {
  const rows = range(size, (row) => row).map((row) => {
    if (row % 2 === 0) return '0'.repeat(size);
    const gap = row % 4 === 1 ? size - 1 : 0;
    return `${'1'.repeat(gap)}0${'1'.repeat(size - 1 - gap)}`;
  });
  // Requires an even number of walls, so that the last row is entered on the left.
  const walls = (size - 1) / 2;
  const cells = 2 * (size - 1) + (walls - 1) * (size - 2) + walls;
  return [lines(`${size} ${size}`, ...rows), lines(cells)];
}

/** Course i needs course i - 1. With `ring`, the first also needs the last. */
function chain(count: number, ring: boolean): SeedCase {
  const edges = range(count - 1, (i) => i + 1).map((i) => `${i} ${i - 1}`);
  if (ring) edges.push(`0 ${count - 1}`);
  return [lines(`${count} ${edges.length}`, ...edges), lines(ring ? 'NO' : 'YES')];
}

const statement = (...parts: string[]) => parts.join('\n\n');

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
  {
    slug: 'two-sum',
    title: 'Two Sum',
    statementMd: statement(
      'You are given `n` integers and a `target`. Find the two elements, at different positions, whose sum is `target`.',
      'Every test has **exactly one** such pair.',
      '## Input',
      'The first line holds `n` and `target`. The second holds the `n` integers `a_0 ... a_(n-1)`.',
      '## Output',
      'Print the two positions, counted **from 0**, the smaller first, separated by a space.',
      '## Constraints',
      '- `2 ≤ n ≤ 10^5`\n- `-10^9 ≤ a_i ≤ 10^9`\n- `-2·10^9 ≤ target ≤ 2·10^9`',
    ),
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['4 9\n2 7 11 15\n', '0 1\n'],
      ['3 6\n3 2 4\n', '1 2\n'],
    ],
    hidden: [
      ['2 -3\n-1 -2\n', '0 1\n'],
      ['4 6\n3 1 9 3\n', '0 3\n'],
      ['5 0\n-8 5 2 8 11\n', '0 3\n'],
      ['4 2000000000\n1000000000 -1000000000 5 1000000000\n', '0 3\n'],
      ['5 -2000000000\n7 -1000000000 1000000000 -1000000000 0\n', '1 3\n'],
      oneOddPair(1500),
    ],
  },
  {
    slug: 'binary-search-range',
    title: 'Binary Search (First & Last Position)',
    statementMd: statement(
      'You are given an array sorted in non-decreasing order, and `q` queries. For each query value `x`, find the first and the last position at which `x` occurs.',
      '## Input',
      'The first line holds `n` and `q`. The second holds the `n` sorted integers. Each of the next `q` lines holds one value `x`.',
      '## Output',
      'For each query, print the first and last position, counted **from 0**, on a line of its own. Print `-1 -1` if `x` does not occur.',
      '## Constraints',
      '- `1 ≤ n, q ≤ 10^5`\n- `-10^9 ≤ a_i, x ≤ 10^9`\n- `a_0 ≤ a_1 ≤ ... ≤ a_(n-1)`',
    ),
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['6 2\n5 7 7 8 8 10\n8\n6\n', '3 4\n-1 -1\n'],
      ['5 3\n1 2 2 2 3\n2\n1\n3\n', '1 3\n0 0\n4 4\n'],
    ],
    hidden: [
      ['1 1\n4\n4\n', '0 0\n'],
      ['1 2\n4\n3\n5\n', '-1 -1\n-1 -1\n'],
      ['7 1\n2 2 2 2 2 2 2\n2\n', '0 6\n'],
      ['4 3\n-9 -5 -5 0\n-9\n-5\n0\n', '0 0\n1 2\n3 3\n'],
      ['3 4\n-1000000000 0 1000000000\n-1000000000\n1000000000\n999999999\n1\n', '0 0\n2 2\n-1 -1\n-1 -1\n'],
      runsOfValues(40, 50),
    ],
  },
  {
    slug: 'valid-parentheses',
    title: 'Valid Parentheses',
    statementMd: statement(
      'A string of brackets is **valid** if every opening bracket is closed by a bracket of the same kind, and brackets close in the reverse of the order they opened in.',
      '## Input',
      'One line holding the string. It contains only the characters `()[]{}`.',
      '## Output',
      'Print `YES` if the string is valid, and `NO` otherwise.',
      '## Constraints',
      '- `1 ≤ length ≤ 10^5`',
    ),
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['()[]{}\n', 'YES\n'],
      ['([)]\n', 'NO\n'],
    ],
    hidden: [
      ['(\n', 'NO\n'],
      [')))\n', 'NO\n'],
      ['{[()()]}\n', 'YES\n'],
      ['(()\n', 'NO\n'],
      ['())(\n', 'NO\n'],
      [`${'([{'.repeat(700)}${'}])'.repeat(700)}\n`, 'YES\n'],
      [`${'([{'.repeat(700)}${'}])'.repeat(699)}}]]\n`, 'NO\n'],
    ],
  },
  {
    slug: 'merge-intervals',
    title: 'Merge Intervals',
    statementMd: statement(
      'You are given `n` closed intervals `[start, end]`. Merge all intervals that share at least one point, and print what is left.',
      'Intervals that only touch, such as `[1, 4]` and `[4, 5]`, **are** merged. `[1, 2]` and `[3, 4]` share no point and stay apart.',
      '## Input',
      'The first line holds `n`. Each of the next `n` lines holds `start` and `end`.',
      '## Output',
      'Print the number of merged intervals, then one `start end` line for each, ordered by `start`.',
      '## Constraints',
      '- `1 ≤ n ≤ 10^5`\n- `-10^9 ≤ start ≤ end ≤ 10^9`',
    ),
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['4\n1 3\n2 6\n8 10\n15 18\n', '3\n1 6\n8 10\n15 18\n'],
      ['2\n1 4\n4 5\n', '1\n1 5\n'],
    ],
    hidden: [
      ['1\n5 5\n', '1\n5 5\n'],
      ['3\n4 5\n1 10\n2 3\n', '1\n1 10\n'],
      ['3\n5 6\n3 4\n1 2\n', '3\n1 2\n3 4\n5 6\n'],
      ['4\n-10 -7\n0 0\n-8 -2\n-1 0\n', '2\n-10 -2\n-1 0\n'],
      ['3\n2 3\n2 3\n2 3\n', '1\n2 3\n'],
      ['3\n0 1000000000\n-1000000000 0\n5 6\n', '1\n-1000000000 1000000000\n'],
      overlappingChain(600),
    ],
  },
  {
    slug: 'coin-change',
    title: 'Coin Change (Minimum Coins)',
    statementMd: statement(
      'You have coins of `n` values, as many of each as you like. Find the fewest coins that add up to exactly `amount`.',
      '## Input',
      'The first line holds `n` and `amount`. The second holds the `n` coin values.',
      '## Output',
      'Print the smallest number of coins, or `-1` if `amount` cannot be made.',
      '## Constraints',
      '- `1 ≤ n ≤ 100`\n- `1 ≤ coin ≤ 10^4`\n- `0 ≤ amount ≤ 10^4`',
    ),
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['3 11\n1 2 5\n', '3\n'],
      ['1 3\n2\n', '-1\n'],
    ],
    hidden: [
      ['2 0\n3 7\n', '0\n'],
      // Taking the largest coin first gives three.
      ['3 6\n1 3 4\n', '2\n'],
      ['2 3\n5 10\n', '-1\n'],
      ['3 9999\n2 4 6\n', '-1\n'],
      ['1 10000\n1\n', '10000\n'],
      ['4 6249\n186 419 83 408\n', '20\n'],
      ['3 10000\n9999 5000 1\n', '2\n'],
    ],
  },
  {
    slug: 'longest-increasing-subsequence',
    title: 'Longest Increasing Subsequence',
    statementMd: statement(
      'Find the length of the longest **strictly** increasing subsequence of a list. A subsequence keeps the order of the list, but may skip elements.',
      '## Input',
      'The first line holds `n`. The second holds the `n` integers.',
      '## Output',
      'Print the length.',
      '## Constraints',
      '- `1 ≤ n ≤ 10^5`\n- `-10^9 ≤ a_i ≤ 10^9`',
    ),
    timeLimitMs: 1000,
    memoryLimitMb: 256,
    samples: [
      ['8\n10 9 2 5 3 7 101 18\n', '4\n'],
      ['6\n0 1 0 3 2 3\n', '4\n'],
    ],
    hidden: [
      ['1\n-42\n', '1\n'],
      ['5\n7 7 7 7 7\n', '1\n'],
      ['5\n5 4 3 2 1\n', '1\n'],
      ['5\n-5 -4 -10 -3 -2\n', '4\n'],
      ['4\n-1000000000 1000000000 0 1\n', '3\n'],
      [lines(1000, range(1000, (i) => i - 500).join(' ')), '1000\n'],
      fallingBlocks(40, 50),
    ],
  },
  {
    slug: 'shortest-path-binary-grid',
    title: 'Shortest Path in a Binary Grid',
    statementMd: statement(
      'A grid has open cells `0` and blocked cells `1`. Find a shortest path of open cells from the top left corner to the bottom right corner. A step goes to any of the **8** neighbouring cells, diagonals included.',
      '## Input',
      'The first line holds the number of rows `r` and columns `c`. Each of the next `r` lines holds `c` characters, each `0` or `1`, without spaces.',
      '## Output',
      'Print the number of **cells** on a shortest path, counting both ends, or `-1` if there is none.',
      '## Constraints',
      '- `1 ≤ r, c ≤ 200`',
    ),
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    samples: [
      ['2 2\n01\n10\n', '2\n'],
      ['3 3\n000\n110\n110\n', '4\n'],
    ],
    hidden: [
      ['1 1\n0\n', '1\n'],
      ['1 1\n1\n', '-1\n'],
      ['2 2\n10\n00\n', '-1\n'],
      ['2 3\n000\n001\n', '-1\n'],
      ['1 6\n000000\n', '6\n'],
      ['3 4\n0000\n1111\n0000\n', '-1\n'],
      [lines('50 60', ...range(50, (row) => row).map(() => '0'.repeat(60))), '60\n'],
      winding(41),
    ],
  },
  {
    slug: 'course-schedule',
    title: 'Course Schedule',
    statementMd: statement(
      'There are `n` courses, numbered `0` to `n - 1`, and `m` requirements. A requirement `a b` means that course `b` must be finished before course `a` can be taken.',
      'Can all courses be finished?',
      '## Input',
      'The first line holds `n` and `m`. Each of the next `m` lines holds one requirement `a b`.',
      '## Output',
      'Print `YES` if every course can be finished, and `NO` otherwise.',
      '## Constraints',
      '- `1 ≤ n ≤ 10^5`\n- `0 ≤ m ≤ 2·10^5`\n- `0 ≤ a, b < n`\n- A requirement may be listed more than once.',
    ),
    timeLimitMs: 2000,
    memoryLimitMb: 256,
    samples: [
      ['2 1\n1 0\n', 'YES\n'],
      ['2 2\n1 0\n0 1\n', 'NO\n'],
    ],
    hidden: [
      ['5 0\n', 'YES\n'],
      ['1 1\n0 0\n', 'NO\n'],
      ['4 5\n1 0\n2 0\n3 1\n3 2\n3 2\n', 'YES\n'],
      // The cycle is in a part that course 0 does not reach.
      ['6 4\n1 0\n3 2\n4 3\n2 4\n', 'NO\n'],
      chain(800, false),
      chain(800, true),
    ],
  },
];
