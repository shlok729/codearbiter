import { SubmissionList } from '@codearbiter/shared';
import Link from 'next/link';
import { Suspense } from 'react';
import { EmptyState } from '../../components/empty-state';
import { Pager } from '../../components/pager';
import { SubmissionFilters } from '../../components/submission-filters';
import { TableSkeleton } from '../../components/table-skeleton';
import { StatusPill, VerdictBadge } from '../../components/verdict-badge';
import { formatDate, formatMemory, formatTime, LANGUAGE_NAMES } from '../../lib/format';
import { cursorOf, listHref, parseFilters, type Filters } from '../../lib/list-query';
import { requireUser, serverGet } from '../../lib/server-api';

async function Submissions({ filters, cursor }: { filters: Filters; cursor: string | undefined }) {
  const { items, nextCursor } = await serverGet(
    SubmissionList,
    listHref('/me/submissions', filters, cursor),
  );
  const filtered = Boolean(filters.verdict ?? filters.language);

  return (
    <>
      {items.length === 0 ? (
        filtered ? (
          <EmptyState title="No submissions match these filters.">
            <Link className="link" href="/submissions">
              Show all submissions
            </Link>
          </EmptyState>
        ) : (
          <EmptyState title="Nothing submitted yet.">
            <Link className="link" href="/problems">
              Choose a problem
            </Link>
          </EmptyState>
        )
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Submitted</th>
                <th>Problem</th>
                <th className="hidden sm:table-cell">Language</th>
                <th>Result</th>
                <th className="hidden md:table-cell">CPU time</th>
                <th className="hidden md:table-cell">Memory</th>
              </tr>
            </thead>
            <tbody>
              {items.map((submission) => (
                <tr key={submission.id} data-submission={submission.id} className="relative">
                  <td className="sm:whitespace-nowrap">
                    <Link
                      className="link after:absolute after:inset-0"
                      href={`/submissions/${submission.id}`}
                    >
                      {formatDate(submission.createdAt)}
                    </Link>
                  </td>
                  <td className="font-medium">{submission.problem.title}</td>
                  <td className="hidden text-zinc-400 sm:table-cell">{LANGUAGE_NAMES[submission.language]}</td>
                  <td>
                    {submission.verdict ? (
                      <VerdictBadge verdict={submission.verdict} />
                    ) : (
                      <StatusPill status={submission.status} />
                    )}
                  </td>
                  <td className="hidden font-mono text-xs whitespace-nowrap md:table-cell">
                    {formatTime(submission.timeMs)}
                  </td>
                  <td className="hidden font-mono text-xs whitespace-nowrap md:table-cell">
                    {formatMemory(submission.memoryKb)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager path="/submissions" filters={filters} cursor={cursor} nextCursor={nextCursor} />
    </>
  );
}

export default async function SubmissionsPage({ searchParams }: PageProps<'/submissions'>) {
  await requireUser('/submissions');
  const params = await searchParams;
  const filters = parseFilters(params);
  const cursor = cursorOf(params);

  return (
    <main className="page">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <h1>My submissions</h1>
        <SubmissionFilters filters={filters} />
      </header>
      <Suspense key={listHref('', filters, cursor)} fallback={<TableSkeleton />}>
        <Submissions filters={filters} cursor={cursor} />
      </Suspense>
    </main>
  );
}
