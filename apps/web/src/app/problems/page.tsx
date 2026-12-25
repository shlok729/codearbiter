import { ProblemList } from '@codearbiter/shared';
import Link from 'next/link';
import { Suspense } from 'react';
import { EmptyState } from '../../components/empty-state';
import { Pager } from '../../components/pager';
import { StatusMark } from '../../components/problem-status';
import { TableSkeleton } from '../../components/table-skeleton';
import { cursorOf, listHref } from '../../lib/list-query';
import { serverGet } from '../../lib/server-api';

async function Problems({ cursor }: { cursor: string | undefined }) {
  const { items, nextCursor } = await serverGet(ProblemList, listHref('/problems', {}, cursor));
  // The API leaves the status out altogether for visitors.
  const tracked = items.some((problem) => problem.userStatus !== undefined);

  return (
    <>
      {items.length === 0 ? (
        <EmptyState title="No problems are published yet." />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                {tracked && (
                  <th className="w-12">
                    <span className="sr-only">Status</span>
                  </th>
                )}
                <th>Title</th>
                <th className="hidden sm:table-cell">Time limit</th>
                <th className="hidden sm:table-cell">Memory limit</th>
              </tr>
            </thead>
            <tbody>
              {items.map((problem) => (
                <tr key={problem.id} className="relative">
                  {tracked && (
                    <td>
                      <StatusMark status={problem.userStatus} />
                    </td>
                  )}
                  <td>
                    {/* The whole row follows the one link in it. */}
                    <Link
                      className="font-medium after:absolute after:inset-0 hover:text-sky-300"
                      href={`/problems/${problem.slug}`}
                    >
                      {problem.title}
                    </Link>
                  </td>
                  <td className="hidden font-mono text-xs text-zinc-400 sm:table-cell">
                    {problem.timeLimitMs} ms
                  </td>
                  <td className="hidden font-mono text-xs text-zinc-400 sm:table-cell">
                    {problem.memoryLimitMb} MB
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager path="/problems" cursor={cursor} nextCursor={nextCursor} />
    </>
  );
}

export default async function ProblemsPage({ searchParams }: PageProps<'/problems'>) {
  const cursor = cursorOf(await searchParams);
  return (
    <main className="page">
      <header className="space-y-1">
        <h1>Problems</h1>
        <p className="muted">Pick one, write a solution in C++, Java or Python, and have it judged.</p>
      </header>
      <Suspense key={cursor ?? ''} fallback={<TableSkeleton />}>
        <Problems cursor={cursor} />
      </Suspense>
    </main>
  );
}
