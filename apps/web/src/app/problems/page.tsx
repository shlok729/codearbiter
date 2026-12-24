import { ProblemList } from '@codearbiter/shared';
import Link from 'next/link';
import { pageQuery, serverGet } from '../../lib/server-api';

export default async function ProblemsPage({ searchParams }: PageProps<'/problems'>) {
  const cursor = (await searchParams)['cursor'];
  const { items, nextCursor } = await serverGet(ProblemList, `/problems${pageQuery(cursor)}`);

  return (
    <main className="page">
      <h1>Problems</h1>
      {items.length === 0 ? (
        <p className="muted">No problems are published yet.</p>
      ) : (
        <table className="table card">
          <thead>
            <tr>
              <th>Title</th>
              <th>Time limit</th>
              <th>Memory limit</th>
            </tr>
          </thead>
          <tbody>
            {items.map((problem) => (
              <tr key={problem.id}>
                <td>
                  <Link className="link" href={`/problems/${problem.slug}`}>
                    {problem.title}
                  </Link>
                </td>
                <td>{problem.timeLimitMs} ms</td>
                <td>{problem.memoryLimitMb} MB</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="flex gap-3">
        {cursor !== undefined && (
          <Link className="btn" href="/problems">
            First page
          </Link>
        )}
        {nextCursor && (
          <Link className="btn" href={`/problems?cursor=${encodeURIComponent(nextCursor)}`}>
            Next page
          </Link>
        )}
      </div>
    </main>
  );
}
