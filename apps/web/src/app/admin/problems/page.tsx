import { AdminProblemList, type AdminProblem } from '@codearbiter/shared';
import Link from 'next/link';
import { Suspense } from 'react';
import { AdminTabs } from '../../../components/admin/admin-tabs';
import { CreateProblemForm } from '../../../components/admin/create-problem-form';
import { EmptyState } from '../../../components/empty-state';
import { Pager } from '../../../components/pager';
import { TableSkeleton } from '../../../components/table-skeleton';
import { cursorOf, listHref } from '../../../lib/list-query';
import { requireAdmin, serverGet } from '../../../lib/server-api';

function State({ problem }: { problem: AdminProblem }) {
  const published = problem.versions.find((one) => one.id === problem.publishedVersionId);
  const draft = problem.versions.find((one) => one.state === 'DRAFT');
  return (
    <span className="flex flex-wrap gap-2">
      {published ? (
        <span className="pill bg-emerald-500/15 text-emerald-300 ring-emerald-500/30">
          Published v{published.versionNumber}
        </span>
      ) : (
        <span className="pill bg-zinc-500/15 text-zinc-400 ring-zinc-500/30">Not published</span>
      )}
      {draft && (
        <span className="pill bg-amber-500/15 text-amber-300 ring-amber-500/30">
          draft v{draft.versionNumber}
        </span>
      )}
    </span>
  );
}

async function Problems({ cursor }: { cursor: string | undefined }) {
  const { items, nextCursor } = await serverGet(
    AdminProblemList,
    listHref('/admin/problems', {}, cursor),
  );

  return (
    <>
      {items.length === 0 ? (
        <EmptyState title="No problems yet.">Create the first one above.</EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Slug</th>
                <th>Title</th>
                <th>State</th>
              </tr>
            </thead>
            <tbody>
              {items.map((problem) => (
                <tr key={problem.id} className="relative">
                  <td>
                    <Link
                      className="link font-mono text-xs after:absolute after:inset-0"
                      href={`/admin/problems/${problem.id}`}
                    >
                      {problem.slug}
                    </Link>
                  </td>
                  <td className="font-medium">{problem.versions.at(-1)?.title}</td>
                  <td>
                    <State problem={problem} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Pager path="/admin/problems" cursor={cursor} nextCursor={nextCursor} />
    </>
  );
}

export default async function AdminProblemsPage({ searchParams }: PageProps<'/admin/problems'>) {
  await requireAdmin('/admin/problems');
  const cursor = cursorOf(await searchParams);

  return (
    <main className="page">
      <AdminTabs />
      <h1>Manage problems</h1>
      <CreateProblemForm />
      <Suspense key={cursor ?? ''} fallback={<TableSkeleton />}>
        <Problems cursor={cursor} />
      </Suspense>
    </main>
  );
}
