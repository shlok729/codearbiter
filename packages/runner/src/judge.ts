import { randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  classifyCompile,
  classifyRun,
  outputsMatch,
  type RunClassification,
} from '@codearbiter/judge-core';
import type {
  JudgeResult,
  Language,
  ProblemLimits,
  TestOutcome,
  TestResult,
  VerdictReason,
} from '@codearbiter/shared';
import type { RunnerConfig } from './config.ts';
import { LABELS, runContainer, type ContainerSpec, type ContainerTiming } from './docker.ts';
import { InfrastructureError } from './errors.ts';
import { LANGUAGES, withAllowance, type LanguageAdapter } from './languages.ts';
import { COMPILE_LIMITS, runLimits } from './limits.ts';
import type { SupervisorReport } from './report.ts';

const SANDBOX_ARTIFACT = '/sandbox/program';
const SANDBOX_INPUT = '/sandbox/input';
const COMPILE_ARTIFACT = '/tmp/program';

export interface TestCase {
  input: Uint8Array;
  /** Compared on the host. Never enters a container. */
  expectedOutput: Uint8Array;
}

export interface JobRequest {
  judgeRunId: string;
  leaseToken: string;
  language: Language;
}

export interface JudgeRequest extends JobRequest {
  source: Uint8Array;
  limits: ProblemLimits;
  tests: readonly TestCase[];
}

/** One submission being judged, with its private directory on the host. */
export interface Job {
  config: RunnerConfig;
  directory: string;
  image: string;
  adapter: LanguageAdapter;
  labels: Record<string, string>;
  signal: AbortSignal | undefined;
  /** Told about each container that gave a report. */
  onTiming?: ((timing: ContainerTiming) => void) | undefined;
}

export type CompileResult =
  | { ok: true; report: SupervisorReport }
  | { ok: false; reason: VerdictReason | null; diagnostics: string };

export interface RunResult {
  classification: Exclude<RunClassification, { kind: 'INFRASTRUCTURE_ERROR' }>;
  report: SupervisorReport | null;
  stdout: Buffer;
  /** Kept for diagnosis on the host. Must never be shown to users. */
  stderr: Buffer;
}

