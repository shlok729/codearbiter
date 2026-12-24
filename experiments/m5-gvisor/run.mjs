// M5 gVisor experiment: which measurements and protections hold under runsc.
// Usage: node experiments/m5-gvisor/run.mjs [behaviour [NAME]|timing [syscalls]]
// Behaviour checks run side by side; timing checks run one at a time.
import { execFile, execFileSync } from 'node:child_process';
import console from 'node:console';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { loadavg, release, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const SECCOMP = join(HERE, '../../docker/sandbox-config/seccomp.json');
const IMAGE = 'codearbiter/m5-gvisor-probe';
const LABEL = 'codearbiter.experiment=m5';
const RUNTIMES = ['runc', 'runsc'];
const CPUSET = process.env['JUDGE_CPUSET'] || '0-11';
const part = process.argv[2] ?? 'all';

const docker = (...args) =>
  new Promise((resolve) => {
    execFile('docker', args, { maxBuffer: 1 << 24 }, (error, stdout, stderr) => {
      resolve({ code: error ? error.code : 0, out: stdout.trim(), err: stderr.trim() });
    });
  });

const flags = (runtime, memoryMb, pids) => [
  `--runtime=${runtime}`, `--label=${LABEL}`, '--network=none', '--user=10001:10001', '--cap-drop=ALL',
  '--security-opt=no-new-privileges', `--security-opt=seccomp=${SECCOMP}`, '--read-only',
  '--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=67108864', `--memory=${memoryMb}m`, `--memory-swap=${memoryMb}m`,
  '--cpus=1', `--cpuset-cpus=${CPUSET}`, `--pids-limit=${pids}`, '--ulimit=nofile=256', '--ipc=none', '--log-driver=none',
];

/** One container from create to rm, with what the host saw. */
async function probe(runtime, args, { memoryMb = 256, pids = 64, nproc } = {}) {
  const t0 = performance.now();
  const { out: id, err, code } = await docker('create', ...flags(runtime, memoryMb, pids),
    ...(nproc && runtime === 'runsc' ? [`--ulimit=nproc=${nproc}`] : []), IMAGE, ...args.map(String));
  if (code !== 0) throw new Error(err);
  const t1 = performance.now();
  const killer = setTimeout(() => void docker('kill', id), 6000);
  const ran = await docker('start', '--attach', id);
  clearTimeout(killer);
  const t2 = performance.now();
  const state = await docker('inspect', '--format={{.State.ExitCode}} oomKilled={{.State.OOMKilled}}', id);
  const t3 = performance.now();
  await docker('rm', '--force', id);
  return { ...ran, state: `exit=${state.out}`, create: t1 - t0, start: t2 - t1, rm: performance.now() - t3 };
}

function stats(values, digits = 1) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (q) => sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))].toFixed(digits);
  return `n=${sorted.length} min=${at(0)} median=${at(0.5)} max=${at(1)}`;
}

async function behaviour(only) {
  const cases = [
    ['attacks on PID 1', ['attacks']],
    ['OOM: grow, no guest limit, 64 MiB', ['watch', 'grow', 0, 0, 5000], { memoryMb: 64 }],
    ['OOM: grow, no guest limit, 256 MiB', ['watch', 'grow', 0, 0, 5000]],
    ['guest limit 64, host 256: grow', ['watch', 'grow', 0, 64, 5000]],
    ['guest limit 64, host 256: 128 MiB burst', ['watch', 'burst', 128, 64, 5000]],
    ['fork bomb, pids 64', ['watch', 'forks', 0, 0, 1000]],
    ['detached fork bomb, pids 64', ['watch', 'detached', 0, 0, 1000]],
    ['500 processes, pids 64', ['watch', 'procs', 500, 0, 1000]],
    ['500 threads, pids 64', ['watch', 'threads', 500, 0, 1000]],
    ['500 processes, pids 512', ['watch', 'procs', 500, 0, 2000], { pids: 512 }],
    ['fork bomb, pids 512', ['watch', 'forks', 0, 0, 2000], { pids: 512 }],
    ['RLIMIT_NPROC 40, pids 512', ['nproc', 40], { pids: 512 }],
    ...['kill', 'all', 'group', 'tgkill', 'queue', 'pidfd', 'sigio', 'clone_parent', 'orphan'].flatMap((how) =>
      [9, 15, 19].flatMap((n) => [[`signal ${n} by ${how}`, ['signal', how, n]], [`signal ${n} by ${how}, protected`, ['signal', how, n, 'protect']]])),
    ...['forks', 'detached', 'procs', 'threads', 'busy_threads', 'mixed'].map((what) =>
      [`NPROC 64 (runsc only), pids 512: ${what}`, ['watch', what, 500, 0, 1000], { pids: 512, nproc: 64 }]),
    ['tmpfs 64 MiB, guest limit 48', ['watch', 'tmpfs', 0, 48, 1000]],
    ...[16, 32, 48, 64].map((memoryMb) => [`starts with ${memoryMb} MiB`, ['watch', 'procs', 0, 0, 100], { memoryMb }]),
  ];
  const lines = [];
  const jobs = cases.filter(([name]) => !only || name.includes(only)).flatMap(([name, args, options]) => RUNTIMES.map((runtime) => ({ name, args, options, runtime })));
  // Eight at a time, on 12 CPUs: every container is limited to one CPU.
  await Promise.all(Array.from({ length: 8 }, async () => {
    for (let job = jobs.shift(); job; job = jobs.shift()) {
      const { name, args, options, runtime } = job;
      const r = await probe(runtime, args, options);
      const text = r.out.slice(0, 700) || '(no output)';
      lines.push(`${name}\n  ${runtime.padEnd(5)} ${r.state} start_ms=${r.start.toFixed(0)} | ${text}${r.err ? ` | stderr: ${r.err.slice(0, 200)}` : ''}`);
    }
  }));
  console.log(lines.sort().join('\n'));
  if (only) return;
  await hostCost();

  console.log('== host cgroup memory while a program holds memory, MiB (limit 512 MiB)');
  for (const runtime of RUNTIMES) {
    const rows = await Promise.all([0, 16, 64, 256].map(async (mib) => {
      const { out: id } = await docker('create', ...flags(runtime, 512, 64), IMAGE, 'hold', String(mib));
      await docker('start', id);
      await new Promise((resolve) => setTimeout(resolve, 2500));
      const file = (name) => Number(readFileSync(`/sys/fs/cgroup/system.slice/docker-${id}.scope/${name}`, 'utf8'));
      const text = [`touched ${mib}: host peak ${(file('memory.peak') / 2 ** 20).toFixed(1)}`,
        `current ${(file('memory.current') / 2 ** 20).toFixed(1)}`, `host tasks ${file('pids.current')}`].join(', ');
      await docker('rm', '--force', id);
      return text;
    }));
    console.log(rows.map((row) => `${runtime.padEnd(5)} ${row}`).join('\n'));
  }
}

