import type { Verdict } from '@codearbiter/shared';
import type { Database } from './client.ts';
import { DISPATCH_EVENT, REJUDGE_PRIORITY } from './outbox.ts';

export type CreateRejudgeResult =
  | { kind: 'created'; batchId: string }
  | { kind: 'problem_not_found' }
  | { kind: 'not_published' };

/**
 * Queues a new run against the published version for every submission to any
 * version of the problem, except those with an unfinished run against that
 * version. `current_judge_run_id` changes only when a new run finishes.
 */
export async function createRejudge(
  db: Database,
  request: { problemId: string; requestedBy: string },
): Promise<CreateRejudgeResult> {
  const { problemId, requestedBy } = request;
  return db.$transaction(
    async (tx): Promise<CreateRejudgeResult> => {
      // One rejudge of a problem at a time, so that run numbers cannot collide.
      const [problem] = await tx.$queryRaw<{ target: string | null }[]>`
        SELECT published_version_id AS target FROM problems
        WHERE id = ${problemId}::uuid FOR UPDATE`;
      if (!problem) return { kind: 'problem_not_found' };
      const targetVersionId = problem.target;
      if (!targetVersionId) return { kind: 'not_published' };

      const { id: batchId } = await tx.rejudgeBatch.create({
        data: { problemId, targetVersionId, requestedBy },
        select: { id: true },
      });
      await tx.$executeRaw`
        WITH runs AS (
          INSERT INTO judge_runs (submission_id, run_number, problem_version_id, rejudge_batch_id)
          SELECT s.id,
                 (SELECT max(r.run_number) + 1 FROM judge_runs r WHERE r.submission_id = s.id),
                 ${targetVersionId}::uuid, ${batchId}::uuid
          FROM submissions s JOIN problem_versions v ON v.id = s.problem_version_id
          WHERE v.problem_id = ${problemId}::uuid
            AND NOT EXISTS (
              SELECT 1 FROM judge_runs r
              WHERE r.submission_id = s.id AND r.status <> 'COMPLETED'
                AND r.problem_version_id = ${targetVersionId}::uuid)
          RETURNING id, submission_id
        )
        INSERT INTO outbox_events (judge_run_id, event_type, payload, priority)
        SELECT id, ${DISPATCH_EVENT},
               jsonb_build_object('submissionId', submission_id, 'judgeRunId', id),
               ${REJUDGE_PRIORITY}::int
        FROM runs`;
      return { kind: 'created', batchId };
    },
    { maxWait: 10_000, timeout: 60_000 },
  );
}

export interface RejudgeProgress {
  id: string;
  problemId: string;
  targetVersionId: string;
  createdAt: Date;
  total: number;
  completed: number;
  verdicts: Partial<Record<Verdict, number>>;
}

export async function findRejudge(db: Database, batchId: string): Promise<RejudgeProgress | null> {
  const batch = await db.rejudgeBatch.findUnique({
    where: { id: batchId },
    select: { id: true, problemId: true, targetVersionId: true, createdAt: true },
  });
  if (!batch) return null;
  const groups = await db.judgeRun.groupBy({
    by: ['verdict'],
    where: { rejudgeBatchId: batchId },
    _count: true,
  });
  const verdicts: Partial<Record<Verdict, number>> = {};
  let total = 0;
  let completed = 0;
  for (const { verdict, _count: count } of groups) {
    total += count;
    if (verdict === null) continue;
    completed += count;
    verdicts[verdict] = count;
  }
  return { ...batch, total, completed, verdicts };
}
