import {
  claimOutboxEvents,
  findPublishedQueuedRuns,
  markEventPublished,
  redispatchRun,
  returnEvent,
  type ClaimedEvent,
  type Database,
  type QueuedRun,
} from '@codearbiter/database';
import { judgeJobId, type JudgeJob } from '@codearbiter/shared';
import type { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { Logger } from './logger.ts';

const ADD_TIMEOUT_MS = 5000;
const RECOVERY_PAGE = 500;

export interface Dispatcher {
  db: Database;
  redis: Redis;
  queue: Queue<JudgeJob>;
  logger: Logger;
}

function requireRedis(redis: Redis): void {
  if (redis.status !== 'ready') throw new Error('Redis is not connected');
}

/** BullMQ waits for a lost connection to return, so give up after a while. */
async function withTimeout<T>(work: Promise<T>): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error('timed out adding a job'));
    }, ADD_TIMEOUT_MS);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function publish({ db, queue }: Dispatcher, event: ClaimedEvent): Promise<void> {
  const { id: outboxEventId, judgeRunId, submissionId, priority } = event;
  try {
    await withTimeout(
      queue.add(
        'judge',
        { submissionId, judgeRunId, outboxEventId },
        {
          jobId: judgeJobId(judgeRunId, outboxEventId),
          priority,
          // PostgreSQL owns retries, and a finished job must not look like a live one.
          attempts: 1,
          removeOnComplete: true,
          removeOnFail: true,
        },
      ),
    );
  } catch (error) {
    await returnEvent(db, event, error instanceof Error ? error.message.slice(0, 200) : 'unknown');
    throw error;
  }
  // If this is never reached, the event is published again. The duplicate job
  // has the same ID, or finds that the run is already taken.
  await markEventPublished(db, event);
}

/** Moves due events to BullMQ. Returns true if there may be more. */
export async function publishBatch(
  dispatcher: Dispatcher,
  options: { limit: number; staleMs: number },
): Promise<boolean> {
  // Checked first, so that an outage does not touch the outbox at all.
  requireRedis(dispatcher.redis);
  const events = await claimOutboxEvents(dispatcher.db, options);
  const results = await Promise.allSettled(events.map((event) => publish(dispatcher, event)));
  for (const { id, judgeRunId, submissionId } of events) {
    dispatcher.logger.debug({ outboxEventId: id, judgeRunId, submissionId }, 'event handled');
  }
  const failed = results.find((result) => result.status === 'rejected');
  if (failed) throw failed.reason;
  return events.length === options.limit;
}

/** Dispatches queued runs again if Redis no longer has their job. */
export async function recoverLostJobs(
  { db, redis, queue, logger }: Dispatcher,
  graceMs: number,
): Promise<number> {
  requireRedis(redis);
  let recovered = 0;
  let after: QueuedRun | null = null;
  for (;;) {
    const runs: QueuedRun[] = await findPublishedQueuedRuns(db, {
      graceMs,
      limit: RECOVERY_PAGE,
      after,
    });
    // Finished and failed jobs are removed, so a job exists only while it is live.
    const jobs = redis.pipeline();
    for (const { judgeRunId, outboxEventId } of runs) {
      jobs.exists(queue.toKey(judgeJobId(judgeRunId, outboxEventId ?? 'none')));
    }
    const replies = (await jobs.exec()) ?? [];
    for (const [index, run] of runs.entries()) {
      const [error, exists] = replies[index] ?? [new Error('no reply from Redis')];
      if (error) throw error;
      if (exists === 0 && (await redispatchRun(db, run.judgeRunId))) {
        logger.warn({ judgeRunId: run.judgeRunId }, 'job was lost, dispatching again');
        recovered++;
      }
    }
    after = runs.at(-1) ?? null;
    if (runs.length < RECOVERY_PAGE) return recovered;
  }
}
