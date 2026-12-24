import type { ProblemLimits } from '@codearbiter/shared';

const KIB = 1024;
const MIB = 1024 * KIB;

/** What one container may use. */
export interface SandboxLimits {
  cpuMs: number;
  wallMs: number;
  memoryBytes: number;
  /** Size of /tmp. Its contents also count towards the memory limit. */
  tmpfsBytes: number;
  pids: number;
  /** Container stdout: program output, or the artifact when compiling. */
  outputBytes: number;
  stderrBytes: number;
  /** Largest single file the program may write. */
  fileBytes: number;
  /** Main thread stack. Null keeps Docker's default. */
  stackBytes: number | null;
}

/** Catches sleeping programs without punishing a busy host. */
const wallLimit = (cpuMs: number) => 2 * cpuMs + 1000;

export function runLimits({ timeLimitMs, memoryLimitMb }: ProblemLimits): SandboxLimits {
  const memoryBytes = memoryLimitMb * MIB;
  return {
    cpuMs: timeLimitMs,
    wallMs: wallLimit(timeLimitMs),
    memoryBytes,
    tmpfsBytes: 64 * MIB,
    pids: 64,
    outputBytes: 16 * MIB,
    stderrBytes: 64 * KIB,
    fileBytes: 64 * MIB,
    // Deep recursion is then governed by the memory limit alone.
    stackBytes: memoryBytes,
  };
}

// GCC needs about 7 s for a program that uses much of the C++ library, and more
// under gVisor (docs/debugging-log.md, 2026-12-24).
const COMPILE_CPU_MS = 30_000;

export const COMPILE_LIMITS: SandboxLimits = {
  cpuMs: COMPILE_CPU_MS,
  wallMs: wallLimit(COMPILE_CPU_MS),
  memoryBytes: 768 * MIB,
  tmpfsBytes: 128 * MIB,
  pids: 64,
  outputBytes: 32 * MIB,
  stderrBytes: 64 * KIB,
  fileBytes: 32 * MIB,
  stackBytes: null,
};

/**
 * Extra time for container start-up and output transfer before the host gives
 * up on the supervisor and removes the container.
 */
export const HOST_DEADLINE_MARGIN_MS = 15_000;
