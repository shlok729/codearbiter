import { countUnfinishedRuns, outboxBacklog, type Database } from '@codearbiter/database';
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
  const [runs, outbox, live] = await Promise.all([
    countUnfinishedRuns(db),
    outboxBacklog(db),
    processes(redis),
  ]);
  return { runs, outbox, ...live };
}
