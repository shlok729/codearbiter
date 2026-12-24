// M5 experiment, part 3: memory and depth of Java recursion for each stack size.
// Usage: JUDGE_CPUSET=0-11 node experiments/m5-gvisor/java-stack.mjs
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { compileProgram, loadConfig, runProgram, withJob } from '../../packages/runner/src/index.ts';
const srcs={ uncaught:'class Main { static int f(int n) { return f(n + 1) + 1; } public static void main(String[] a) { f(0); } }',
 depth:'class Main { static int d; static int f(int n, long x, int[] v) { d = n; v[0] += n; int r = f(n + 1, x * 3 + 1, v) + v[0]; return r + (int) x; } public static void main(String[] a) { try { f(0, 1, new int[1]); } catch (StackOverflowError e) { System.out.println(d); } } }'};
for (const runtime of ['runc','runsc']) for (const [n,s] of Object.entries(srcs)) await withJob({judgeRunId:randomUUID(),leaseToken:'0',language:'JAVA'},{...loadConfig(),runtime},undefined,async base=>{
 const c=await compileProgram(base,Buffer.from(s)); if(!c.ok) throw new Error(c.diagnostics);
 for (const xss of [8,16,32,64]) { const out=[]; for (let i=0;i<3;i++){
  const job={...base,adapter:{...base.adapter,allowance:{timeLimitMs:300,memoryLimitMb:600},runCommand:(a,l)=>base.adapter.runCommand(a,l).map(x=>x.startsWith('-Xss')?`-Xss${xss}m`:x)}};
  const {report:r,classification:k,stdout}=await runProgram(job,Buffer.from(''),{timeLimitMs:5000,memoryLimitMb:128});
  out.push(`${k.outcome??k.kind} cpu ${Math.round(r.cpuTimeUs/1e3)} peak ${(r.memoryPeakBytes/2**20).toFixed(0)} ${stdout.toString().trim()}`);} console.log(runtime,n,`xss ${xss}:`,out.join(' | ')); }});
