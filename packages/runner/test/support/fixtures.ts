import type { Verdict, VerdictReason } from '@codearbiter/shared';
import type { JudgeRequest } from '../../src/index.ts';
import { submission } from './sandbox.ts';

export interface Fixture {
  name: string;
  verdict: Verdict;
  reason?: VerdictReason;
  request: () => JudgeRequest;
}

const SUM = '#include <iostream>\nint main(){long long a,b; std::cin>>a>>b; std::cout<<a+b<<"\\n";}';

export const FIXTURES: Fixture[] = [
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