/** Creates a job directory, passes the job to `use`, and always cleans up. */
export async function withJob<T>(
  request: JobRequest,
  config: RunnerConfig,
  signal: AbortSignal | undefined,
  use: (job: Job) => Promise<T>,
): Promise<T> {
  const adapter = LANGUAGES[request.language];
  const image = config.images[request.language];
  if (!image) throw new Error(`Language not available: ${request.language}`);

  await mkdir(config.jobRoot, { recursive: true, mode: 0o700 });
  // mkdtemp adds a random suffix and sets mode 0700. The daemon mounts single files
  // from it as root, so the sandbox user needs access to the files only.
  const directory = await mkdtemp(
    join(config.jobRoot, `codearbiter-job-${request.judgeRunId}-${request.leaseToken}-`),
  );
  try {
    return await use({
      config,
      directory,
      image,
      adapter,
      signal,
      labels: {
        [LABELS.managed]: 'true',
        [LABELS.instance]: config.instanceId,
        [LABELS.judgeRun]: request.judgeRunId,
        [LABELS.leaseToken]: request.leaseToken,
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const JOB_DIRECTORY = /^codearbiter-job-([0-9a-f-]{36})-(\d+)-\w+$/;

/** Job directories under a root, with the run and lease that each was made for. */
export async function listJobDirectories(
  jobRoot: string,
): Promise<{ path: string; judgeRunId: string; leaseToken: string }[]> {
  const found = [];
  for (const name of await readdir(jobRoot)) {
    const [, judgeRunId, leaseToken] = JOB_DIRECTORY.exec(name) ?? [];
    if (judgeRunId && leaseToken) found.push({ path: join(jobRoot, name), judgeRunId, leaseToken });
  }
  return found;
}

/** Writes a file that the sandbox user can read, replacing any earlier one. */
async function provideFile(job: Job, name: string, data: Uint8Array, mode: number) {
  const path = join(job.directory, name);
  await rm(path, { force: true });
  await writeFile(path, data, { mode });
  await chmod(path, mode); // The umask may have removed bits.
  return path;
}

function containerSpec(
  job: Job,
  stage: ContainerSpec['mode'],
  spec: Pick<ContainerSpec, 'files' | 'limits' | 'options' | 'program'>,
): ContainerSpec {
  return {
    ...spec,
    mode: stage,
    runtime: job.config.runtime,
    image: job.image,
    labels: { ...job.labels, [LABELS.stage]: stage },
    cpuset: job.config.cpuset,
    seccompProfile: job.config.seccompProfile,
  };
}

/** Compiles the source. The artifact stays in the job directory for `runProgram`. */
export async function compileProgram(job: Job, source: Uint8Array): Promise<CompileResult> {
  const limits = COMPILE_LIMITS;
  const sourcePath = await provideFile(job, 'source', source, 0o444);
  const result = await runContainer(
    containerSpec(job, 'compile', {
      files: [{ hostPath: sourcePath, containerPath: `/sandbox/${job.adapter.sourceFile}` }],
      limits,
      options: [
        ...['--cpu-ms', String(limits.cpuMs), '--wall-ms', String(limits.wallMs)],
        ...['--stderr-bytes', String(limits.stderrBytes)],
        ...['--artifact', COMPILE_ARTIFACT, '--artifact-bytes', String(limits.outputBytes)],
      ],
      program: job.adapter.compileCommand(COMPILE_ARTIFACT),
    }),
    job.signal,
    job.onTiming,
  );

  const { report } = result;
  let diagnostics = decodeStderr(report).toString('utf8');
  if (report?.stderrTruncated) diagnostics += '\n[output truncated]\n';

  const classification = classifyCompile(result, diagnostics);
  if (classification.kind === 'COMPILE_ERROR') {
    return { ok: false, reason: classification.reason, diagnostics };
  }
  if (classification.kind === 'INFRASTRUCTURE_ERROR' || !report) {
    throw new InfrastructureError(`compile stage: ${result.reportError ?? 'no report'}`);
  }
  if (report.artifactBytes === 0) {
    throw new InfrastructureError('compile stage: the compiler succeeded without an artifact');
  }
  await provideFile(job, 'program', result.stdout, 0o555);
  return { ok: true, report };
}

/** Runs the compiled program once, in a new container. */
export async function runProgram(
  job: Job,
  input: Uint8Array,
  problemLimits: ProblemLimits,
): Promise<RunResult> {
  const limits = runLimits(withAllowance(job.adapter, problemLimits));
  // The same name for every test: a program can read its mount paths.
  const inputPath = await provideFile(job, 'input', input, 0o444);
  const result = await runContainer(
    containerSpec(job, 'run', {
      files: [
        { hostPath: join(job.directory, 'program'), containerPath: SANDBOX_ARTIFACT },
        { hostPath: inputPath, containerPath: SANDBOX_INPUT },
      ],
      limits,
      options: [
        ...['--cpu-ms', String(limits.cpuMs), '--wall-ms', String(limits.wallMs)],
        ...['--stdout-bytes', String(limits.outputBytes)],
        ...['--stderr-bytes', String(limits.stderrBytes)],
        ...['--stdin', SANDBOX_INPUT],
      ],
      program: job.adapter.runCommand(SANDBOX_ARTIFACT, problemLimits),
    }),
    job.signal,
    job.onTiming,
  );

  const { report, stdout } = result;
  const classification = classifyRun({
    ...result,
    heapExhausted: report !== null && job.adapter.heapExhausted?.(report, stdout) === true,
  });
  if (classification.kind === 'INFRASTRUCTURE_ERROR') {
    throw new InfrastructureError(`run stage: ${result.reportError ?? 'no report'}`);
  }
  return {
    classification,
    report,
    stdout,
    stderr: decodeStderr(report),
  };
}

/**
 * Starts a real sandbox and checks that its supervisor works and that it runs on
 * the configured runtime. Finds a runtime that is registered but misconfigured.
 *
 * @throws {InfrastructureError} when it does not.
 */
export async function probeSandbox(language: Language, config: RunnerConfig): Promise<void> {
  const request = { judgeRunId: randomUUID(), leaseToken: '0', language };
  await withJob(request, config, undefined, async (job) => {
    const limits = runLimits({ timeLimitMs: 5000, memoryLimitMb: 64 });
    const { report, reportError } = await runContainer(
      containerSpec(job, 'run', {
        files: [],
        limits,
        options: [
          ...['--cpu-ms', String(limits.cpuMs), '--wall-ms', String(limits.wallMs)],
          ...['--stdout-bytes', '1024', '--stderr-bytes', '1024', '--stdin', '/dev/null'],
        ],
        // The one program in every image. It refuses to run, as it is not PID 1.
        program: ['/sandbox/supervisor'],
      }),
    );
    if (report?.exitCode !== 1) {
      throw new InfrastructureError(`${language} sandbox: ${reportError ?? 'unexpected result'}`);
    }
  });
}

const decodeStderr = (report: SupervisorReport | null) =>
  Buffer.from(report?.stderrBase64 ?? '', 'base64');

/**
 * Follows a run while it is judged. Each call is awaited before judging goes on,
 * and an error stops the run and is thrown by `judge`.
 */
export interface JudgeObserver {
  compiled?: () => Promise<void>;
  /** Only called for tests that ran. `stdout` may reveal hidden input. */
  tested?: (result: TestResult, stdout: Buffer) => Promise<void>;
  /** For metrics. Not awaited. */
  container?: (timing: ContainerTiming) => void;
}

/**
 * Judges one submission: compiles once, then runs tests in order, each in a new
 * container, until one fails.
 *
 * @throws {InfrastructureError} when the judge itself failed.
 */
export async function judge(
  request: JudgeRequest,
  config: RunnerConfig,
  signal?: AbortSignal,
  observer: JudgeObserver = {},
): Promise<JudgeResult> {
  return withJob(request, config, signal, async (created) => {
    const job: Job = { ...created, onTiming: observer.container };
    const compiled = await compileProgram(job, request.source);
    if (!compiled.ok) {
      return {
        verdict: 'CE',
        verdictReason: compiled.reason,
        timeMs: null,
        memoryKb: null,
        compileOutput: compiled.diagnostics,
        tests: request.tests.map((_, index) => skipped(index + 1)),
      };
    }

    await observer.compiled?.();

    let failure: { outcome: Exclude<TestOutcome, 'AC' | 'SKIPPED'>; reason: VerdictReason | null } | null =
      null;
    const tests: TestResult[] = [];
    for (const [index, test] of request.tests.entries()) {
      const ordinal = index + 1;
      if (failure) {
        tests.push(skipped(ordinal));
        continue;
      }
      const { classification, report, stdout } = await runProgram(job, test.input, request.limits);
      if (classification.kind === 'FAILED') {
        failure = classification;
      } else if (!outputsMatch(stdout, test.expectedOutput)) {
        failure = { outcome: 'WA', reason: null };
      }
      const result: TestResult = {
        ordinal,
        outcome: failure?.outcome ?? 'AC',
        timeMs: report && Math.round(report.cpuTimeUs / 1000),
        memoryKb: report && Math.round(report.memoryPeakBytes / 1024),
      };
      tests.push(result);
      await observer.tested?.(result, stdout);
    }

    return {
      verdict: failure?.outcome ?? 'AC',
      verdictReason: failure?.reason ?? null,
      timeMs: highest(tests.map((test) => test.timeMs)),
      memoryKb: highest(tests.map((test) => test.memoryKb)),
      compileOutput: null,
      tests,
    };
  });
}

const skipped = (ordinal: number): TestResult => ({
  ordinal,
  outcome: 'SKIPPED',
  timeMs: null,
  memoryKb: null,
});

function highest(values: (number | null)[]): number | null {
  const present = values.filter((value) => value !== null);
  return present.length > 0 ? Math.max(...present) : null;
}
