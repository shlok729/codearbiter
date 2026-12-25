import {
  claimRun,
  completeRun,
  isDatabaseUnavailable,
  loadJudgeInput,
  recordTestResult,
  releaseRun,
  retryRun,
  startJudging,
  type ClaimedRun,
  type Database,
} from '@codearbiter/database';
import { effectiveLimits, InfrastructureError, judge, type RunnerConfig } from '@codearbiter/runner';
import type { WorkerConfig } from './config.ts';
import { guardLease, type LeaseGuard } from './lease.ts';
import type { Logger } from './logger.ts';
import type { WorkerMetrics } from './metrics.ts';
import type { SendHint } from './redis.ts';

const MAX_STDOUT_EXCERPT_BYTES = 4 * 1024;

export interface JudgeContext {
  config: WorkerConfig;
  db: Database;
  logger: Logger;
  hint: SendHint;
  metrics: WorkerMetrics;
  runner: RunnerConfig;
  /** Aborted when a stopping worker has waited long enough. */
  giveUp: AbortSignal;
}

/**
 * Judges one run, if this worker can claim it. Being asked for a run that is
 * finished or owned by another worker is normal, because delivery is at least
 * once.
 */
export async function processRun(context: JudgeContext, judgeRunId: string): Promise<void> {
  const { config, db, hint, metrics } = context;
  const run = await claimRun(db, {
    judgeRunId,
    workerId: config.WORKER_ID,
    leaseMs: config.LEASE_MS,
  });
  if (!run) {
    context.logger.info({ judgeRunId }, 'run is finished or owned by another worker');
    return;
  }
  const claimedAt = performance.now();
  metrics.claimed(run);
  const { submissionId, attempt } = run;
  const logger = context.logger.child({ submissionId, judgeRunId, attempt });
  logger.info('run claimed');
  hint(submissionId);

  const guard = guardLease(db, run, config.LEASE_MS, logger, () => {
    metrics.fencedWrites.inc();
  });
  try {
    const verdict = await judgeRun(context, run, guard);
    metrics.completed(run, verdict, run.ageMs + performance.now() - claimedAt);
    logger.info({ verdict }, 'run completed');
  } catch (error) {
    // Nothing may be written without the lease.
    if (guard.signal.aborted) {
      logger.warn({ reason: String(guard.signal.reason) }, 'lease lost, run abandoned');
      return;
    }
    await giveBack(context, run, error, logger).catch((failure: unknown) => {
      logger.error({ err: failure }, 'cannot give the run back, its lease will expire');
    });
  } finally {
    guard.stop();
    hint(submissionId);
  }
}

async function judgeRun(context: JudgeContext, run: ClaimedRun, guard: LeaseGuard) {
  const { db, hint, metrics, runner } = context;
  const { judgeRunId, submissionId } = run;
  const input = await loadJudgeInput(db, judgeRunId);

  const result = await judge(
    {
      judgeRunId,
      leaseToken: String(run.leaseToken),
      language: input.language,
      source: Buffer.from(input.sourceCode),
      limits: input.limits,
      tests: input.tests,
    },
    runner,
    AbortSignal.any([guard.signal, context.giveUp]),
    {
      compiled: async () => {
        await guard.require(startJudging(db, run));
        hint(submissionId);
      },
      tested: async ({ ordinal, outcome, timeMs, memoryKb }, stdout) => {
        const test = input.tests[ordinal - 1];
        if (!test) throw new Error(`no test ${ordinal}`);
        const stdoutExcerpt = stdout.subarray(0, MAX_STDOUT_EXCERPT_BYTES);
        await guard.require(
          recordTestResult(db, run, { testCaseId: test.id, outcome, timeMs, memoryKb, stdoutExcerpt }),
        );
        hint(submissionId);
      },
      container: ({ stage, startMs, executeMs }) => {
        metrics.sandboxStart.observe({ stage }, startMs / 1000);
        metrics.sandboxExecute.observe({ stage, language: input.language }, executeMs / 1000);
      },
    },
  );

  const { verdict } = result;
  if (verdict === 'IE') throw new InfrastructureError('the runner gave no verdict');
  await guard.require(
    completeRun(db, run, {
      from: verdict === 'CE' ? 'COMPILING' : 'JUDGING',
      verdict,
      verdictReason: result.verdictReason,
      timeMs: result.timeMs,
      memoryKb: result.memoryKb,
      // PostgreSQL cannot store NUL in text, and a compiler can print it.
      compileOutput: result.compileOutput?.replaceAll('\0', '\uFFFD') ?? null,
      limits: effectiveLimits(input.language, input.limits),
      sandboxRuntime: runner.runtime,
      sandboxImage: runner.images[input.language] ?? null,
    }),
  );
  return verdict;
}

/** The run was not judged, which is never the user's fault. */
async function giveBack(context: JudgeContext, run: ClaimedRun, error: unknown, logger: Logger) {
  const { config, db, metrics } = context;
  if (context.giveUp.aborted) {
    const released = await releaseRun(db, run);
    if (!released) metrics.fencedWrites.inc();
    logger.info({ released }, 'shutting down, run released');
    return;
  }
  logger.error({ err: error }, 'infrastructure error');
  if (isDatabaseUnavailable(error)) return; // The lease expires and the reaper takes over.
  const settled = await retryRun(db, run, {
    retryBaseMs: config.RETRY_BASE_MS,
    error: error instanceof InfrastructureError ? error.message.slice(0, 500) : 'unexpected error',
  });
  if (settled) metrics.settled(settled);
  else metrics.fencedWrites.inc();
  logger.warn({ outcome: settled?.outcome ?? 'lease lost' }, 'run not judged');
}
