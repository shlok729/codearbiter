import type { Database } from '@codearbiter/database';
import {
  PUBLISHER_HEARTBEATS,
  PublisherHeartbeat,
  WORKER_HEARTBEATS,
  WorkerHeartbeat,
  type SystemStatus,
} from '@codearbiter/shared';
import type { Redis } from 'ioredis';
import type { z } from 'zod';

/** Heartbeats expire in Redis, so every field present is a live process. */
async function heartbeats<Schema extends z.ZodType<{ id: string }>>(
  redis: Redis,
  key: string,
  schema: Schema,
): Promise<z.output<Schema>[]> {
  const values = await redis.hvals(key);
  return values
    .map((value) => schema.parse(JSON.parse(value)))
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function processes(redis: Redis | null) {
  if (!redis) return { redis: 'not_configured' as const, workers: null, publishers: null };
  try {
    const [workers, publishers] = await Promise.all([
      heartbeats(redis, WORKER_HEARTBEATS, WorkerHeartbeat),
      heartbeats(redis, PUBLISHER_HEARTBEATS, PublisherHeartbeat),
    ]);
    return { redis: 'up' as const, workers, publishers };
  } catch {
    return { redis: 'down' as const, workers: null, publishers: null };
  }
}

/** Runs and outbox come from PostgreSQL. Processes and the queue are only reported by heartbeats. */
export async function systemStatus(db: Database, redis: Redis | null): Promise<SystemStatus> {
  const [queued, compiling, judging, [outbox], live] = await Promise.all([
    db.judgeRun.count({ where: { status: 'QUEUED' } }),
    db.judgeRun.count({ where: { status: 'COMPILING' } }),
    db.judgeRun.count({ where: { status: 'JUDGING' } }),
    db.$queryRaw<{ pending: number; publishing: number; oldest: number | null }[]>`
      SELECT count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
             count(*) FILTER (WHERE status = 'PUBLISHING')::int AS publishing,
             extract(epoch FROM now() - min(next_attempt_at)
               FILTER (WHERE next_attempt_at <= now()))::float8 AS oldest
      FROM outbox_events WHERE status <> 'PUBLISHED'`,
    processes(redis),
  ]);
  return {
    runs: { QUEUED: queued, COMPILING: compiling, JUDGING: judging },
    outbox: {
      pending: outbox?.pending ?? 0,
      publishing: outbox?.publishing ?? 0,
      oldestDueSeconds: outbox?.oldest ?? null,
    },
    ...live,
  };
}
