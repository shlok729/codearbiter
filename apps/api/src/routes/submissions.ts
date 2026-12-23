import { createSubmission, type Database } from '@codearbiter/database';
import {
  CreateSubmissionRequest,
  CreateSubmissionResponse,
  IdempotencyKey,
  MAX_SOURCE_BYTES,
  MySubmissionsQuery,
  SubmissionList,
  SubmissionView,
  Uuid,
  VerdictReason,
} from '@codearbiter/shared';
import type { Services } from '../dependencies.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { currentUser, send, type Route } from '../http.ts';
import { AVAILABLE_LANGUAGES } from '../languages.ts';
import { pageArguments, toPage } from '../pagination.ts';

// JSON escaping can make each source byte several times longer on the wire.
const BODY_LIMIT = 8 * MAX_SOURCE_BYTES;

const SUMMARY_FIELDS = {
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

type SummaryRow = NonNullable<Awaited<ReturnType<typeof findSubmission>>>;

function findSubmission(db: Database, where: { id: string; userId?: string }) {
  return db.submission.findFirst({
    where,
    select: { ...SUMMARY_FIELDS, sourceCode: true },
  });
}

function summarise(row: Omit<SummaryRow, 'sourceCode'>) {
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
async function testsOf(db: Database, judgeRunId: string) {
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

export function submissionRoutes({ db }: Services): Route[] {
  return [
    {
      method: 'post',
      path: '/api/v1/submissions',
      access: 'user',
      limit: 'submissions',
      bodyLimit: BODY_LIMIT,
      handle: async (req, res) => {
        const idempotencyKey = parse(IdempotencyKey, req.headers['idempotency-key']);
        const body = parse(CreateSubmissionRequest, req.body);
        if (Buffer.byteLength(body.sourceCode) > MAX_SOURCE_BYTES) {
          throw new AppError('PAYLOAD_TOO_LARGE', 'The source code is too large');
        }
        if (!AVAILABLE_LANGUAGES.includes(body.language)) {
          throw new AppError('LANGUAGE_NOT_AVAILABLE', 'That language is not available yet');
        }
        const result = await createSubmission(db, {
          ...body,
          userId: currentUser(res).id,
          idempotencyKey,
        });
        if (result.kind === 'problem_not_found') throw notFound();
        if (result.kind === 'key_reused') {
          throw new AppError(
            'IDEMPOTENCY_KEY_REUSED',
            'This Idempotency-Key was used for a different request',
          );
        }
        const { kind, submissionId, judgeRunId, status } = result;
        if (kind === 'replayed') res.setHeader('Idempotent-Replay', 'true');
        req.log.info({ submissionId, judgeRunId, replayed: kind === 'replayed' }, 'submission');
        send(res, 202, CreateSubmissionResponse, { submissionId, judgeRunId, status });
      },
    },
    {
      method: 'get',
      path: '/api/v1/submissions/:id',
      access: 'user',
      handle: async (req, res) => {
        const id = Uuid.safeParse(req.params['id']);
        if (!id.success) throw notFound();
        const user = currentUser(res);
        // Someone else's submission is indistinguishable from a missing one.
        const row = await findSubmission(db, {
          id: id.data,
          ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
        });
        if (!row?.currentJudgeRun) throw notFound();
        const run = row.currentJudgeRun;
        const [tests, newerUnfinished] = await Promise.all([
          testsOf(db, run.id),
          db.judgeRun.count({
            where: {
              submissionId: row.id,
              runNumber: { gt: run.runNumber },
              status: { not: 'COMPLETED' },
            },
          }),
        ]);
        send(res, 200, SubmissionView, {
          ...summarise(row),
          sourceCode: row.sourceCode,
          compileOutput: run.compileOutput,
          rejudgeInProgress: newerUnfinished > 0,
          tests,
        });
      },
    },
    {
      method: 'get',
      path: '/api/v1/me/submissions',
      access: 'user',
      handle: async (req, res) => {
        const query = parse(MySubmissionsQuery, req.query);
        const { after, orderBy, take } = pageArguments(query);
        const rows = await db.submission.findMany({
          where: {
            userId: currentUser(res).id,
            ...(query.problemId ? { problemVersion: { problemId: query.problemId } } : {}),
            ...after,
          },
          orderBy,
          take,
          select: SUMMARY_FIELDS,
        });
        send(res, 200, SubmissionList, toPage(rows, query.limit, summarise));
      },
    },
  ];
}
