// M1 baseline experiment, part 2: cost per test through the real runner, and
// static against dynamic linking.
// Usage: JUDGE_CPUSET=0-11 node experiments/m1-baseline/runner.mjs [repetitions]
import { Buffer } from 'node:buffer';
import console from 'node:console';
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import {
  compileProgram,
  loadConfig,
  runProgram,
  withJob,
} from '../../packages/runner/src/index.ts';

const runs = Number(process.argv[2] ?? 25);
const config = loadConfig();
const source = Buffer.from(
  '#include <bits/stdc++.h>\nint main(){long long a,b; std::cin>>a>>b; std::cout<<a+b<<"\\n";}',
);

function stats(name, values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(1);
  console.log(`${name}: n=${sorted.length} min=${at(0)} median=${at(0.5)} p95=${at(0.95)} max=${at(1)}`);
}

console.log(`${new Date().toISOString()} cpuset=${config.cpuset ?? 'none'}`);
for (const linking of ['static', 'dynamic']) {
  const request = { judgeRunId: randomUUID(), leaseToken: '0', language: 'CPP20' };
  await withJob(request, config, undefined, async (base) => {
    const compileCommand = (artifact) =>
      base.adapter
        .compileCommand(artifact)
        .filter((argument) => linking === 'static' || argument !== '-static');
    const job = { ...base, adapter: { ...base.adapter, compileCommand } };

    const compiled = await compileProgram(job, source);
    if (!compiled.ok) throw new Error(compiled.diagnostics);
    const { cpuTimeUs, memoryPeakBytes, artifactBytes } = compiled.report;
    console.log(
      `== ${linking}: compile CPU ${(cpuTimeUs / 1000).toFixed(0)} ms, ` +
        `peak ${(memoryPeakBytes / 2 ** 20).toFixed(0)} MiB, artifact ${artifactBytes} bytes`,
    );

    const total = [];
    const cpu = [];
    const memory = [];
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      const { report } = await runProgram(job, Buffer.from('1 2'), {
        timeLimitMs: 1000,
        memoryLimitMb: 256,
      });
      total.push(performance.now() - start);
      cpu.push(report.cpuTimeUs / 1000);
      memory.push(report.memoryPeakBytes / 1024);
    }
    stats('runProgram, wall ms', total);
    stats('program CPU, ms', cpu);
    stats('memory.peak, KiB', memory);
  });
}
