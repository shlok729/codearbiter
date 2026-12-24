import { randomUUID } from 'node:crypto';
import type { Language, ProblemLimits } from '@codearbiter/shared';
import {
  compileProgram,
  loadConfig,
  runProgram,
  withJob,
  type CompileResult,
  type JobRequest,
  type JudgeRequest,
} from '../../src/index.ts';

export const LIMITS: ProblemLimits = { timeLimitMs: 1000, memoryLimitMb: 128 };

/** Whether these suites run on gVisor (SANDBOX_RUNTIME=runsc). */
export const GVISOR = loadConfig().runtime === 'runsc';

export const newJob = (language: Language = 'CPP20'): JobRequest => ({
  judgeRunId: randomUUID(),
  leaseToken: '1',
  language,
});

export function submission(
  source: string,
  tests: [input: string, expected: string][],
  limits: Partial<ProblemLimits> = {},
  language: Language = 'CPP20',
): JudgeRequest {
  return {
    ...newJob(language),
    source: Buffer.from(source),
    limits: { ...LIMITS, ...limits },
    tests: tests.map(([input, expected]) => ({
      input: Buffer.from(input),
      expectedOutput: Buffer.from(expected),
    })),
  };
}

export function compileOnly(source: string, language?: Language): Promise<CompileResult> {
  return withJob(newJob(language), loadConfig(), undefined, (job) =>
    compileProgram(job, Buffer.from(source)),
  );
}

/** Compiles and runs one program in real containers and returns everything measured. */
export function execute(
  source: string,
  {
    input = '',
    language,
    ...limits
  }: Partial<ProblemLimits> & { input?: string; language?: Language } = {},
) {
  return withJob(newJob(language), loadConfig(), undefined, async (job) => {
    const compiled = await compileProgram(job, Buffer.from(source));
    if (!compiled.ok) throw new Error(`Test program did not compile:\n${compiled.diagnostics}`);
    const result = await runProgram(job, Buffer.from(input), { ...LIMITS, ...limits });
    if (!result.report) throw new Error('Expected a supervisor report');
    return {
      ...result,
      report: result.report,
      stdout: result.stdout.toString('utf8'),
      stderr: result.stderr.toString('utf8'),
    };
  });
}
