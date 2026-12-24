import type { Language, ProblemLimits } from '@codearbiter/shared';
import type { SupervisorReport } from './report.ts';

export interface LanguageAdapter {
  /** Name of the source file, as shown in compiler messages. */
  sourceFile: string;
  /** Compiles the source file in the working directory to `artifact`. */
  compileCommand: (artifact: string) => string[];
  /** Runs the artifact. The limits are the problem's, without the allowance. */
  runCommand: (artifact: string, limits: ProblemLimits) => string[];
  /** What the language itself needs, on top of the problem's limits. */
  allowance: ProblemLimits;
  /** Whether the language's own memory limit ended the program. */
  heapExhausted?: (report: SupervisorReport, stdout: Buffer) => boolean;
}

const JAVA = [
  '/usr/lib/java/bin/java',
  '-XX:+UseSerialGC', // One CPU, and few threads.
  '-XX:ActiveProcessorCount=1',
  '-XX:-UsePerfData', // Would write to /tmp.
  '-XX:+DisableAttachMechanism',
  // The JVM prints its own warnings to stdout by default, into the program's output.
  '-Xlog:disable',
  '-Xlog:all=warning:stderr',
  '-Dstdin.encoding=UTF-8',
  '-Dstdout.encoding=UTF-8',
  '-Dstderr.encoding=UTF-8',
];

// Isolated from the environment and the working directory, and writes no bytecode.
// Not -S: it would remove the exit() and quit() that programs use.
const PYTHON = ['/usr/bin/python3', '-I', '-B', '-X', 'utf8'];

export const LANGUAGES: Record<Language, LanguageAdapter> = {
  CPP20: {
    sourceFile: 'main.cpp',
    compileCommand: (artifact) => [
      '/usr/bin/g++',
      '-std=c++20',
      '-O2',
      // Skips the dynamic loader, whose work would count as the program's CPU
      // time. See D22 in docs/engineering-decisions.md.
      '-static',
      '-s',
      '-fdiagnostics-color=never',
      '-fmax-errors=20',
      '-o',
      artifact,
      'main.cpp',
    ],
    runCommand: (artifact) => [artifact],
    allowance: { timeLimitMs: 0, memoryLimitMb: 0 },
  },
  JAVA: {
    sourceFile: 'Main.java',
    compileCommand: (artifact) => [
      ...JAVA,
      '-Xmx512m',
      '-cp',
      '/sandbox/compiler.jar',
      'Compile',
      'Main.java',
      artifact,
    ],
    runCommand: (artifact, limits) => [
      ...JAVA,
      `-Xmx${limits.memoryLimitMb}m`, // The whole limit is heap.
      // About 450,000 small frames. Unwinding a larger stack takes hundreds of MiB.
      '-Xss16m',
      '-XX:MaxMetaspaceSize=64m',
      '-XX:ReservedCodeCacheSize=64m',
      '-XX:+ExitOnOutOfMemoryError',
      '-cp',
      artifact,
      'Main',
    ],
    // Start-up under gVisor, measured on 2026-12-24 (docs/debugging-log.md). The
    // memory holds the JVM itself (up to 81 MiB) and one full stack.
    allowance: { timeLimitMs: 300, memoryLimitMb: 160 },
    heapExhausted: ({ exitCode }, stdout) =>
      exitCode === 3 && stdout.includes('Terminating due to java.lang.OutOfMemoryError'),
  },
  PYTHON: {
    sourceFile: 'main.py',
    compileCommand: (artifact) => [...PYTHON, '/sandbox/compile.py', 'main.py', artifact],
    runCommand: (artifact) => [...PYTHON, artifact],
    allowance: { timeLimitMs: 50, memoryLimitMb: 0 },
  },
};

export const withAllowance = (
  { allowance }: LanguageAdapter,
  limits: ProblemLimits,
): ProblemLimits => ({
  timeLimitMs: limits.timeLimitMs + allowance.timeLimitMs,
  memoryLimitMb: limits.memoryLimitMb + allowance.memoryLimitMb,
});

/** The limits a program really gets, which are stored with its result. */
export const effectiveLimits = (language: Language, limits: ProblemLimits): ProblemLimits =>
  withAllowance(LANGUAGES[language], limits);
