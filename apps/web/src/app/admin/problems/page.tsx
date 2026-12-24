import { AdminProblemList, type AdminProblem } from '@codearbiter/shared';
import Link from 'next/link';
import { AdminTabs } from '../../../components/admin/admin-tabs';
import { CreateProblemForm } from '../../../components/admin/create-problem-form';
import { pageQuery, requireAdmin, serverGet } from '../../../lib/server-api';

function state(problem: AdminProblem): string {
  const published = problem.versions.find((one) => one.id === problem.publishedVersionId);
  const draft = problem.versions.find((one) => one.state === 'DRAFT');
  return [
    published ? `Published v${published.versionNumber}` : 'Not published',
    ...(draft ? [`draft v${draft.versionNumber}`] : []),
  ].join(', ');
}

export default async function AdminProblemsPage({ searchParams }: PageProps<'/admin/problems'>) {
  await requireAdmin('/admin/problems');
  const cursor = (await searchParams)['cursor'];
  const { items, nextCursor } = await serverGet(AdminProblemList, `/admin/problems${pageQuery(cursor)}`);

  return (
    <main className="page">
      <AdminTabs />
      <h1>Manage problems</h1>
      <CreateProblemForm />
      <table className="table card">
        <thead>
          <tr>
            <th>Slug</th>
            <th>Title</th>
            <th>State</th>
          </tr>
        </thead>
        <tbody>
          {items.map((problem) => (
            <tr key={problem.id}>
              <td>
                <Link className="link" href={`/admin/problems/${problem.id}`}>
                  {problem.slug}
                </Link>
              </td>
              <td>{problem.versions.at(-1)?.title}</td>
              <td>{state(problem)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="flex gap-3">
        {cursor !== undefined && (
          <Link className="btn" href="/admin/problems">
            First page
          </Link>
        )}
        {nextCursor && (
          <Link className="btn" href={`/admin/problems?cursor=${encodeURIComponent(nextCursor)}`}>
            Next page
          </Link>
        )}
      </div>
    </main>
  );
}
