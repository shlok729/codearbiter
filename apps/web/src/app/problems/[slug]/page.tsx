import { ProblemDetail, Slug, Uuid } from '@codearbiter/shared';
import { notFound } from 'next/navigation';
import { Markdown } from '../../../components/markdown';
import { Workspace } from '../../../components/workspace';
import { getUser, serverGetOrNotFound } from '../../../lib/server-api';

export default async function ProblemPage({ params, searchParams }: PageProps<'/problems/[slug]'>) {
  const slug = Slug.safeParse((await params).slug);
  if (!slug.success) notFound();
  const problem = await serverGetOrNotFound(ProblemDetail, `/problems/${slug.data}`);
  const user = await getUser();
  const submission = Uuid.safeParse((await searchParams)['submission']);

  return (
    <main className="grid lg:h-[calc(100vh-3.5rem)] lg:grid-cols-2">
      <article className="space-y-5 overflow-auto border-r border-zinc-800 p-6">
        <header>
          <h1>{problem.title}</h1>
          <p className="muted">
            Time limit {problem.timeLimitMs} ms · Memory limit {problem.memoryLimitMb} MB
          </p>
        </header>
        <Markdown text={problem.statementMd} />
        {problem.samples.map((sample) => (
          <section key={sample.ordinal} className="space-y-2">
            <h2>Sample {sample.ordinal}</h2>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <span className="label">Input</span>
                <pre className="code max-h-48">{sample.input}</pre>
              </div>
              <div>
                <span className="label">Expected output</span>
                <pre className="code max-h-48">{sample.expectedOutput}</pre>
              </div>
            </div>
          </section>
        ))}
      </article>
      <div className="h-[80vh] min-h-0 lg:h-auto">
        <Workspace
          problem={problem}
          signedIn={user !== null}
          submissionId={submission.success ? submission.data : null}
        />
      </div>
    </main>
  );
}
