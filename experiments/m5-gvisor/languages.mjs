// M5 experiment, part 2: what Java and Python cost before the program does any
// work, through the real runner. The allowances in languages.ts come from this.
// Usage: JUDGE_CPUSET=0-11 node experiments/m5-gvisor/languages.mjs [repetitions] [LANGUAGE]
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import process from 'node:process';
import { compileProgram, loadConfig, runProgram, withJob } from '../../packages/runner/src/index.ts';

const runs = Number(process.argv[2] ?? 8);
const only = process.argv[3];
const JAVA_SUM = `import java.util.*;
public class Main { public static void main(String[] a) { var s = new Scanner(System.in);
  System.out.println(s.nextLong() + s.nextLong()); } }`;
// Fills the heap to the problem's limit and keeps it, with some class loading.
const JAVA_FULL = `import java.util.*; import java.util.stream.*;
public class Main { public static void main(String[] a) {
  long max = Runtime.getRuntime().maxMemory(); var kept = new ArrayList<byte[]>();
  while (Runtime.getRuntime().totalMemory() - Runtime.getRuntime().freeMemory() < max * 8 / 10 && kept.size() < 4096)
    kept.add(new byte[1 << 18]);
  System.out.println(IntStream.range(0, 100000).boxed().map(i -> "" + i).collect(Collectors.groupingBy(String::length)).size());
  System.out.println(kept.size() > 0); } }`;
const PROGRAMS = [
  ['CPP20', 'sum', '#include <iostream>\nint main(){long long a,b; std::cin>>a>>b; std::cout<<a+b<<"\\n";}'],
  ['JAVA', 'sum', JAVA_SUM],
  ['JAVA', 'full heap', JAVA_FULL],
  ['JAVA', 'threads and deep recursion', `public class Main { static int f(int n) { return n == 0 ? 0 : 1 + f(n - 1); }
    public static void main(String[] a) throws Exception { var t = new Thread[30];
    for (int i = 0; i < 30; i++) { t[i] = new Thread(() -> f(20000)); t[i].start(); } for (var x : t) x.join(); System.out.println(f(300000)); } }`],
  ['PYTHON', 'sum', 'print(sum(map(int, input().split())))'],
  ['PYTHON', 'common imports', 'import sys, math, heapq, bisect, itertools, functools, collections, random, re, decimal\nprint(3)'],
];
const stats = (values) => {
  const sorted = values.toSorted((a, b) => a - b);
  return `min ${sorted[0].toFixed(0)} median ${sorted[sorted.length >> 1].toFixed(0)} max ${sorted.at(-1).toFixed(0)}`;
};
console.log(`${new Date().toISOString()} cpuset=${process.env['JUDGE_CPUSET'] ?? 'none'} n=${runs}`);
for (const runtime of ['runc', 'runsc']) {
  const config = { ...loadConfig(), runtime };
  for (const [language, name, source] of PROGRAMS) {
    if (only && only !== language) continue;
    await withJob({ judgeRunId: randomUUID(), leaseToken: '0', language }, config, undefined, async (base) => {
      // A generous allowance, so that nothing is stopped while measuring.
      const job = { ...base, adapter: { ...base.adapter, allowance: { timeLimitMs: 8000, memoryLimitMb: 512 } } };
      const compiled = await compileProgram(job, Buffer.from(source));
      if (!compiled.ok) throw new Error(compiled.diagnostics);
      const mib = (bytes) => (bytes / 2 ** 20).toFixed(0);
      console.log(`${runtime} ${language} ${name}: compile cpu ${(compiled.report.cpuTimeUs / 1000).toFixed(0)} ms, wall ${(compiled.report.wallTimeUs / 1000).toFixed(0)} ms, peak ${mib(compiled.report.memoryPeakBytes)} MiB`);
      for (const memoryLimitMb of name === 'full heap' ? [16, 64, 256] : [256]) {
        const reports = [];
        for (let i = 0; i < runs; i++) {
          const { report, stderr, classification } = await runProgram(job, Buffer.from('1 2\n'), { timeLimitMs: 1000, memoryLimitMb });
          if (classification.kind !== 'FINISHED') console.log(`  limit ${memoryLimitMb}: ${JSON.stringify(classification)} exit ${report?.exitCode} ${stderr.toString().slice(0, 200)}`);
          reports.push(report);
        }
        console.log(`  limit ${memoryLimitMb}: cpu ms ${stats(reports.map((r) => r.cpuTimeUs / 1000))} | wall ms ${stats(reports.map((r) => r.wallTimeUs / 1000))} | peak MiB ${stats(reports.map((r) => r.memoryPeakBytes / 2 ** 20))}`);
      }
    });
  }
}
