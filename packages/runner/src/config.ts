import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { Language } from '@codearbiter/shared';
import { z } from 'zod';
import { SandboxRuntime } from './runtime.ts';

export interface RunnerConfig {
  runtime: SandboxRuntime;
  /** Languages without an image are not available. */
  images: Partial<Record<Language, string>>;
  /** CPUs that sandboxes may use, in Docker's cpuset syntax. Unset means any. */
  cpuset: string | undefined;
  /** Parent of the per-run job directories. The Docker daemon must see the same path. */
  jobRoot: string;
  /** Labels every container, so that one process can find its own leftovers. */
  instanceId: string;
  seccompProfile: string;
}

const Environment = z
  .object({
    NODE_ENV: z.string().optional(),
    SANDBOX_RUNTIME: SandboxRuntime.default('runc'),
    SANDBOX_IMAGE_CPP20: z.string().min(1).default('codearbiter/sandbox-cpp:dev'),
    SANDBOX_IMAGE_JAVA: z.string().min(1).default('codearbiter/sandbox-java:dev'),
    SANDBOX_IMAGE_PYTHON: z.string().min(1).default('codearbiter/sandbox-python:dev'),
    JUDGE_CPUSET: z
      .string()
      .regex(/^\d+(-\d+)?(,\d+(-\d+)?)*$/, 'must look like "0-3" or "0,2,4"')
      .optional(),
    // Mount options are comma separated, so a comma in the path would break them.
    JUDGE_JOB_ROOT: z
      .string()
      .regex(/^\/[^,]*$/, 'must be an absolute path without commas')
      .default(tmpdir()),
    JUDGE_INSTANCE_ID: z.string().min(1).optional(),
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.SANDBOX_RUNTIME === 'runsc', {
    path: ['SANDBOX_RUNTIME'],
    error: 'must be runsc when NODE_ENV is production',
  });

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RunnerConfig {
  // Empty variables count as unset.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = Environment.safeParse(present);
  if (!parsed.success) {
    throw new Error(`Invalid runner configuration:\n${z.prettifyError(parsed.error)}`);
  }
  return {
    runtime: parsed.data.SANDBOX_RUNTIME,
    images: {
      CPP20: parsed.data.SANDBOX_IMAGE_CPP20,
      JAVA: parsed.data.SANDBOX_IMAGE_JAVA,
      PYTHON: parsed.data.SANDBOX_IMAGE_PYTHON,
    },
    cpuset: parsed.data.JUDGE_CPUSET,
    jobRoot: parsed.data.JUDGE_JOB_ROOT,
    instanceId: parsed.data.JUDGE_INSTANCE_ID ?? randomUUID(),
    seccompProfile: fileURLToPath(
      new URL('../../../docker/sandbox-config/seccomp.json', import.meta.url),
    ),
  };
}
