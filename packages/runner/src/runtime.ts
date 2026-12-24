import { z } from 'zod';
import type { SandboxLimits } from './limits.ts';

const MIB = 1024 * 1024;

/** `runc` shares the host's kernel, so it is for development only. */
export const SandboxRuntime = z.enum(['runc', 'runsc']);
export type SandboxRuntime = z.infer<typeof SandboxRuntime>;

/** How a runtime is made to apply one set of limits. */
export interface AppliedLimits {
  /** Enforced by the host's kernel on the whole container. */
  hostMemoryBytes: number;
  hostPids: number;
  /** Processes and threads, enforced by the sandbox's own kernel. */
  guestPids: number | null;
  /** Enforced by the supervisor, by sampling. */
  supervisorMemoryBytes: number | null;
  /** Main thread stack. Null keeps Docker's default. */
  stackBytes: number | null;
}

// Measured in docs/debugging-log.md (2026-12-24). gVisor's own memory counts on
// the host: about 12 MiB, and about 50 MiB with 64 processes.
const GVISOR_MEMORY_BYTES = 64 * MIB;
// gVisor's threads and helper processes count too: up to 309 in a fork bomb.
const GVISOR_PIDS = 512;

export function applyLimits(runtime: SandboxRuntime, limits: SandboxLimits): AppliedLimits {
  if (runtime === 'runc') {
    return {
      hostMemoryBytes: limits.memoryBytes,
      hostPids: limits.pids,
      // The kernel counts processes per user on the whole host, not per container.
      guestPids: null,
      supervisorMemoryBytes: null,
      stackBytes: limits.stackBytes,
    };
  }
  // gVisor enforces no cgroup limits inside the sandbox, and reaching a host limit
  // ends the sandbox and its supervisor. The host limits are only a backstop.
  const hostMemoryBytes = limits.memoryBytes + GVISOR_MEMORY_BYTES;
  return {
    hostMemoryBytes,
    hostPids: GVISOR_PIDS,
    guestPids: limits.pids,
    supervisorMemoryBytes: limits.memoryBytes,
    // Higher than the memory limit. Otherwise deep recursion could reach the end of
    // the stack between two samples, and give RE or MLE by chance.
    stackBytes: limits.stackBytes === null ? null : hostMemoryBytes,
  };
}
