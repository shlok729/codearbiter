import type { Language, ProblemLimits, Verdict, VerdictReason } from '@codearbiter/shared';
import type { JudgeRequest } from '../../src/index.ts';
import { submission } from './sandbox.ts';

export interface Fixture {
  name: string;
  verdict: Verdict;
  reason?: VerdictReason;
  request: () => JudgeRequest;
}

const SUM = '#include <iostream>\nint main(){long long a,b; std::cin>>a>>b; std::cout<<a+b<<"\\n";}';

const CPP: Fixture[] = [
  {
    name: 'a correct program',
    verdict: 'AC',
    request: () => submission(SUM, [['1 2', '3\n'], ['5 -9', '-4\n']]),
  },
  {
    name: 'a wrong answer',
    verdict: 'WA',
    request: () => submission(SUM, [['1 2', '4\n']]),
  },
  {
    name: 'an infinite loop',
    verdict: 'TLE',
    request: () => submission('int main(){for(volatile int i=0;;)i=i+1;}', [['', '']], { timeLimitMs: 200 }),
  },
  {
    name: 'allocation beyond the limit',
    verdict: 'MLE',
    request: () =>
      submission(
        '#include <cstdlib>\n#include <cstring>\nint main(){for(;;)memset(malloc(1<<20),1,1<<20);}',
        [['', '']],
        { memoryLimitMb: 64 },
      ),
  },
  {
    name: 'unbounded recursion',
    verdict: 'MLE',
    request: () =>
      submission(
        'int f(volatile int n){volatile int a[64]; a[n%64]=n; return f(n+1)+a[n%64];}\nint main(){return f(0);}',
        [['', '']],
        { memoryLimitMb: 64 },
      ),
  },
  {
    name: 'a segmentation fault',
    verdict: 'RE',
    request: () => submission('int main(){volatile int*p=nullptr; *p=1;}', [['', '']]),
  },
  {
    name: 'a non-zero exit after correct output',
    verdict: 'RE',
    request: () => submission('#include <cstdio>\nint main(){puts("3"); return 127;}', [['', '3\n']]),
  },
  {
    name: 'a compile error',
    verdict: 'CE',
    request: () => submission('int main() { return x; }', [['', '']]),
  },
];

/** The same eight situations in another language. */
function fixtures(
  language: Language,
  programs: {
    sum: string;
    loop: string;
    grow: string;
    recurse: string;
    crash: string;
    exit: string;
    broken: string;
  },
): Fixture[] {
  const fixture = (
    name: string,
    verdict: Verdict,
    source: string,
    tests: [string, string][] = [['', '']],
    limits: Partial<ProblemLimits> = {},
  ): Fixture => ({
    name: `${name} in ${language}`,
    verdict,
    request: () => submission(source, tests, limits, language),
  });
  return [
    fixture('a correct program', 'AC', programs.sum, [['1 2', '3\n'], ['5 -9', '-4\n']]),
    fixture('a wrong answer', 'WA', programs.sum, [['1 2', '4\n']]),
    fixture('an infinite loop', 'TLE', programs.loop, undefined, { timeLimitMs: 200 }),
    fixture('allocation beyond the limit', 'MLE', programs.grow, undefined, { memoryLimitMb: 64 }),
    // Both languages stop recursion themselves, so it is a crash and not MLE.
    fixture('unbounded recursion', 'RE', programs.recurse),
    fixture('an uncaught error', 'RE', programs.crash),
    fixture('a non-zero exit after correct output', 'RE', programs.exit, [['', '3\n']]),
    fixture('a compile error', 'CE', programs.broken),
  ];
}

const main = (body: string) =>
  `import java.util.*;\npublic class Main {\n  public static void main(String[] args) throws Exception { ${body} }\n}`;

const JAVA = fixtures('JAVA', {
  sum: main('var in = new Scanner(System.in); System.out.println(in.nextLong() + in.nextLong());'),
  loop: main('for (;;) {}'),
  grow: main('var kept = new ArrayList<byte[]>(); for (;;) kept.add(new byte[1 << 20]);'),
  recurse: 'class Main { static int f(int n) { return f(n + 1) + 1; } public static void main(String[] a) { f(0); } }',
  crash: main('int[] a = {1}; System.out.println(a[Integer.parseInt("5")]);'),
  exit: main('System.out.println(3); System.exit(3);'),
  broken: main('int x = "text";'),
});

const PYTHON = fixtures('PYTHON', {
  sum: 'print(sum(map(int, input().split())))',
  loop: 'while True: pass',
  grow: 'kept = []\nwhile True: kept.append(bytearray(1 << 20))',
  recurse: 'def f(n): return f(n + 1) + 1\nf(0)',
  crash: 'print([1][5])',
  exit: 'print(3)\nexit(3)',
  broken: 'def f(:\n  pass',
});

export const FIXTURES: Fixture[] = [...CPP, ...JAVA, ...PYTHON];
