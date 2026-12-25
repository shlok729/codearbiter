// Ownership of judge runs. PostgreSQL decides who may judge a run: a claim
// increments `lease_token`, and every later write must present that token and
// the status it expects. All lease times come from the database clock.
import { randomInt } from 'node:crypto';
import type {
  Language,
  ProblemLimits,
  RunStatus,
  TestOutcome,
  Verdict,
  VerdictReason,
} from '@codearbiter/shared';
import type { Database } from './client.ts';
import { Prisma } from './generated/prisma/client.ts';
import { insertDispatchEvent } from './outbox.ts';
import { milliseconds, type Transaction } from './sql.ts';

const TRANSACTION = { maxWait: 10_000, timeout: 15_000 };
const MAX_BACKOFF_MS = 5 * 60_000;

/** Proof that a worker owned a run when it was claimed. */
export interface Lease {
  judgeRunId: string;
  leaseToken: bigint;
}

/** What metrics need to know about a run. */
export interface RunFacts {
  language: Language;
  rejudge: boolean;
  /** Time since the run was created, on the database clock. */
  ageMs: number;
}

const RUN_FACTS = Prisma.sql`
  (SELECT s.language FROM submissions s WHERE s.id = submission_id) AS language,
  rejudge_batch_id IS NOT NULL AS rejudge,
  (extract(epoch FROM clock_timestamp() - created_at) * 1000)::float8 AS "ageMs"`;

export interface ClaimedRun extends Lease, RunFacts {
  submissionId: string;
  attempt: number;
  maxAttempts: number;
}

/**
 * Takes a run that is queued or whose lease has expired. Null means that it is
 * finished, owned by another worker, or out of attempts.
 */
export async function claimRun(
  db: Database,
  request: { judgeRunId: string; workerId: string; leaseMs: number },
): Promise<ClaimedRun | null> {
  const { judgeRunId, workerId, leaseMs } = request;
  return db.$transaction(async (tx) => {
    const [run] = await tx.$queryRaw<ClaimedRun[]>`
      UPDATE judge_runs
      SET status = 'COMPILING', attempt = attempt + 1, lease_token = lease_token + 1,
          locked_by = ${workerId}, processing_lease_until = now() + ${milliseconds(leaseMs)},
          started_at = coalesce(started_at, now())
      WHERE id = ${judgeRunId}::uuid AND status <> 'COMPLETED' AND attempt < max_attempts
        AND (processing_lease_until IS NULL OR processing_lease_until < now())
      RETURNING id AS "judgeRunId", lease_token AS "leaseToken", submission_id AS "submissionId",
                attempt, max_attempts AS "maxAttempts", ${RUN_FACTS}`;
    if (!run) return null;
    await clearResults(tx, judgeRunId);
    return run;
  }, TRANSACTION);
}

