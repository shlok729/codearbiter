// Judges runs. The only process with access to Docker. Start as many as needed,
// each with its own WORKER_ID.
import { mkdir } from 'node:fs/promises';
import { createDatabase } from '@codearbiter/database';
import {
  findImageId,
  loadConfig as loadRunnerConfig,
  probeSandbox,
  requireRuntime,
} from '@codearbiter/runner';
import { Language, JUDGE_QUEUE, JudgeJob, WORKER_HEARTBEATS } from '@codearbiter/shared';
import { Worker } from 'bullmq';
import { loadWorkerConfig } from './config.ts';
import { beat, serveHealth } from './health.ts';
import { createLogger } from './logger.ts';
import { createWorkerMetrics } from './metrics.ts';
import { processRun, type JudgeContext } from './process-run.ts';
import { createRedis, createWorkerRedis, hintSender } from './redis.ts';
import { pause, repeat } from './repeat.ts';
import { sweepOwn, sweepStale } from './sweep.ts';

/** For removing containers after the grace period, before exiting anyway. */
const FORCED_EXIT_MS = 15_000;

const config = loadWorkerConfig(process.env);
const id = config.WORKER_ID;
const logger = createLogger(config.LOG_LEVEL, id);
const runner = { ...loadRunnerConfig(process.env), instanceId: id };
await mkdir(runner.jobRoot, { recursive: true, mode: 0o700 });

// Without Docker a worker would only use up attempts, so do not start.
await requireRuntime(runner.runtime);
await sweepOwn(runner, logger);
await Promise.all(
  Language.options.map(async (language) => {
    const image = runner.images[language] ?? '';
    const imageId = await findImageId(image);
    if (!imageId) {
      logger.error({ language, image }, 'sandbox image not found');
      if (process.env['NODE_ENV'] === 'production') throw new Error(`no sandbox image for ${language}`);
      return;
    }
    // Pinned by ID, so that the stored image is the one that ran.
    runner.images[language] = imageId;
    // A sandbox that does not work would also use up attempts.
    await probeSandbox(language, runner);
  }),
);

const db = createDatabase({ url: config.DATABASE_URL, maxConnections: config.WORKER_CONCURRENCY * 2 + 2 });
const redis = createRedis(config.REDIS_URL, logger);
const queueRedis = createWorkerRedis(config.REDIS_URL, logger);
const giveUp = new AbortController();
const stop = new AbortController();
const metrics = createWorkerMetrics(config.WORKER_CONCURRENCY);
const context: JudgeContext = {
  config,
  db,
  logger,
  hint: hintSender(redis, logger),
  metrics,
  runner,
  giveUp: giveUp.signal,
};

let activeRuns = 0;
let stopping = false;
const health = await serveHealth(
  config,
  () => ({
    status: stopping ? 'stopping' : 'ok',
    id,
    activeRuns,
    concurrency: config.WORKER_CONCURRENCY,
    redis: redis.status,
  }),
  metrics,
);

const worker = new Worker<JudgeJob>(
  JUDGE_QUEUE,
  async (job) => {
    const parsed = JudgeJob.safeParse(job.data);
    if (!parsed.success) {
      logger.error({ jobId: job.id }, 'malformed job ignored');
      return;
    }
    metrics.activeRuns.set(++activeRuns);
    try {
      await processRun(context, parsed.data.judgeRunId);
    } catch (error) {
      // Not claimed. The run stays queued, and the publisher finds it again.
      logger.error({ err: error, judgeRunId: parsed.data.judgeRunId }, 'cannot claim the run');
      throw error;
    } finally {
      metrics.activeRuns.set(--activeRuns);
    }
  },
  { connection: queueRedis, concurrency: config.WORKER_CONCURRENCY, name: id },
);
// Includes jobs whose Redis entry vanished. Results do not depend on them.
worker.on('error', (error) => {
  logger.debug({ err: error }, 'queue error');
});

const startedAt = new Date().toISOString();
const task = (name: string, intervalMs: number, work: () => Promise<void>) =>
  repeat(name, () => work().then(() => false), { intervalMs, signal: stop.signal, logger });
const tasks = [
  task('sweep', config.SWEEP_INTERVAL_MS, () => sweepStale(db, runner, logger)),
  task('heartbeat', config.HEARTBEAT_INTERVAL_MS, async () => {
    if (redis.status !== 'ready') return;
    const seenAt = new Date().toISOString();
    const heartbeat = { id, startedAt, seenAt, concurrency: config.WORKER_CONCURRENCY, activeRuns };
    await beat(redis, WORKER_HEARTBEATS, heartbeat, config.HEARTBEAT_INTERVAL_MS);
  }),
];

/**
 * BullMQ closes only after telling Redis about its last jobs, which never
 * happens during an outage. PostgreSQL already has the results by then.
 */
async function idleWithoutRedis(): Promise<void> {
  while (!stop.signal.aborted && (activeRuns > 0 || queueRedis.status === 'ready')) {
    await pause(200, stop.signal);
  }
}

async function shutdown(): Promise<void> {
  // Takes no new jobs and waits for the current ones.
  const closed = worker.close();
  const timer = setTimeout(() => {
    giveUp.abort();
  }, config.SHUTDOWN_GRACE_MS);
  await Promise.race([closed, idleWithoutRedis()]);
  clearTimeout(timer);
  stop.abort();
  await Promise.all(tasks);
  health?.close();
  await redis.hdel(WORKER_HEARTBEATS, id).catch(() => undefined);
  redis.disconnect();
  queueRedis.disconnect();
  await db.$disconnect();
  logger.info('worker stopped');
  process.exit(0); // BullMQ may still be trying to reconnect.
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (stopping) {
      giveUp.abort(); // Asked twice, so do not wait.
      return;
    }
    stopping = true;
    logger.info({ signal, activeRuns }, 'shutting down');
    setTimeout(() => {
      logger.error('shutdown took too long');
      process.exit(1);
    }, config.SHUTDOWN_GRACE_MS + FORCED_EXIT_MS).unref();
    shutdown().catch((error: unknown) => {
      logger.fatal({ err: error }, 'shutdown failed');
      process.exit(1);
    });
  });
}
logger.info({ concurrency: config.WORKER_CONCURRENCY, sandboxRuntime: runner.runtime }, 'worker started');
