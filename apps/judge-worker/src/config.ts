import { hostname } from 'node:os';
import { z } from 'zod';

const count = (fallback: number) => z.coerce.number().int().min(1).default(fallback);

// It becomes a container label and a Redis field, so keep it plain.
const ProcessId = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,64}$/, 'use up to 64 letters, digits, dots, hyphens or underscores')
  .default(() => `${hostname().replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 50)}-${process.pid}`);

const shared = {
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }),
  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
  /** Serves /healthz and /metrics. Off when unset. Never expose it publicly. */
  HEALTH_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
  HEALTH_HOST: z.string().default('127.0.0.1'),
  HEARTBEAT_INTERVAL_MS: count(5000),
  /** Delay before the first infrastructure retry. Doubles with each attempt. */
  RETRY_BASE_MS: count(5000),
};

const WorkerEnvironment = z.object({
  ...shared,
  /** Must be unique among running workers: at startup its old containers are removed. */
  WORKER_ID: ProcessId,
  WORKER_CONCURRENCY: count(2),
  /** How long a run stays reserved without a renewal. Renewed three times as often. */
  LEASE_MS: z.coerce.number().int().min(1000).default(30_000),
  SWEEP_INTERVAL_MS: count(30_000),
  /** How long a stopping worker lets runs finish before giving them back. */
  SHUTDOWN_GRACE_MS: z.coerce.number().int().min(0).default(20_000),
});
export type WorkerConfig = z.infer<typeof WorkerEnvironment>;

const PublisherEnvironment = z.object({
  ...shared,
  PUBLISHER_ID: ProcessId,
  PUBLISH_INTERVAL_MS: count(250),
  PUBLISH_BATCH_SIZE: count(100),
  /** When an event claimed by a publisher that died is taken over. */
  PUBLISH_STALE_MS: count(30_000),
  REAPER_INTERVAL_MS: count(5000),
  /** How often queued runs are checked for a missing job. */
  RECOVERY_INTERVAL_MS: count(15_000),
  /** How long after publishing a missing job counts as lost. */
  RECOVERY_GRACE_MS: count(15_000),
  PRUNE_INTERVAL_MS: count(600_000),
  OUTBOX_RETENTION_HOURS: count(168),
});
export type PublisherConfig = z.infer<typeof PublisherEnvironment>;

function load<Schema extends z.ZodType>(schema: Schema, env: NodeJS.ProcessEnv): z.infer<Schema> {
  // Empty variables count as unset.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = schema.safeParse(present);
  if (!parsed.success) {
    // Names and reasons only: a rejected value may be a password.
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid configuration:\n${problems.join('\n')}`);
  }
  return parsed.data;
}

export const loadWorkerConfig = (env: NodeJS.ProcessEnv) => load(WorkerEnvironment, env);
export const loadPublisherConfig = (env: NodeJS.ProcessEnv) => load(PublisherEnvironment, env);
