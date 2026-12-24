import {
  AdminProblem,
  AdminProblemList,
  AdminTestCase,
  AdminVersion,
  CreateProblemRequest,
  CreateTestCaseRequest,
  MAX_EXPECTED_OUTPUT_BYTES,
  MAX_TEST_INPUT_BYTES,
  PageQuery,
  RejudgeBatch,
  SystemStatus,
  UpdateTestCaseRequest,
  UpdateVersionRequest,
  Uuid,
} from '@codearbiter/shared';
import { createRejudge, findRejudge } from '@codearbiter/database';
import type { Request } from 'express';
import type { Services } from '../dependencies.ts';
import { AppError, notFound, parse } from '../errors.ts';
import { currentUser, send, type Route } from '../http.ts';
import { pageArguments, toPage } from '../pagination.ts';
import {
  PROBLEM_FIELDS,
  problemView,
  testCaseView,
  toAdminProblem,
  versionView,
} from '../services/admin-views.ts';
import {
  addTestCase,
  createDraft,
  createProblem,
  deleteTestCase,
  publishVersion,
  unpublishProblem,
  updateDraft,
  updateTestCase,
} from '../services/problem-admin.ts';
import { systemStatus } from '../services/system-status.ts';

const SMALL_BODY = 4 * 1024;
const STATEMENT_BODY = 1024 * 1024;
// Room for the largest test case, with every byte escaped to two.
const TEST_CASE_BODY = 2 * (MAX_TEST_INPUT_BYTES + MAX_EXPECTED_OUTPUT_BYTES) + 1024 * 1024;

function id(req: Request): string {
  const parsed = Uuid.safeParse(req.params['id']);
  if (!parsed.success) throw notFound();
  return parsed.data;
}

export function adminRoutes({ db, redis }: Services): Route[] {
  async function rejudgeView(batchId: string) {
    const batch = await findRejudge(db, batchId);
    if (!batch) throw notFound();
    return { ...batch, createdAt: batch.createdAt.toISOString() };
  }

  const route = (
    method: Route['method'],
    path: string,
    handle: Route['handle'],
    bodyLimit?: number,
  ): Route => ({
    method,
    path: `/api/v1/admin${path}`,
    access: 'admin',
    handle,
    ...(bodyLimit === undefined ? {} : { bodyLimit }),
  });

  return [
    route('get', '/problems', async (req, res) => {
      const query = parse(PageQuery, req.query);
      const { after, orderBy, take } = pageArguments(query);
      const rows = await db.problem.findMany({
        where: after,
        orderBy,
        take,
        select: PROBLEM_FIELDS,
      });
      send(res, 200, AdminProblemList, toPage(rows, query.limit, toAdminProblem));
    }),
    route(
      'post',
      '/problems',
      async (req, res) => {
        const { slug, title } = parse(CreateProblemRequest, req.body);
        const problemId = await createProblem(db, currentUser(res).id, slug, title);
        send(res, 201, AdminProblem, await problemView(db, problemId));
      },
      SMALL_BODY,
    ),
    route('get', '/problems/:id', async (req, res) => {
      send(res, 200, AdminProblem, await problemView(db, id(req)));
    }),
    route('post', '/problems/:id/versions', async (req, res) => {
      const versionId = await createDraft(db, currentUser(res).id, id(req));
      send(res, 201, AdminVersion, await versionView(db, versionId));
    }),
    route('post', '/problems/:id/unpublish', async (req, res) => {
      const problemId = id(req);
      await unpublishProblem(db, problemId);
      send(res, 200, AdminProblem, await problemView(db, problemId));
    }),
    route('post', '/problems/:id/rejudge', async (req, res) => {
      const requestedBy = currentUser(res).id;
      const result = await createRejudge(db, { problemId: id(req), requestedBy });
      if (result.kind === 'problem_not_found') throw notFound();
      if (result.kind === 'not_published') {
        throw new AppError('CONFLICT', 'The problem has no published version');
      }
      const batch = await rejudgeView(result.batchId);
      req.log.info({ rejudgeBatchId: batch.id, runs: batch.total }, 'rejudge requested');
      send(res, 202, RejudgeBatch, batch);
    }),
    route('get', '/rejudges/:id', async (req, res) => {
      send(res, 200, RejudgeBatch, await rejudgeView(id(req)));
    }),
    route('get', '/status', async (_req, res) => {
      send(res, 200, SystemStatus, await systemStatus(db, redis));
    }),
    route('get', '/versions/:id', async (req, res) => {
      send(res, 200, AdminVersion, await versionView(db, id(req)));
    }),
    route(
      'patch',
      '/versions/:id',
      async (req, res) => {
        const versionId = id(req);
        await updateDraft(db, versionId, parse(UpdateVersionRequest, req.body));
        send(res, 200, AdminVersion, await versionView(db, versionId));
      },
      STATEMENT_BODY,
    ),
    route(
      'post',
      '/versions/:id/test-cases',
      async (req, res) => {
        const testCaseId = await addTestCase(db, id(req), parse(CreateTestCaseRequest, req.body));
        send(res, 201, AdminTestCase, await testCaseView(db, testCaseId));
      },
      TEST_CASE_BODY,
    ),
    route(
      'patch',
      '/test-cases/:id',
      async (req, res) => {
        const testCaseId = id(req);
        await updateTestCase(db, testCaseId, parse(UpdateTestCaseRequest, req.body));
        send(res, 200, AdminTestCase, await testCaseView(db, testCaseId));
      },
      TEST_CASE_BODY,
    ),
    route('delete', '/test-cases/:id', async (req, res) => {
      await deleteTestCase(db, id(req));
      res.status(204).end();
    }),
    route('post', '/versions/:id/publish', async (req, res) => {
      const versionId = id(req);
      await publishVersion(db, versionId);
      send(res, 200, AdminVersion, await versionView(db, versionId));
    }),
  ];
}
