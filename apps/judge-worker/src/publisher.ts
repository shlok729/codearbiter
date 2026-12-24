// Moves outbox events to BullMQ and recovers stranded runs. It never touches
// Docker. Any number of these processes may run at once.
import {
  createDatabase,
  pruneOutbox,
  pruneSessions,
  reapExpiredRuns,
} from '@codearbiter/database';
import { JUDGE_QUEUE, PUBLISHER_HEARTBEATS, type JudgeJob } from '@codearbiter/shared';
import { Queue } from 'bullmq';
import { loadPublisherConfig } from './config.ts';
import { publishBatch, recoverLostJobs, type Dispatcher } from './dispatch.ts';
import { beat, serveHealth } from './health.ts';
import { createLogger } from './logger.ts';
import { createRedis, hintSender } from './redis.ts';
import { repeat } from './repeat.ts';

const REAP_LIMIT = 100;
const PRUNE_LIMIT = 1000;

const config = loadPublisherConfig(process.env);
const id = config.PUBLISHER_ID;
const logger = createLogger(config.LOG_LEVEL, id);
const db = createDatabase({ url: config.DATABASE_URL });
const redis = createRedis(config.REDIS_URL, logger);
const queue = new Queue<JudgeJob>(JUDGE_QUEUE, { connection: redis });
// The connection's own listener reports outages. BullMQ needs a listener too.
queue.on('error', (error) => {
  logger.debug({ err: error }, 'queue error');
});
const hint = hintSender(redis, logger);
const dispatcher: Dispatcher = { db, redis, queue, logger };
const startedAt = new Date().toISOString();
const stop = new AbortController();

async function reap(): Promise<boolean> {
  const settled = await reapExpiredRuns(db, {
    limit: REAP_LIMIT,
    retryBaseMs: config.RETRY_BASE_MS,
  });
  for (const run of settled) {
    logger.warn(run, 'lease expired');
    hint(run.submissionId);
  }
  return settled.length === REAP_LIMIT;
}

async function prune(): Promise<boolean> {
  const sessions = await pruneSessions(db, PRUNE_LIMIT);
  const events = await pruneOutbox(db, {
    retentionMs: config.OUTBOX_RETENTION_HOURS * 3_600_000,
    limit: PRUNE_LIMIT,
  });
  if (sessions + events > 0) logger.info({ sessions, events }, 'pruned');
  return sessions === PRUNE_LIMIT || events === PRUNE_LIMIT;
}

async function heartbeat(): Promise<boolean> {
  if (redis.status !== 'ready') return false;
  const counts = await queue.getJobCounts('waiting', 'prioritized', 'active');
  await beat(
    redis,
    PUBLISHER_HEARTBEATS,
    {
      id,
      startedAt,
      seenAt: new Date().toISOString(),
      queue: {
        waiting: (counts['waiting'] ?? 0) + (counts['prioritized'] ?? 0),
        active: counts['active'] ?? 0,
      },
    },
    config.HEARTBEAT_INTERVAL_MS,
  );
  return false;
}

const health =
  config.HEALTH_PORT === undefined
    ? null
    : await serveHealth(config.HEALTH_PORT, () => ({ status: 'ok', id, redis: redis.status }));

const task = (name: string, intervalMs: number, work: () => Promise<boolean>) =>
  repeat(name, work, { intervalMs, signal: stop.signal, logger });

const tasks = [
  task('publish', config.PUBLISH_INTERVAL_MS, () =>
    publishBatch(dispatcher, {
      limit: config.PUBLISH_BATCH_SIZE,
      staleMs: config.PUBLISH_STALE_MS,
    }),
  ),
  task('reap', config.REAPER_INTERVAL_MS, reap),
  task('recover', config.RECOVERY_INTERVAL_MS, async () => {
    await recoverLostJobs(dispatcher, config.RECOVERY_GRACE_MS);
    return false;
  }),
  task('prune', config.PRUNE_INTERVAL_MS, prune),
  task('heartbeat', config.HEARTBEAT_INTERVAL_MS, heartbeat),
];

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    stop.abort();
  });
}
logger.info('publisher started');

// Each task finishes its current step, so no event is left half published.
await Promise.all(tasks);
health?.close();
await redis.hdel(PUBLISHER_HEARTBEATS, id).catch(() => undefined);
redis.disconnect();
await db.$disconnect();
logger.info('publisher stopped');
