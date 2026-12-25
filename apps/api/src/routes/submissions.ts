import { createSubmission } from '@codearbiter/database';
import {
  CreateSubmissionRequest,
  CreateSubmissionResponse,
  IdempotencyKey,
  MAX_SOURCE_BYTES,
  MySubmissionsQuery,
  SubmissionList,
  SubmissionView,
  Uuid,
} from '@codearbiter/shared';
import type { Services } from '../dependencies.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { currentUser, send, type Route } from '../http.ts';
import { AVAILABLE_LANGUAGES } from '../languages.ts';
import { pageArguments, toPage } from '../pagination.ts';
import type { SessionUser } from '../services/sessions.ts';
import { streamSubmission } from '../services/submission-stream.ts';
import {
  submissionEvent,
  submissionView,
  SUMMARY_FIELDS,
  summarise,
} from '../services/submission-views.ts';

// JSON escaping can make each source byte several times longer on the wire.
const BODY_LIMIT = 8 * MAX_SOURCE_BYTES;

/** Someone else's submission is indistinguishable from a missing one. */
const visibleTo = (user: SessionUser, id: string) => ({
  id,
  ...(user.role === 'ADMIN' ? {} : { userId: user.id }),
});

export function submissionRoutes({ db, config, metrics, updates }: Services): Route[] {
  // Per API process. A browser needs only one stream.
  const openStreams = new Map<string, number>();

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
        const view = await submissionView(db, visibleTo(currentUser(res), id.data));
        if (!view) throw notFound();
        send(res, 200, SubmissionView, view);
      },
    },
    {
      method: 'get',
      path: '/api/v1/submissions/:id/events',
      access: 'user',
      stream: true,
      handle: async (req, res) => {
        const id = Uuid.safeParse(req.params['id']);
        if (!id.success) throw notFound();
        const user = currentUser(res);
        const open = openStreams.get(user.id) ?? 0;
        if (open >= config.SSE_MAX_STREAMS_PER_USER) {
          throw new AppError('RATE_LIMITED', 'Too many open event streams', {
            retryAfterSeconds: 5,
          });
        }
        openStreams.set(user.id, open + 1);
        metrics.eventStreams.inc();
        try {
          await streamSubmission(res, {
            read: () => submissionEvent(db, visibleTo(user, id.data)),
            subscribe: (listener) => updates.subscribe(id.data, listener),
            closing: updates.closing,
            config,
            logger: req.log,
          });
        } finally {
          metrics.eventStreams.dec();
          const left = (openStreams.get(user.id) ?? 1) - 1;
          if (left > 0) openStreams.set(user.id, left);
          else openStreams.delete(user.id);
        }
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
            ...(query.language ? { language: query.language } : {}),
            ...(query.verdict ? { currentJudgeRun: { is: { verdict: query.verdict } } } : {}),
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
