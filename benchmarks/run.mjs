// Measures the production stack under load, and how it scales with workers.
// Usage: pnpm test:load                    everything (about an hour)
//        node benchmarks/run.mjs --quick   a short check of the scripts, not a result
//        node benchmarks/run.mjs --repeat  the phases that a second run should confirm
//
// Needs the production images, mains power and an otherwise idle machine. CPUs
// come from JUDGE_CPUSET, APP_CPUSET and K6_CPUSET, and must not overlap.
import console from 'node:console';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, release, tmpdir, totalmem } from 'node:os';
import { join } from 'node:path';
import process from 'node:process';
import { fileURLToPath, URL } from 'node:url';
import { createStack, docker, managedContainers, SUM, until } from '../scripts/lib/stack.mjs';
import { ORDER, PROGRAMS } from './programs.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const K6 = 'grafana/k6:2.4.0@sha256:d41bb79cd8de5a7ad619b53570e3712633e8bff0937010a5c6c57a4747e7a276';
const { JUDGE_CPUSET = '0-7', APP_CPUSET = '8-11', K6_CPUSET = '12-15' } = process.env;
const quick = process.argv.includes('--quick');
const repeat = process.argv.includes('--repeat');
const RATE_PER_MINUTE = Number(process.env.RATE_PER_MINUTE ?? 10);
const SIZE = quick ? { saturated: 20, steady: 8, burst: 20 } : { saturated: 120, steady: 100, burst: 200 };
const USERS = 40;

const read = (path) => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return null;
  }
};
const supplies = readdirSync('/sys/class/power_supply').map((name) => `/sys/class/power_supply/${name}`);
/** Null on a machine without a battery. */
const onMains = () => {
  if (!supplies.some((path) => read(`${path}/type`) === 'Battery')) return null;
  return supplies.some((path) => read(`${path}/type`) !== 'Battery' && read(`${path}/online`) === '1');
};
/** Thermal throttling events of the whole CPU since boot. */
const throttled = () => Number(read('/sys/devices/system/cpu/cpu0/thermal_throttle/package_throttle_count') ?? 0);

const environment = {
  date: new Date().toISOString(),
  cpu: cpus()[0].model,
  memoryGiB: Math.round(totalmem() / 2 ** 30),
  kernel: release(),
  docker: docker(['version', '--format', '{{.Server.Version}}']).trim(),
  runsc: execFileSync('runsc', ['--version'], { encoding: 'utf8' }).split('\n')[0],
  k6: K6.split('@')[0],
  governor: read('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor'),
  energyPreference: read('/sys/devices/system/cpu/cpu0/cpufreq/energy_performance_preference'),
  mainsPower: onMains(),
  cpusets: { sandboxes: JUDGE_CPUSET, services: APP_CPUSET, k6: K6_CPUSET },
  ratePerMinute: RATE_PER_MINUTE,
  size: SIZE,
};
console.log(JSON.stringify(environment, null, 2));
if (environment.mainsPower === false && !quick) {
  throw new Error('on battery: the CPU may be slowed down, and unevenly. Connect mains power.');
}
if (managedContainers().length > 0) throw new Error('other sandboxes are running');

