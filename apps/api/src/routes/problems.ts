import {
  PageQuery,
  ProblemDetail,
  ProblemList,
  Slug,
  type ProblemStatus,
} from '@codearbiter/shared';
import type { Services } from '../dependencies.ts';
import { notFound, parse } from '../errors.ts';
import { optionalUser, send, type Route } from '../http.ts';
import { AVAILABLE_LANGUAGES } from '../languages.ts';
import { pageArguments, toPage } from '../pagination.ts';

const VERSION_FIELDS = { title: true, timeLimitMs: true, memoryLimitMb: true } as const;

/**
 * Published problems. Only `userStatus` depends on who asks. Hidden tests are
 * never queried.
 */
export function problemRoutes({ db }: Services): Route[] {
  /** `userStatus` for each of these problems, or nothing for a visitor. */
  async function statusFields(userId: string | undefined, problemIds: string[]) {
    if (userId === undefined) return () => ({});
    // On any version of the problem. Solved means a current run says so, so a
    // rejudge can change it either way.
    const having = (where: { userId: string; currentJudgeRun?: { is: { verdict: 'AC' } } }) =>
      db.problem.findMany({
        where: { id: { in: problemIds }, versions: { some: { submissions: { some: where } } } },
        select: { id: true },
      });
    const [attempted, solved] = await Promise.all([
      having({ userId }),
      having({ userId, currentJudgeRun: { is: { verdict: 'AC' } } }),
    ]);
    const statuses = new Map<string, ProblemStatus>(attempted.map(({ id }) => [id, 'ATTEMPTED']));
    for (const { id } of solved) statuses.set(id, 'SOLVED');
    return (problemId: string) => ({ userStatus: statuses.get(problemId) ?? null });
  }

  return [
    {
      method: 'get',
      path: '/api/v1/problems',
      access: 'optional',
      handle: async (req, res) => {
        const query = parse(PageQuery, req.query);
        const { after, orderBy, take } = pageArguments(query);
        const rows = await db.problem.findMany({
          where: { publishedVersionId: { not: null }, ...after },
          orderBy,
          take,
          select: {
            id: true,
            slug: true,
            createdAt: true,
            publishedVersion: { select: VERSION_FIELDS },
          },
        });
        const statusOf = await statusFields(
          optionalUser(res)?.id,
          rows.map((row) => row.id),
        );
        const page = toPage(rows, query.limit, ({ id, slug, publishedVersion }) => {
          if (!publishedVersion) throw new Error(`problem ${id} has no published version`);
          return { id, slug, ...publishedVersion, ...statusOf(id) };
        });
        send(res, 200, ProblemList, page);
      },
    },
    {
      method: 'get',
      path: '/api/v1/problems/:slug',
      access: 'optional',
      handle: async (req, res) => {
        const slug = Slug.safeParse(req.params['slug']);
        if (!slug.success) throw notFound();
        const problem = await db.problem.findUnique({
          where: { slug: slug.data },
          select: {
            id: true,
            slug: true,
            publishedVersion: {
              select: {
                ...VERSION_FIELDS,
                statementMd: true,
                testCases: {
                  where: { isSample: true },
                  orderBy: { ordinal: 'asc' },
                  select: { ordinal: true, input: true, expectedOutput: true },
                },
              },
            },
          },
        });
        if (!problem?.publishedVersion) throw notFound();
        const { testCases, ...version } = problem.publishedVersion;
        const statusOf = await statusFields(optionalUser(res)?.id, [problem.id]);
        send(res, 200, ProblemDetail, {
          id: problem.id,
          slug: problem.slug,
          ...version,
          ...statusOf(problem.id),
          languages: AVAILABLE_LANGUAGES,
          samples: testCases.map((test) => ({
            ordinal: test.ordinal,
            input: Buffer.from(test.input).toString(),
            expectedOutput: Buffer.from(test.expectedOutput).toString(),
          })),
        });
      },
    },
  ];
}