/** What bombs cost the host, to size the host limits around the guest's. */
async function hostCost() {
  console.log('== host peaks under NPROC 64 (runsc), limits 1024 MiB and 2048 tasks');
  const cases = [['forks', 0], ['detached', 0], ['procs', 500], ['threads', 500], ['busy_threads', 500], ['mixed', 0], ['tmpfs', 0]];
  const rows = await Promise.all(cases.map(async ([what, n]) => {
    const { out: id } = await docker('create', ...flags('runsc', 1024, 2048), '--ulimit=nproc=64', IMAGE, 'watch', what, String(n), '0', '4000');
    await docker('start', id);
    await new Promise((resolve) => setTimeout(resolve, 3200));
    const file = (name) => Number(readFileSync(`/sys/fs/cgroup/system.slice/docker-${id}.scope/${name}`, 'utf8'));
    const row = `${what}: host tasks peak ${file('pids.peak')}, memory peak ${(file('memory.peak') / 2 ** 20).toFixed(1)} MiB`;
    await docker('rm', '--force', id);
    return row;
  }));
  console.log(rows.join('\n'));
}

async function timing(only) {
  const N = 10;
  const numbers = async (runtime, args) => {
    const rows = [];
    for (let i = 0; i < 6; i++) rows.push((await probe(runtime, args)).out.split(' ').map(Number));
    return rows;
  };
  for (const runtime of RUNTIMES) {
    console.log(`== ${runtime}`);
    const calls = await numbers(runtime, ['syscalls', 100_000]);
    console.log(`100k getppid: cpu ms ${stats(calls.map((r) => r[0] / 1000))} | wall ms ${stats(calls.map((r) => r[1] / 1000))}`);
    if (only) continue;
    const runs = [];
    for (let i = 0; i < N; i++) runs.push(await probe(runtime, ['exit']));
    for (const step of ['create', 'start', 'rm']) console.log(`${step}, ms: ${stats(runs.map((r) => r[step]))}`);
    console.log(`create+start+rm, ms: ${stats(runs.map((r) => r.create + r.start + r.rm))}`);
    const work = await numbers(runtime, ['work', 300_000_000]);
    console.log(`fixed CPU work: cpu ms ${stats(work.map((r) => r[0] / 1000))} | wall ms ${stats(work.map((r) => r[1] / 1000))}`);
    for (const ms of [3, 55]) {
      const clocks = await numbers(runtime, ['clocks', ms]);
      const column = (i) => clocks.map((r) => (r[i] / 1000).toFixed(1)).join(' ');
      console.log(`burn ${ms} ms: cpu.stat [${column(1)}] rusage [${column(2)}] CLOCK_PROCESS [${column(3)}]`);
    }
    for (const mib of [0, 200]) {
      const cost = await numbers(runtime, ['readcost', mib]);
      console.log(`one read with ${mib} MiB in use, us: memory.current ${stats(cost.map((r) => r[0]))} | cpu.stat ${stats(cost.map((r) => r[1]))}`);
    }
  }
}

const work = mkdtempSync(join(tmpdir(), 'codearbiter-m5-'));
try {
  execFileSync('gcc', ['-O2', '-static', '-pthread', '-Wall', '-o', join(work, 'probe'), join(HERE, 'probe.c')]);
  writeFileSync(join(work, 'Dockerfile'), 'FROM scratch\nCOPY probe /probe\nENTRYPOINT ["/probe"]\n');
  execFileSync('docker', ['build', '-q', '-t', IMAGE, work]);
  const read = (path) => { try { return readFileSync(path, 'utf8').trim(); } catch { return 'unknown'; } };
  console.log(`${new Date().toISOString()} linux ${release()} cpuset ${CPUSET} load ${loadavg()[0].toFixed(2)}`,
    `governor ${read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor')}`,
    `| ${execFileSync('runsc', ['--version']).toString().split('\n')[0]}`);
  if (part !== 'timing') await behaviour(process.argv[3]);
  if (part !== 'behaviour') await timing(process.argv[3] === 'syscalls');
} finally {
  const { out } = await docker('ps', '-aq', `--filter=label=${LABEL}`);
  if (out) await docker('rm', '--force', ...out.split('\n'));
  await docker('rmi', '--force', IMAGE);
  rmSync(work, { recursive: true });
}