async function measure({ workers, runtime, phases }) {
  const directory = mkdtempSync(join(tmpdir(), 'codearbiter-bench-'));
  // Production refuses runc, so the comparison run is not a production worker.
  const override = join(directory, 'runc.yml');
  writeFileSync(
    override,
    'services: { judge-worker: { environment: { NODE_ENV: development, SANDBOX_RUNTIME: runc } } }\n',
  );
  const stack = await createStack(
    'bench',
    {
      JUDGE_CPUSET,
      APP_CPUSET,
      JUDGE_WORKERS: workers,
      WORKER_CONCURRENCY: 1,
      REGISTRATION_ENABLED: 'true',
      // k6 is one address, and its users submit faster than people do.
      RATE_LIMIT_AUTH_IP_PER_MINUTE: 100000,
      RATE_LIMIT_SUBMISSIONS_PER_MINUTE: 100000,
      LOG_LEVEL: 'warn',
    },
    runtime === 'runc' ? [override] : [],
  );
  const results = [];
  try {
    stack.up();
    stack.seed();
    const users = [];
    for (let i = 0; i < USERS; i += 1) {
      const client = stack.client();
      await client.register({ username: `bench${i}`, email: `bench${i}@example.test`, password: stack.admin.password });
      users.push({ cookie: client.cookie });
    }
    const problems = {};
    const visitor = stack.client(users[0].cookie);
    for (const slug of new Set(PROGRAMS.map((program) => program.problem))) {
      problems[slug] = (await visitor.call('GET', `/problems/${slug}`)).body.id;
    }
    writeFileSync(
      join(directory, 'data.json'),
      JSON.stringify({ origin: stack.origin, users, problems, programs: PROGRAMS, order: ORDER }),
      { mode: 0o644 },
    );

    const unfinished = () => Number(stack.sql("SELECT count(*) FROM judge_runs WHERE status <> 'COMPLETED'"));
    // Warm up every image and connection on every worker. Not measured.
    await Promise.all(
      Array.from({ length: workers }, () => Object.entries(SUM)).flat().map(([language, source]) =>
        visitor.submit(problems['sum-of-two'], language, source),
      ),
    );
    await until('the warm-up', () => unfinished() === 0, 300_000);

    for (const phase of phases) {
      const before = { throttled: throttled(), load: loadavg()[0], mainsPower: onMains() };
      const since = stack.sql('SELECT clock_timestamp()');
      console.log(`\n### ${runtime}, ${workers} worker(s), ${phase}`);
      const k6 = docker(
        [
          ...['run', '--rm', '--network', 'host', '--cpuset-cpus', K6_CPUSET, '--user', '0'],
          ...['--volume', `${HERE}:/scripts:ro`, '--volume', `${directory}:/bench:ro`],
          ...['--env', `PHASE=${phase}`, '--env', `ITERATIONS=${SIZE[phase]}`],
          ...['--env', `RATE_PER_MINUTE=${RATE_PER_MINUTE}`, K6, 'run', '--quiet', '/scripts/load.k6.js'],
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] },
      );
      console.log(k6);
      const queuedAfterK6 = unfinished();
      await until('the queue to drain', () => unfinished() === 0, 3_600_000);
      const row = JSON.parse(
        stack.sql(`
          WITH run AS (
            SELECT r.*, extract(epoch FROM r.started_at - r.created_at) AS wait,
                   extract(epoch FROM r.completed_at - r.created_at) AS total
            FROM judge_runs r WHERE r.created_at >= '${since}')
          SELECT json_build_object(
            'runs', count(*),
            'infrastructureErrors', count(*) FILTER (WHERE verdict = 'IE'),
            'retried', count(*) FILTER (WHERE attempt > 1),
            'verdicts', (SELECT json_object_agg(verdict, n) FROM (SELECT verdict, count(*) n FROM run GROUP BY 1) v),
            'perMinute', round((count(*) * 60 / extract(epoch FROM max(completed_at) - min(created_at)))::numeric, 1),
            'secondsToDrain', round(extract(epoch FROM max(completed_at) - min(created_at))::numeric, 1),
            'waitSeconds', percentile_cont(ARRAY[0.5, 0.95, 0.99]) WITHIN GROUP (ORDER BY wait),
            'totalSeconds', percentile_cont(ARRAY[0.5, 0.95, 0.99]) WITHIN GROUP (ORDER BY total),
            'judgeSeconds', percentile_cont(ARRAY[0.5, 0.95, 0.99]) WITHIN GROUP (ORDER BY total - wait),
            'slowest', (SELECT json_build_object('createdAt', created_at, 'waitSeconds', wait, 'totalSeconds', total)
              FROM run ORDER BY total DESC LIMIT 1),
            -- The most expensive correct programs, to see whether load distorts their CPU time.
            'primesCpuMs', (SELECT json_object_agg(language, stats) FROM (
              SELECT s.language, json_build_array(min(max_time_ms), percentile_cont(0.5) WITHIN GROUP (ORDER BY max_time_ms), max(max_time_ms), count(*)) stats
              FROM run JOIN submissions s ON s.id = run.submission_id
                JOIN problem_versions v ON v.id = run.problem_version_id JOIN problems p ON p.id = v.problem_id
              WHERE run.verdict = 'AC' AND p.slug = 'count-primes' GROUP BY 1) t))
          FROM run`),
      );
      const result = {
        runtime,
        workers,
        phase,
        ...row,
        queuedAfterK6,
        loadBefore: before.load,
        mainsPower: before.mainsPower === onMains() ? before.mainsPower : 'changed',
        throttleEvents: throttled() - before.throttled,
        k6,
      };
      results.push(result);
      console.log(JSON.stringify({ ...result, k6: undefined }));
      const sent = Number(/iterations\.+: (\d+)/.exec(k6)[1]);
      if (row.runs !== sent) console.log(`WARNING: ${row.runs} runs stored, ${sent} sent`);
    }
  } finally {
    const left = stack.close();
    if (left.containers.length + left.directories.length > 0) console.log('LEFTOVERS', left);
    rmSync(directory, { recursive: true });
  }
  return results;
}

const QUICK = [{ workers: 4, runtime: 'runsc', phases: ['saturated', 'steady', 'burst'] }];
const REPEAT = [
  { workers: 4, runtime: 'runsc', phases: ['saturated'] },
  { workers: 2, runtime: 'runsc', phases: ['saturated', 'steady'] },
  { workers: 1, runtime: 'runsc', phases: ['saturated'] },
];
const FULL = [
  { workers: 1, runtime: 'runsc', phases: ['saturated', 'steady'] },
  { workers: 2, runtime: 'runsc', phases: ['saturated', 'steady'] },
  { workers: 4, runtime: 'runsc', phases: ['saturated', 'steady', 'burst'] },
  { workers: 1, runtime: 'runc', phases: ['saturated'] },
];
const plan = quick ? QUICK : repeat ? REPEAT : FULL;
const results = [];
for (const step of plan) results.push(...(await measure(step)));

const three = (values) => values.map((value) => value.toFixed(1)).join(' / ');
console.log('\n| Runtime | Workers | Load | Runs | Per minute | Queue wait p50/p95/p99, s | Time to verdict p50/p95/p99, s | IE | Throttled |');
console.log('|---|---|---|---|---|---|---|---|---|');
for (const r of results) {
  console.log(
    `| ${r.runtime} | ${r.workers} | ${r.phase} | ${r.runs} | ${r.perMinute} | ${three(r.waitSeconds)} | ${three(r.totalSeconds)} | ${r.infrastructureErrors} | ${r.throttleEvents} |`,
  );
}
if (!quick) {
  const file = join(HERE, 'results', `${environment.date.slice(0, 10)}${repeat ? '-repeat' : ''}.json`);
  mkdirSync(join(HERE, 'results'), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ environment, results }, null, 2)}\n`);
  console.log(`\nSaved to ${file}`);
}
