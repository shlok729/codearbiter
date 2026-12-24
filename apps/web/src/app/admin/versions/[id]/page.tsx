import { AdminVersion, Uuid } from '@codearbiter/shared';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AdminTabs } from '../../../../components/admin/admin-tabs';
import { TestCases } from '../../../../components/admin/test-cases';
import { VersionForm } from '../../../../components/admin/version-form';
import { Markdown } from '../../../../components/markdown';
import { requireAdmin, serverGetOrNotFound } from '../../../../lib/server-api';

export default async function AdminVersionPage({ params }: PageProps<'/admin/versions/[id]'>) {
  const id = Uuid.safeParse((await params).id);
  if (!id.success) notFound();
  await requireAdmin(`/admin/versions/${id.data}`);
  const version = await serverGetOrNotFound(AdminVersion, `/admin/versions/${id.data}`);
  const draft = version.state === 'DRAFT';

  return (
    <main className="page">
      <AdminTabs />
      <header>
        <h1>
          Version {version.versionNumber} · {draft ? 'draft' : 'published'}
        </h1>
        <p className="muted">
          <Link className="link" href={`/admin/problems/${version.problemId}`}>
            Back to the problem
          </Link>
        </p>
      </header>
      {draft ? (
        <VersionForm key={version.id} version={version} />
      ) : (
        <section className="card space-y-3">
          <p className="muted">Published versions never change.</p>
          <h2>{version.title}</h2>
          <p className="muted">
            Time limit {version.timeLimitMs} ms · Memory limit {version.memoryLimitMb} MB
          </p>
          <Markdown text={version.statementMd} />
        </section>
      )}
      <TestCases version={version} />
    </main>
  );
}
