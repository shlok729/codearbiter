import { createHash, randomUUID } from 'node:crypto';
import type { Language, RunStatus } from '@codearbiter/shared';
import type { Database } from './client.ts';

export const DISPATCH_EVENT = 'judge_run.dispatch';
/** Lower numbers are published first. Rejudges will use a higher one. */
export const LIVE_PRIORITY = 1;

export interface NewSubmission {
  userId: string;
  problemId: string;
  language: Language;
  sourceCode: string;
  idempotencyKey: string;
}

export type CreateSubmissionResult =
  | {
      kind: 'created' | 'replayed';
      submissionId: string;
      judgeRunId: string;
      status: RunStatus;
    }
  /** The key was already used for different content. */
  | { kind: 'key_reused' }
  /** No such problem, or it is not published. */
  | { kind: 'problem_not_found' };

function requestHash(request: NewSubmission): string {
  return createHash('sha256')
    .update(JSON.stringify([request.problemId, request.language, request.sourceCode]))
    .digest('hex');
}

/**
 * Stores a submission, its first judge run and the outbox event in one
 * transaction, so that all of them exist or none does.
 */
export async function createSubmission(
  db: Database,
  request: NewSubmission,
): Promise<CreateSubmissionResult> {
  const hash = requestHash(request);
  const { userId, idempotencyKey } = request;

  return db.$transaction(
    async (tx): Promise<CreateSubmissionResult> => {
      const findExisting = async (): Promise<CreateSubmissionResult | null> => {
        const existing = await tx.submission.findUnique({
          where: { userId_idempotencyKey: { userId, idempotencyKey } },
          select: {
            id: true,
            requestHash: true,
            judgeRuns: { where: { runNumber: 1 }, select: { id: true, status: true } },
          },
        });
        if (!existing) return null;
        if (existing.requestHash !== hash) return { kind: 'key_reused' };
        const [run] = existing.judgeRuns;
        if (!run) throw new Error(`submission ${existing.id} has no first run`);
        return {
          kind: 'replayed',
          submissionId: existing.id,
          judgeRunId: run.id,
          status: run.status,
        };
      };

      // Checked first, so that a retry still works after the problem is unpublished.
      const earlier = await findExisting();
      if (earlier) return earlier;

      const problem = await tx.problem.findUnique({
        where: { id: request.problemId },
        select: { publishedVersionId: true },
      });
      const problemVersionId = problem?.publishedVersionId;
      if (!problemVersionId) return { kind: 'problem_not_found' };

      // A concurrent request with the same key makes this wait for the other
      // transaction, then insert nothing if that one committed.
      const submissionId = randomUUID();
      const inserted = await tx.submission.createMany({
        data: {
          id: submissionId,
          userId,
          problemVersionId,
          language: request.language,
          sourceCode: request.sourceCode,
          idempotencyKey,
          requestHash: hash,
        },
        skipDuplicates: true,
      });
      if (inserted.count === 0) {
        const winner = await findExisting();
        if (!winner) throw new Error('idempotency conflict without a stored submission');
        return winner;
      }

      const run = await tx.judgeRun.create({
        data: { submissionId, runNumber: 1, problemVersionId },
        select: { id: true, status: true },
      });
      await tx.submission.update({
        where: { id: submissionId },
        data: { currentJudgeRunId: run.id },
      });
      await tx.outboxEvent.create({
        data: {
          judgeRunId: run.id,
          eventType: DISPATCH_EVENT,
          payload: { submissionId, judgeRunId: run.id },
          priority: LIVE_PRIORITY,
        },
      });
      return { kind: 'created', submissionId, judgeRunId: run.id, status: run.status };
    },
    // Duplicates wait here for the winner, so allow for a busy connection pool.
    { maxWait: 10_000, timeout: 10_000 },
  );
}
