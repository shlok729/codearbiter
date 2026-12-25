'use client';

import { AdminProblem, AdminVersion, RejudgeBatch } from '@codearbiter/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { ErrorNote } from '../error-note';
import { useAction } from '../use-action';

export function ProblemActions({ problem }: { problem: AdminProblem }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const hasDraft = problem.versions.some((version) => version.state === 'DRAFT');
  const published = problem.publishedVersionId !== null;

  const newDraft = () =>
    run(async () => {
      const draft = await api(AdminVersion, `/admin/problems/${problem.id}/versions`, {
        method: 'POST',
      });
      router.push(`/admin/versions/${draft.id}`);
    });

  const publish = (versionId: string) =>
    run(async () => {
      await api(AdminVersion, `/admin/versions/${versionId}/publish`, { method: 'POST' });
      router.refresh();
    });

  const unpublish = () => {
    if (!window.confirm('Hide this problem from everyone?')) return;
    void run(async () => {
      await api(AdminProblem, `/admin/problems/${problem.id}/unpublish`, { method: 'POST' });
      router.refresh();
    });
  };

  const rejudge = () =>
    run(async () => {
      const batch = await api(RejudgeBatch, `/admin/problems/${problem.id}/rejudge`, {
        method: 'POST',
      });
      router.replace(`/admin/problems/${problem.id}?rejudge=${batch.id}`, { scroll: false });
    });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-3">
        <button type="button" className="btn" disabled={pending || hasDraft} onClick={() => void newDraft()}>
          New draft version
        </button>
        <button type="button" className="btn" disabled={pending || !published} onClick={() => void rejudge()}>
          Rejudge all submissions
        </button>
        <button type="button" className="btn btn-danger" disabled={pending || !published} onClick={unpublish}>
          Unpublish
        </button>
      </div>
      <ErrorNote error={error} />
      <div className="table-wrap">
        <table className="table" data-testid="versions">
          <thead>
            <tr>
              <th>Version</th>
              <th>Title</th>
              <th>State</th>
              <th>Created</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {problem.versions.map((version) => {
              const current = version.id === problem.publishedVersionId;
              return (
                <tr key={version.id}>
                  <td>
                    <Link className="link" href={`/admin/versions/${version.id}`}>
                      v{version.versionNumber}
                    </Link>
                  </td>
                  <td>{version.title}</td>
                  <td>
                    <span
                      className={`pill ${
                        current
                          ? 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30'
                          : version.state === 'DRAFT'
                            ? 'bg-amber-500/15 text-amber-300 ring-amber-500/30'
                            : 'bg-zinc-500/15 text-zinc-400 ring-zinc-500/30'
                      }`}
                    >
                      {current ? 'PUBLISHED (current)' : version.state}
                    </span>
                  </td>
                  <td>{formatDate(version.createdAt)}</td>
                  <td>
                    {!current && (
                      <button type="button" className="btn" disabled={pending} onClick={() => void publish(version.id)}>
                        {version.state === 'DRAFT' ? 'Publish' : 'Make current'} v{version.versionNumber}
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
