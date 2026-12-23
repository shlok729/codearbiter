import type { Database, Prisma } from '@codearbiter/database';
import {
  VerdictReason,
  type SubmissionEvent,
  type SubmissionSummary,
  type SubmissionView,
} from '@codearbiter/shared';

type Transaction = Prisma.TransactionClient;

export const SUMMARY_FIELDS = {
  id: true,
  language: true,
  createdAt: true,
  problemVersion: {
    select: { title: true, problem: { select: { id: true, slug: true } } },
  },
  currentJudgeRun: {
    select: {
      id: true,
      runNumber: true,
      status: true,
      verdict: true,
      verdictReason: true,
      maxTimeMs: true,
      maxMemoryKb: true,
      compileOutput: true,
    },
  },
} as const;

type Where = { id: string; userId?: string };

type SummaryRow = NonNullable<Awaited<ReturnType<typeof findSummary>>>;

function findSummary(db: Transaction, where: Where) {
  return db.submission.findFirst({ where, select: SUMMARY_FIELDS });
}

export function summarise(row: SummaryRow): SubmissionSummary {
  const run = row.currentJudgeRun;
  if (!run) throw new Error(`submission ${row.id} has no current run`);
  return {
    id: row.id,
    problem: { ...row.problemVersion.problem, title: row.problemVersion.title },
    language: row.language,
    status: run.status,
    verdict: run.verdict,
    verdictReason: run.verdictReason === null ? null : VerdictReason.parse(run.verdictReason),
    timeMs: run.maxTimeMs,
    memoryKb: run.maxMemoryKb,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The tests of one run. Program output is queried for sample tests only. */
async function testsOf(db: Transaction, judgeRunId: string) {
  const [results, excerpts] = await Promise.all([
    db.submissionTestResult.findMany({
      where: { judgeRunId },
      orderBy: { testCase: { ordinal: 'asc' } },
      select: {
        id: true,
        outcome: true,
        timeMs: true,
        memoryKb: true,
        testCase: { select: { ordinal: true, isSample: true } },
      },
    }),
    db.submissionTestResult.findMany({
      where: { judgeRunId, testCase: { isSample: true }, stdoutExcerpt: { not: null } },
      select: { id: true, stdoutExcerpt: true },
    }),
  ]);
  const output = new Map(excerpts.map((row) => [row.id, row.stdoutExcerpt]));

  return results.map(({ id, outcome, timeMs, memoryKb, testCase }) => {
    const metrics = {
      ordinal: testCase.ordinal,
      outcome,
      ...(timeMs === null ? {} : { timeMs }),
      ...(memoryKb === null ? {} : { memoryKb }),
    };
    if (!testCase.isSample) return { ...metrics, sample: false as const };
    const excerpt = output.get(id);
    return {
      ...metrics,
      sample: true as const,
      ...(excerpt ? { stdoutExcerpt: Buffer.from(excerpt).toString() } : {}),
    };
  });
}

async function describe(db: Transaction, row: SummaryRow): Promise<SubmissionEvent | null> {
  const run = row.currentJudgeRun;
  if (!run) return null;
  const tests = await testsOf(db, run.id);
  const newerUnfinished = await db.judgeRun.count({
    where: {
      submissionId: row.id,
      runNumber: { gt: run.runNumber },
      status: { not: 'COMPLETED' },
    },
  });
  return {
    ...summarise(row),
    compileOutput: run.compileOutput,
    rejudgeInProgress: newerUnfinished > 0,
    tests,
  };
}

/**
 * All queries of one view see the same moment. Otherwise a rejudge finishing in
 * between could show the old verdict as if nothing newer were coming.
 */
function atOneMoment<T>(db: Database, read: (tx: Transaction) => Promise<T>): Promise<T> {
  return db.$transaction(read, { isolationLevel: 'RepeatableRead' });
}

/** The current state for the event stream. The source is not even queried. */
export function submissionEvent(db: Database, where: Where): Promise<SubmissionEvent | null> {
  return atOneMoment(db, async (tx) => {
    const row = await findSummary(tx, where);
    return row && describe(tx, row);
  });
}

export function submissionView(db: Database, where: Where): Promise<SubmissionView | null> {
  return atOneMoment(db, async (tx) => {
    const row = await tx.submission.findFirst({
      where,
      select: { ...SUMMARY_FIELDS, sourceCode: true },
    });
    const view = row && (await describe(tx, row));
    return view && { ...view, sourceCode: row.sourceCode };
  });
}
