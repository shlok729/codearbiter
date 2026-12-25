import { z } from 'zod';

const Flag = z.enum(['true', 'false']).transform((value) => value === 'true');
const count = (fallback: number) => z.coerce.number().int().min(1).default(fallback);

const Environment = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  REDIS_URL: z.url({ protocol: /^rediss?$/ }).optional(),
  /** The only origin allowed to send mutating requests. */
  APP_ORIGIN: z.url({ protocol: /^https?$/ }).transform((value) => new URL(value).origin),
  API_HOST: z.string().default('127.0.0.1'),
  API_PORT: z.coerce.number().int().min(0).max(65_535).default(4000),
  /** Serves /metrics on a port of its own, which no proxy may route to. Off when unset. */
  METRICS_PORT: z.coerce.number().int().min(1).max(65_535).optional(),
  METRICS_HOST: z.string().default('127.0.0.1'),
  /** Longest a statement may run, enforced by PostgreSQL. */
  DB_STATEMENT_TIMEOUT_MS: count(15_000),
  /** Longest to wait for PostgreSQL to answer, in case it hangs. */
  DB_QUERY_TIMEOUT_MS: count(20_000),
  /** Turn off only for local development over plain HTTP. */
  COOKIE_SECURE: Flag.default(true),
  /** Public registration stays off until the M5 isolation tests pass. */
  REGISTRATION_ENABLED: Flag.default(false),
  /** Reverse proxies in front of the API, needed to see real client addresses. */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(0),
  SESSION_TTL_HOURS: count(168),
  RATE_LIMIT_AUTH_IP_PER_MINUTE: count(30),
  RATE_LIMIT_AUTH_ACCOUNT_PER_MINUTE: count(10),
  RATE_LIMIT_SUBMISSIONS_PER_MINUTE: count(10),
  /** Open event streams per user, in each API process. */
  SSE_MAX_STREAMS_PER_USER: count(5),
  /** How often a stream reads PostgreSQL without being told to. */
  SSE_POLL_INTERVAL_MS: count(5000),
  SSE_KEEPALIVE_MS: count(15_000),
  /** Streams end after this, so that a browser reconnects and is authenticated again. */
  SSE_MAX_DURATION_MS: count(900_000),
  LOG_LEVEL: z.enum(['silent', 'error', 'warn', 'info', 'debug']).default('info'),
}).refine((env) => env.DB_QUERY_TIMEOUT_MS > env.DB_STATEMENT_TIMEOUT_MS, {
  path: ['DB_QUERY_TIMEOUT_MS'],
  error: 'must be longer than DB_STATEMENT_TIMEOUT_MS',
});

export type Config = z.infer<typeof Environment>;

export function loadConfig(env: NodeJS.ProcessEnv): Config {
  // Empty variables count as unset.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = Environment.safeParse(present);
  if (!parsed.success) {
    // Names and reasons only: a rejected value may be a password.
    const problems = parsed.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
    throw new Error(`Invalid configuration:\n${problems.join('\n')}`);
  }
  return parsed.data;
}
