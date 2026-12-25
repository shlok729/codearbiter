import type { Database } from './client.ts';
import { Prisma } from './generated/prisma/client.ts';
import { milliseconds, type Transaction } from './sql.ts';

export const DISPATCH_EVENT = 'judge_run.dispatch';
/** Lower numbers go first, both here and in BullMQ. */
export const LIVE_PRIORITY = 1;
export const REJUDGE_PRIORITY = 10;

/** Asks for a run to be put on the queue, now or after a delay. */
export async function insertDispatchEvent(
  tx: Transaction,
  judgeRunId: string,
  { delayMs, error }: { delayMs: number; error: string | null },
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO outbox_events (judge_run_id, event_type, payload, priority, next_attempt_at, last_error)
    SELECT id, ${DISPATCH_EVENT},
           jsonb_build_object('submissionId', submission_id, 'judgeRunId', id),
           CASE WHEN rejudge_batch_id IS NULL THEN ${LIVE_PRIORITY}::int ELSE ${REJUDGE_PRIORITY}::int END,
           now() + ${milliseconds(delayMs)}, ${error}
    FROM judge_runs WHERE id = ${judgeRunId}::uuid`;
}

export interface ClaimedEvent {
  id: string;
  judgeRunId: string;
  submissionId: string;
  priority: number;
  /** Identifies this claim, so that a publisher that lost it changes nothing. */
  attempts: number;
}

/**
 * Takes due events, most urgent first, including those of a publisher that
 * stopped halfway. Commits before the caller talks to Redis.
 */
export async function claimOutboxEvents(
  db: Database,
  { limit, staleMs }: { limit: number; staleMs: number },
): Promise<ClaimedEvent[]> {
  const events = await db.$queryRaw<ClaimedEvent[]>`
    WITH due AS MATERIALIZED (
      SELECT id FROM outbox_events
      WHERE (status = 'PENDING' AND next_attempt_at <= now())
         OR (status = 'PUBLISHING' AND locked_at < now() - ${milliseconds(staleMs)})
      ORDER BY priority, next_attempt_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    )
    UPDATE outbox_events e
    SET status = 'PUBLISHING', locked_at = now(), attempts = e.attempts + 1
    FROM due, judge_runs r
    WHERE e.id = due.id AND r.id = e.judge_run_id
    RETURNING e.id, e.judge_run_id AS "judgeRunId", r.submission_id AS "submissionId",
              e.priority, e.attempts`;
  return events.sort((a, b) => a.priority - b.priority);
}

export async function markEventPublished(db: Database, event: ClaimedEvent): Promise<void> {
  await db.$executeRaw`
    UPDATE outbox_events SET status = 'PUBLISHED', published_at = now(), locked_at = NULL
    WHERE id = ${event.id}::uuid AND status = 'PUBLISHING' AND attempts = ${event.attempts}::int`;
}

/** After a failed publish. The event is due again at once; the publisher backs off. */
export async function returnEvent(
  db: Database,
  event: ClaimedEvent,
  error: string,
): Promise<void> {
  await db.$executeRaw`
    UPDATE outbox_events SET status = 'PENDING', locked_at = NULL, last_error = ${error}
    WHERE id = ${event.id}::uuid AND status = 'PUBLISHING' AND attempts = ${event.attempts}::int`;
}

export interface QueuedRun {
  judgeRunId: string;
  createdAt: Date;
  /** The last event published for it. */
  outboxEventId: string | null;
}

/**
 * Queued runs that rely on a BullMQ job: every event for them was published, at
 * least `graceMs` ago. The caller checks whether the job still exists.
 */
export async function findPublishedQueuedRuns(
  db: Database,
  options: { graceMs: number; limit: number; after: QueuedRun | null },
): Promise<QueuedRun[]> {
  const { graceMs, limit, after } = options;
  const from = after
    ? Prisma.sql`AND (r.created_at, r.id) > (${after.createdAt}::timestamptz, ${after.judgeRunId}::uuid)`
    : Prisma.empty;
  return db.$queryRaw<QueuedRun[]>`
    SELECT r.id AS "judgeRunId", r.created_at AS "createdAt", e.id AS "outboxEventId"
    FROM judge_runs r
    LEFT JOIN LATERAL (
      SELECT id, published_at FROM outbox_events
      WHERE judge_run_id = r.id AND status = 'PUBLISHED'
      ORDER BY published_at DESC LIMIT 1
    ) e ON true
    WHERE r.status = 'QUEUED' ${from}
      AND NOT EXISTS (
        SELECT 1 FROM outbox_events p WHERE p.judge_run_id = r.id AND p.status <> 'PUBLISHED')
      AND coalesce(e.published_at, r.created_at) < now() - ${milliseconds(graceMs)}
    ORDER BY r.created_at, r.id
    LIMIT ${limit}`;
}

/** Dispatches a queued run again, unless it moved on or an event is already waiting. */
export async function redispatchRun(db: Database, judgeRunId: string): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const locked = await tx.$queryRaw<unknown[]>`
      SELECT id FROM judge_runs WHERE id = ${judgeRunId}::uuid AND status = 'QUEUED'
      FOR UPDATE SKIP LOCKED`;
    if (locked.length === 0) return false;
    // A separate statement, so that it sees what another reaper just committed.
    const waiting = await tx.outboxEvent.count({
      where: { judgeRunId, status: { not: 'PUBLISHED' } },
    });
    if (waiting > 0) return false;
    await insertDispatchEvent(tx, judgeRunId, { delayMs: 0, error: 'job missing from Redis' });
    return true;
  });
}

/** Deletes published events of finished runs. Those of queued runs are still needed. */
export async function pruneOutbox(
  db: Database,
  { retentionMs, limit }: { retentionMs: number; limit: number },
): Promise<number> {
  return db.$executeRaw`
    DELETE FROM outbox_events WHERE id IN (
      SELECT e.id FROM outbox_events e JOIN judge_runs r ON r.id = e.judge_run_id
      WHERE e.status = 'PUBLISHED' AND e.published_at < now() - ${milliseconds(retentionMs)}
        AND r.status = 'COMPLETED'
      ORDER BY e.published_at LIMIT ${limit})`;
}

export async function pruneSessions(db: Database, limit: number): Promise<number> {
  return db.$executeRaw`
    DELETE FROM sessions WHERE id IN (
      SELECT id FROM sessions WHERE expires_at < now() ORDER BY expires_at LIMIT ${limit})`;
}

export interface OutboxBacklog {
  pending: number;
  publishing: number;
  /** How long the oldest event has been due. Null when none is. */
  oldestDueSeconds: number | null;
}

export async function outboxBacklog(db: Database): Promise<OutboxBacklog> {
  const [row] = await db.$queryRaw<OutboxBacklog[]>`
    SELECT count(*) FILTER (WHERE status = 'PENDING')::int AS pending,
           count(*) FILTER (WHERE status = 'PUBLISHING')::int AS publishing,
           extract(epoch FROM now() - min(next_attempt_at)
             FILTER (WHERE next_attempt_at <= now()))::float8 AS "oldestDueSeconds"
    FROM outbox_events WHERE status <> 'PUBLISHED'`;
  return row ?? { pending: 0, publishing: 0, oldestDueSeconds: null };
}

export type UnfinishedRuns = Record<'QUEUED' | 'COMPILING' | 'JUDGING', number>;

export async function countUnfinishedRuns(db: Database): Promise<UnfinishedRuns> {
  const count = (status: keyof UnfinishedRuns) => db.judgeRun.count({ where: { status } });
  const [QUEUED, COMPILING, JUDGING] = await Promise.all([
    count('QUEUED'),
    count('COMPILING'),
    count('JUDGING'),
  ]);
  return { QUEUED, COMPILING, JUDGING };
}
