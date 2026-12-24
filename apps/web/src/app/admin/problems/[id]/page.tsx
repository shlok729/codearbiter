import { AdminProblem, Uuid } from '@codearbiter/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AdminTabs } from '../../../../components/admin/admin-tabs';
import { ProblemActions } from '../../../../components/admin/problem-actions';
import { RejudgeProgress } from '../../../../components/admin/rejudge-progress';
import { requireAdmin, serverGetOrNotFound } from '../../../../lib/server-api';

export default async function AdminProblemPage({ params, searchParams }: PageProps<'/admin/problems/[id]'>) {
  const id = Uuid.safeParse((await params).id);
  if (!id.success) notFound();
  await requireAdmin(`/admin/problems/${id.data}`);
  const problem = await serverGetOrNotFound(AdminProblem, `/admin/problems/${id.data}`);
  const batch = Uuid.safeParse((await searchParams)['rejudge']);

  return (
    <main className="page">
      <AdminTabs />
      <header>
        <h1>{problem.slug}</h1>
        {problem.publishedVersionId && (
          <p className="muted">
            <Link className="link" href={`/problems/${problem.slug}`}>
              View the published problem
            </Link>
          </p>
        )}
      </header>
      {batch.success && <RejudgeProgress key={batch.data} batchId={batch.data} />}
      <ProblemActions problem={problem} />
    </main>
  );
}
