import { PageQuery, ProblemDetail, ProblemList, Slug } from '@codearbiter/shared';
import type { Services } from '../dependencies.ts';
import { notFound, parse } from '../errors.ts';
import { send, type Route } from '../http.ts';
import { AVAILABLE_LANGUAGES } from '../languages.ts';
import { pageArguments, toPage } from '../pagination.ts';

const VERSION_FIELDS = { title: true, timeLimitMs: true, memoryLimitMb: true } as const;

/** Published problems, the same for everyone. Hidden tests are never queried. */
export function problemRoutes({ db }: Services): Route[] {
  return [
    {
      method: 'get',
      path: '/api/v1/problems',
      access: 'public',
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
        const page = toPage(rows, query.limit, ({ id, slug, publishedVersion }) => {
          if (!publishedVersion) throw new Error(`problem ${id} has no published version`);
          return { id, slug, ...publishedVersion };
        });
        send(res, 200, ProblemList, page);
      },
    },
    {
      method: 'get',
      path: '/api/v1/problems/:slug',
      access: 'public',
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
        send(res, 200, ProblemDetail, {
          id: problem.id,
          slug: problem.slug,
          ...version,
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
