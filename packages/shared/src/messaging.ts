import { z } from 'zod';
import { Timestamp, Uuid } from './api/common.ts';

// What the processes tell each other through Redis. All of it can be lost: jobs
// are rebuilt from PostgreSQL, hints are backed by polling, and heartbeats recur.

export const JUDGE_QUEUE = 'judge-runs';

/** Identifiers only. The worker reads everything else from PostgreSQL. */
export const JudgeJob = z.strictObject({
  submissionId: Uuid,
  judgeRunId: Uuid,
  outboxEventId: Uuid,
});
export type JudgeJob = z.infer<typeof JudgeJob>;

/** BullMQ rejects two-part IDs that contain a colon. */
export const judgeJobId = (judgeRunId: string, outboxEventId: string) =>
  `${judgeRunId}_${outboxEventId}`;

/** Pub/Sub channel saying that a submission changed. It carries no result. */
export const SUBMISSION_HINTS = 'codearbiter:submission-hints';
export const SubmissionHint = z.strictObject({ submissionId: Uuid });

/** Redis hashes from process ID to heartbeat. Each field expires on its own. */
export const WORKER_HEARTBEATS = 'codearbiter:workers';
export const PUBLISHER_HEARTBEATS = 'codearbiter:publishers';

const count = z.int().min(0);
const heartbeat = { id: z.string(), startedAt: Timestamp, seenAt: Timestamp };

export const WorkerHeartbeat = z.strictObject({
  ...heartbeat,
  concurrency: count,
  activeRuns: count,
});
export type WorkerHeartbeat = z.infer<typeof WorkerHeartbeat>;

export const PublisherHeartbeat = z.strictObject({
  ...heartbeat,
  queue: z.strictObject({ waiting: count, active: count }),
});
export type PublisherHeartbeat = z.infer<typeof PublisherHeartbeat>;
