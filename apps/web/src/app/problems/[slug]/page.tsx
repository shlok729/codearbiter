import { ProblemDetail, Slug, Uuid } from '@codearbiter/shared';
import { notFound } from 'next/navigation';
import { CopyButton } from '../../../components/copy-button';
import { Markdown } from '../../../components/markdown';
import { StatusLabel } from '../../../components/problem-status';
import { Split } from '../../../components/split';
import { Workspace } from '../../../components/workspace';
import { getUser, serverGetOrNotFound } from '../../../lib/server-api';

function SampleBlock({ title, label, text }: { title: string; label: string; text: string }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="label mb-0">{title}</span>
        <CopyButton text={text} label={label} />
      </div>
      <pre className="code max-h-48">{text}</pre>
    </div>
  );
}

export default async function ProblemPage({ params, searchParams }: PageProps<'/problems/[slug]'>) {
  const slug = Slug.safeParse((await params).slug);
  if (!slug.success) notFound();
  const problem = await serverGetOrNotFound(ProblemDetail, `/problems/${slug.data}`);
  const user = await getUser();
  const submission = Uuid.safeParse((await searchParams)['submission']);

  const statement = (
    <article className="@container h-full space-y-6 p-6 lg:overflow-auto">
      <header className="space-y-2">
        <div className="flex flex-wrap items-center gap-3">
          <h1>{problem.title}</h1>
          <StatusLabel status={problem.userStatus} />
        </div>
        <p className="muted">
          Time limit {problem.timeLimitMs} ms · Memory limit {problem.memoryLimitMb} MB
        </p>
      </header>
      <Markdown text={problem.statementMd} />
      {problem.samples.map((sample, index) => (
        <section key={sample.ordinal} className="space-y-3">
          <h2>Sample {sample.ordinal}</h2>
          <div className="grid gap-3 @md:grid-cols-2">
            <SampleBlock title="Input" label={`sample ${index + 1} input`} text={sample.input} />
            <SampleBlock
              title="Expected output"
              label={`sample ${index + 1} expected output`}
              text={sample.expectedOutput}
            />
          </div>
        </section>
      ))}
    </article>
  );

  return (
    <main className="lg:h-[calc(100vh-3.5rem)]">
      <Split
        direction="row"
        initial={0.45}
        minFirst={320}
        minSecond={420}
        label="Resize the statement and the editor"
        first={statement}
        second={
          <Workspace
            problem={problem}
            signedIn={user !== null}
            submissionId={submission.success ? submission.data : null}
          />
        }
      />
    </main>
  );
}
