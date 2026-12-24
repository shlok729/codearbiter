import type { TestOutcome, VerdictReason } from '@codearbiter/shared';

/** What the sandbox supervisor measured for one program. */
export interface ExecutionReport {
  exitCode: number | null;
  signal: number | null;
  cpuTimeUs: number;
  wallTimeUs: number;
  memoryPeakBytes: number;
  oomKills: number;
  cpuLimitExceeded: boolean;
  wallLimitExceeded: boolean;
  /** Set where the supervisor, not the kernel, enforces the memory limit. */
  memoryLimitExceeded: boolean;
  outputLimitExceeded: boolean;
  artifactLimitExceeded: boolean;
}

/** One finished container, as the host saw it. */
export interface Execution {
  /** Null when the supervisor produced no valid report. */
  report: ExecutionReport | null;
  /** Docker's own OOM flag, used when the supervisor itself was killed. */
  dockerOomKilled: boolean;
  /** The language's own heap limit ended the program, as in Java. */
  heapExhausted?: boolean;
}

export type RunClassification =
  | { kind: 'INFRASTRUCTURE_ERROR' }
  | { kind: 'FINISHED' }
  | { kind: 'FAILED'; outcome: Exclude<TestOutcome, 'AC' | 'WA' | 'SKIPPED'>; reason: VerdictReason | null };

/**
 * Applies the ordered rules in docs/execution-security.md. `FINISHED` means the
 * program ended normally and its output still has to be compared.
 */
export function classifyRun({
  report,
  dockerOomKilled,
  heapExhausted = false,
}: Execution): RunClassification {
  if (!report) {
    return dockerOomKilled
      ? { kind: 'FAILED', outcome: 'MLE', reason: null }
      : { kind: 'INFRASTRUCTURE_ERROR' };
  }
  if (report.outputLimitExceeded) return { kind: 'FAILED', outcome: 'RE', reason: 'OUTPUT_LIMIT' };
  if (report.oomKills > 0 || report.memoryLimitExceeded || dockerOomKilled || heapExhausted) {
    return { kind: 'FAILED', outcome: 'MLE', reason: null };
  }
  if (report.cpuLimitExceeded || report.wallLimitExceeded) {
    return { kind: 'FAILED', outcome: 'TLE', reason: null };
  }
  if (report.exitCode !== 0) return { kind: 'FAILED', outcome: 'RE', reason: null };
  return { kind: 'FINISHED' };
}

export type CompileClassification =
  | { kind: 'INFRASTRUCTURE_ERROR' }
  | { kind: 'COMPILED' }
  | { kind: 'COMPILE_ERROR'; reason: VerdictReason | null };

// The compiler driver exits normally when a file limit stops one of its
// subprocesses, so its message is the only evidence. A user could forge it, but
// that would only change the reason shown on their own compile error.
const FILE_LIMIT_MESSAGE = /File size limit exceeded|No space left on device|file truncated/i;

export function classifyCompile(
  { report, dockerOomKilled }: Execution,
  diagnostics: string,
): CompileClassification {
  if (!report) {
    return dockerOomKilled
      ? { kind: 'COMPILE_ERROR', reason: 'COMPILE_LIMIT' }
      : { kind: 'INFRASTRUCTURE_ERROR' };
  }
  const limited =
    report.oomKills > 0 ||
    report.memoryLimitExceeded ||
    dockerOomKilled ||
    report.cpuLimitExceeded ||
    report.wallLimitExceeded ||
    report.artifactLimitExceeded;
  if (limited) return { kind: 'COMPILE_ERROR', reason: 'COMPILE_LIMIT' };
  if (report.exitCode !== 0) {
    return {
      kind: 'COMPILE_ERROR',
      reason: FILE_LIMIT_MESSAGE.test(diagnostics) ? 'COMPILE_LIMIT' : null,
    };
  }
  return { kind: 'COMPILED' };
}
