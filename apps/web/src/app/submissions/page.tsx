import { SubmissionList } from '@codearbiter/shared';
import Link from 'next/link';
import { VerdictBadge } from '../../components/verdict-badge';
import { formatDate, formatMemory, formatTime, LANGUAGE_NAMES } from '../../lib/format';
import { pageQuery, requireUser, serverGet } from '../../lib/server-api';

export default async function SubmissionsPage({ searchParams }: PageProps<'/submissions'>) {
  await requireUser('/submissions');
  const cursor = (await searchParams)['cursor'];
  const { items, nextCursor } = await serverGet(SubmissionList, `/me/submissions${pageQuery(cursor)}`);

  return (
    <main className="page">
      <h1>My submissions</h1>
      {items.length === 0 ? (
        <p className="muted">Nothing submitted yet.</p>
      ) : (
        <table className="table card">
          <thead>
            <tr>
              <th>Submitted</th>
              <th>Problem</th>
              <th>Language</th>
              <th>Result</th>
              <th>CPU time</th>
              <th>Memory</th>
            </tr>
          </thead>
          <tbody>
            {items.map((submission) => (
              <tr key={submission.id} data-submission={submission.id}>
                <td>
                  <Link className="link" href={`/submissions/${submission.id}`}>
                    {formatDate(submission.createdAt)}
                  </Link>
                </td>
                <td>{submission.problem.title}</td>
                <td>{LANGUAGE_NAMES[submission.language]}</td>
                <td>
                  {submission.verdict ? <VerdictBadge verdict={submission.verdict} /> : submission.status}
                </td>
                <td>{formatTime(submission.timeMs)}</td>
                <td>{formatMemory(submission.memoryKb)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="flex gap-3">
        {cursor !== undefined && (
          <Link className="btn" href="/submissions">
            First page
          </Link>
        )}
        {nextCursor && (
          <Link className="btn" href={`/submissions?cursor=${encodeURIComponent(nextCursor)}`}>
            Next page
          </Link>
        )}
      </div>
    </main>
  );
}
