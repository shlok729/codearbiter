// The mix of 20 submissions that the benchmark repeats: 10 C++, 5 Java, 5 Python;
// 12 AC, 4 WA, 2 TLE, 2 CE. Every problem has 5 tests.
import { SUM } from '../scripts/lib/stack.mjs';

const SIEVE = {
  CPP20: `#include <iostream>
#include <vector>
int main() {
  int n, count = 0; std::cin >> n;
  std::vector<bool> composite(n + 1);
  for (long long i = 2; i <= n; i++) {
    if (composite[i]) continue;
    count++;
    for (long long j = i * i; j <= n; j += i) composite[j] = true;
  }
  std::cout << count << "\\n";
}
`,
  JAVA: `import java.util.Scanner;
class Main { public static void main(String[] args) {
  int n = new Scanner(System.in).nextInt(), count = 0;
  boolean[] composite = new boolean[n + 1];
  for (int i = 2; i <= n; i++) {
    if (composite[i]) continue;
    count++;
    for (long j = (long) i * i; j <= n; j += i) composite[(int) j] = true;
  }
  System.out.println(count);
} }
`,
  PYTHON: `n = int(input())
prime = bytearray([1]) * (n + 1)
prime[:2] = bytes(min(2, n + 1))
for i in range(2, int(n ** 0.5) + 1):
    if prime[i]:
        prime[i * i :: i] = bytes(len(range(i * i, n + 1, i)))
print(sum(prime))
`,
};

const program = (language, verdict, problem, source) => ({ language, verdict, problem, source });
const sum = 'sum-of-two';
const primes = 'count-primes';

export const PROGRAMS = [
  program('CPP20', 'AC', sum, SUM.CPP20),
  program('CPP20', 'AC', primes, SIEVE.CPP20),
  program('CPP20', 'WA', sum, SUM.CPP20.replace('a+b', 'a-b')),
  program('CPP20', 'TLE', sum, 'int main(){for(volatile int i=0;;)i=i+1;}\n'),
  program('CPP20', 'CE', sum, '#include <iostream>\nint main(){ std::cout << missing; }\n'),
  program('JAVA', 'AC', sum, SUM.JAVA),
  program('JAVA', 'AC', primes, SIEVE.JAVA),
  program('JAVA', 'WA', sum, SUM.JAVA.replace(') + in', ') - in')),
  program('JAVA', 'CE', sum, 'class Main { public static void main(String[] a) { missing(); } }\n'),
  program('PYTHON', 'AC', sum, SUM.PYTHON),
  program('PYTHON', 'AC', primes, SIEVE.PYTHON),
  program('PYTHON', 'WA', sum, SUM.PYTHON.replace('a + b', 'a - b')),
  program('PYTHON', 'TLE', sum, 'while True: pass\n'),
];

/** Indexes into PROGRAMS, shuffled once by hand so that expensive ones are spread out. */
export const ORDER = [0, 5, 9, 1, 2, 6, 7, 12, 0, 8, 10, 1, 4, 5, 0, 11, 1, 3, 2, 9];