/** False means that the lease is lost and the worker must stop. */
export async function renewLease(db: Database, lease: Lease, leaseMs: number): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE judge_runs SET processing_lease_until = now() + ${milliseconds(leaseMs)}
    WHERE id = ${lease.judgeRunId}::uuid AND lease_token = ${lease.leaseToken}
      AND status IN ('COMPILING', 'JUDGING')`;
  return count === 1;
}

/** Moves a run from COMPILING to JUDGING. False means that the lease is lost. */
export async function startJudging(db: Database, lease: Lease): Promise<boolean> {
  const count = await db.$executeRaw`
    UPDATE judge_runs SET status = 'JUDGING'
    WHERE id = ${lease.judgeRunId}::uuid AND lease_token = ${lease.leaseToken}
      AND status = 'COMPILING'`;
  return count === 1;
}

export interface NewTestResult {
  testCaseId: string;
  outcome: TestOutcome;
  timeMs: number | null;
  memoryKb: number | null;
  /** Stored for sample tests only, whatever the caller passes. */
  stdoutExcerpt: Uint8Array | null;
}

/**
 * Stores one result. Storing it again changes nothing and still returns true.
 * False means that the lease is lost.
 */
export async function recordTestResult(
  db: Database,
  lease: Lease,
  result: NewTestResult,
): Promise<boolean> {
  const excerpt = result.stdoutExcerpt && Buffer.from(result.stdoutExcerpt);
  const [row] = await db.$queryRaw<{ owned: boolean }[]>`
    WITH owned AS (
      SELECT id, problem_version_id FROM judge_runs
      WHERE id = ${lease.judgeRunId}::uuid AND lease_token = ${lease.leaseToken}
        AND status = 'JUDGING'
      FOR UPDATE
    ), stored AS (
      INSERT INTO submission_test_results
        (judge_run_id, test_case_id, outcome, time_ms, memory_kb, stdout_excerpt)
      SELECT owned.id, t.id, ${result.outcome}::test_outcome, ${result.timeMs}::int,
             ${result.memoryKb}::int, CASE WHEN t.is_sample THEN ${excerpt}::bytea END
      FROM owned JOIN test_cases t
        ON t.id = ${result.testCaseId}::uuid AND t.problem_version_id = owned.problem_version_id
      ON CONFLICT (judge_run_id, test_case_id) DO NOTHING
    )
    SELECT EXISTS (SELECT 1 FROM owned) AS owned`;
  return row?.owned === true;
}

export interface RunOutcome {
  /** The status the run must still have: COMPILING for a compile error. */
  from: Extract<RunStatus, 'COMPILING' | 'JUDGING'>;
  verdict: Exclude<Verdict, 'IE'>;
  verdictReason: VerdictReason | null;
  timeMs: number | null;
  memoryKb: number | null;
  compileOutput: string | null;
  limits: ProblemLimits;
  sandboxRuntime: string | null;
  sandboxImage: string | null;
}

/** Stores a user verdict. False means that the lease is lost and nothing changed. */
export async function completeRun(
  db: Database,
  lease: Lease,
  outcome: RunOutcome,
): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const count = await tx.$executeRaw`
      UPDATE judge_runs
      SET status = 'COMPLETED', verdict = ${outcome.verdict}::verdict,
          verdict_reason = ${outcome.verdictReason}, processing_lease_until = NULL,
          max_time_ms = ${outcome.timeMs}::int, max_memory_kb = ${outcome.memoryKb}::int,
          compile_output = ${outcome.compileOutput},
          effective_time_limit_ms = ${outcome.limits.timeLimitMs}::int,
          effective_memory_limit_mb = ${outcome.limits.memoryLimitMb}::int,
          sandbox_runtime = ${outcome.sandboxRuntime}, sandbox_image = ${outcome.sandboxImage},
          completed_at = now()
      WHERE id = ${lease.judgeRunId}::uuid AND lease_token = ${lease.leaseToken}
        AND status = ${outcome.from}::run_status`;
    if (count === 0) return false;

    const skipped = await tx.$executeRaw`
      INSERT INTO submission_test_results (judge_run_id, test_case_id, outcome)
      SELECT r.id, t.id, 'SKIPPED'
      FROM judge_runs r JOIN test_cases t ON t.problem_version_id = r.problem_version_id
      WHERE r.id = ${lease.judgeRunId}::uuid
      ON CONFLICT (judge_run_id, test_case_id) DO NOTHING`;
    // Throwing rolls back, so a judge that forgot a test cannot award AC.
    if (outcome.verdict === 'AC' && skipped > 0) {
      throw new Error(`run ${lease.judgeRunId} was accepted with ${skipped} tests not run`);
    }
    await updateCurrentRun(tx, lease.judgeRunId);
    return true;
  }, TRANSACTION);
}

/**
 * Shows a finished run on its submission, unless the submission already shows a
 * newer run, or this is an IE that would replace a real verdict.
 */
async function updateCurrentRun(tx: Transaction, judgeRunId: string): Promise<void> {
  // Locked by a statement of its own, so that the next one sees what a
  // concurrent rejudge of the same submission committed.
  await tx.$queryRaw`
    SELECT id FROM submissions
    WHERE id = (SELECT submission_id FROM judge_runs WHERE id = ${judgeRunId}::uuid)
    FOR UPDATE`;
  await tx.$executeRaw`
    UPDATE submissions s SET current_judge_run_id = n.id
    FROM judge_runs n
    WHERE n.id = ${judgeRunId}::uuid AND s.id = n.submission_id
      AND NOT EXISTS (
        SELECT 1 FROM judge_runs c
        WHERE c.id = s.current_judge_run_id
          AND (c.run_number >= n.run_number
               OR (n.verdict = 'IE' AND c.verdict IS DISTINCT FROM 'IE'))
      )`;
}

async function clearResults(tx: Transaction, judgeRunId: string): Promise<void> {
  await tx.$executeRaw`
    DELETE FROM submission_test_results WHERE judge_run_id = ${judgeRunId}::uuid`;
}

/** What happened to a run that could not be judged. */
export interface SettledRun extends RunFacts {
  judgeRunId: string;
  submissionId: string;
  attempt: number;
  outcome: 'requeued' | 'failed';
}

interface LockedRun extends RunFacts {
  judgeRunId: string;
  submissionId: string;
  attempt: number;
  maxAttempts: number;
}

const LOCKED_FIELDS = Prisma.sql`
  id AS "judgeRunId", submission_id AS "submissionId", attempt, max_attempts AS "maxAttempts",
  ${RUN_FACTS}`;

/** Exponential, with jitter so that many failed runs do not return together. */
export function backoffMs(attempt: number, baseMs: number): number {
  const full = Math.min(baseMs * 2 ** Math.max(attempt - 1, 0), MAX_BACKOFF_MS);
  return Math.round((full * randomInt(50, 101)) / 100);
}

/**
 * Queues a run again, or completes it as IE when its attempts are used up. The
 * caller holds the row lock and has checked ownership. Incrementing the token
 * shuts out the previous owner at once.
 */
async function settle(
  tx: Transaction,
  run: LockedRun,
  { retryBaseMs, error }: { retryBaseMs: number; error: string },
): Promise<SettledRun> {
  const { maxAttempts, ...settled } = run;
  const { judgeRunId, attempt } = run;
  await clearResults(tx, judgeRunId);
  if (attempt >= maxAttempts) {
    await tx.$executeRaw`
      UPDATE judge_runs
      SET status = 'COMPLETED', verdict = 'IE', processing_lease_until = NULL,
          lease_token = lease_token + 1, completed_at = now()
      WHERE id = ${judgeRunId}::uuid`;
    await updateCurrentRun(tx, judgeRunId);
    return { ...settled, outcome: 'failed' };
  }
  await requeue(tx, judgeRunId, attempt);
  await insertDispatchEvent(tx, judgeRunId, { delayMs: backoffMs(attempt, retryBaseMs), error });
  return { ...settled, outcome: 'requeued' };
}

async function requeue(tx: Transaction, judgeRunId: string, attempt: number): Promise<void> {
  await tx.$executeRaw`
    UPDATE judge_runs
    SET status = 'QUEUED', locked_by = NULL, processing_lease_until = NULL,
        lease_token = lease_token + 1, attempt = ${attempt}::int
    WHERE id = ${judgeRunId}::uuid`;
}

async function lockOwned(tx: Transaction, lease: Lease): Promise<LockedRun | undefined> {
  const [run] = await tx.$queryRaw<LockedRun[]>`
    SELECT ${LOCKED_FIELDS} FROM judge_runs
    WHERE id = ${lease.judgeRunId}::uuid AND lease_token = ${lease.leaseToken}
      AND status IN ('COMPILING', 'JUDGING')
    FOR UPDATE`;
  return run;
}

/** After an infrastructure error. Null means that the lease is lost. */
export async function retryRun(
  db: Database,
  lease: Lease,
  options: { retryBaseMs: number; error: string },
): Promise<SettledRun | null> {
  return db.$transaction(async (tx) => {
    const run = await lockOwned(tx, lease);
    return run ? settle(tx, run, options) : null;
  }, TRANSACTION);
}

/**
 * Gives a run back when the worker shuts down. The attempt is returned too, so
 * that restarting workers cannot turn a submission into IE.
 */
export async function releaseRun(db: Database, lease: Lease): Promise<boolean> {
  return db.$transaction(async (tx) => {
    const run = await lockOwned(tx, lease);
    if (!run) return false;
    await clearResults(tx, run.judgeRunId);
    await requeue(tx, run.judgeRunId, Math.max(run.attempt - 1, 0));
    await insertDispatchEvent(tx, run.judgeRunId, { delayMs: 0, error: 'worker shut down' });
    return true;
  }, TRANSACTION);
}

/** Settles runs whose worker stopped renewing its lease. Safe to run concurrently. */
export async function reapExpiredRuns(
  db: Database,
  { limit, retryBaseMs }: { limit: number; retryBaseMs: number },
): Promise<SettledRun[]> {
  const settled: SettledRun[] = [];
  while (settled.length < limit) {
    // One run per transaction, so that no lock is held for long.
    const result = await db.$transaction(async (tx) => {
      const [run] = await tx.$queryRaw<LockedRun[]>`
        SELECT ${LOCKED_FIELDS} FROM judge_runs
        WHERE status IN ('COMPILING', 'JUDGING') AND processing_lease_until < now()
        ORDER BY processing_lease_until LIMIT 1
        FOR UPDATE SKIP LOCKED`;
      return run ? settle(tx, run, { retryBaseMs, error: 'lease expired' }) : null;
    }, TRANSACTION);
    if (!result) break;
    settled.push(result);
  }
  return settled;
}

/** The current token of each known run, and whether a worker should be on it. */
export async function findRunLeases(
  db: Database,
  judgeRunIds: string[],
): Promise<Map<string, { leaseToken: bigint; active: boolean }>> {
  const rows = await db.judgeRun.findMany({
    where: { id: { in: judgeRunIds } },
    select: { id: true, leaseToken: true, status: true },
  });
  return new Map(
    rows.map(({ id, leaseToken, status }) => [
      id,
      { leaseToken, active: status === 'COMPILING' || status === 'JUDGING' },
    ]),
  );
}

export interface JudgeInput {
  language: Language;
  sourceCode: string;
  limits: ProblemLimits;
  tests: { id: string; input: Uint8Array; expectedOutput: Uint8Array }[];
}

/** Everything needed to judge a run. Includes hidden tests, so never log it. */
export async function loadJudgeInput(db: Database, judgeRunId: string): Promise<JudgeInput> {
  const run = await db.judgeRun.findUniqueOrThrow({
    where: { id: judgeRunId },
    select: {
      submission: { select: { language: true, sourceCode: true } },
      problemVersion: {
        select: {
          timeLimitMs: true,
          memoryLimitMb: true,
          testCases: {
            orderBy: { ordinal: 'asc' },
            select: { id: true, input: true, expectedOutput: true },
          },
        },
      },
    },
  });
  const { testCases, ...limits } = run.problemVersion;
  return { ...run.submission, limits, tests: testCases };
}
