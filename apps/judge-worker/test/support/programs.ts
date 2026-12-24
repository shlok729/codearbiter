import type { Verdict } from '@codearbiter/shared';

// Reads two numbers. Uses <cstdio>, which compiles faster than <iostream>.
const main = (body: string) => `#include <cstdio>\n#include <cstdlib>\n#include <cstring>\n#include <ctime>
int main(){long long a=0,b=0; if(scanf("%lld %lld",&a,&b)!=2) return 9; ${body}}\n`;

export const SUM = main('printf("%lld\\n",a+b);');
export const WRONG = main('printf("%lld\\n",a-b);');
/** Correct, but uses about 700 ms of CPU time for each test. */
export const SLOW = main('while(clock()<CLOCKS_PER_SEC*7/10); printf("%lld\\n",a+b);');
/** Correct, but takes a few seconds to compile. */
export const SLOW_TO_COMPILE = `#include <regex>\n#include <iostream>
int main(){long long a,b; std::cin>>a>>b; std::regex r("[a-z]+"); std::smatch m; std::string s="x";
std::cout<<(std::regex_match(s,m,r)?a+b:0)<<"\\n";}\n`;

export const VERDICTS: { verdict: Verdict; source: string }[] = [
  { verdict: 'AC', source: SUM },
  { verdict: 'WA', source: WRONG },
  { verdict: 'CE', source: 'int main() { return undefined_name; }' },
  { verdict: 'TLE', source: main('for(volatile int i=0;;)i=i+1;') },
  { verdict: 'MLE', source: main('for(;;){volatile char*p=(char*)malloc(1<<20); for(int i=0;i<1<<20;i+=4096)p[i]=1;}') },
  { verdict: 'RE', source: main('volatile int*p=nullptr; *p=1;') },
];

export interface Test {
  isSample: boolean;
  input: string;
  expectedOutput: string;
}

/** `count` sums. The first is a sample. */
export const sums = (count: number): Test[] =>
  Array.from({ length: count }, (_, i) => ({
    isSample: i === 0,
    input: `${i + 1} ${7000 + i}\n`,
    expectedOutput: `${7001 + 2 * i}\n`,
  }));
