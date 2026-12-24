'use client';

import type { SubmissionView } from '@codearbiter/shared';
import Link from 'next/link';
import { formatDate, LANGUAGE_NAMES } from '../lib/format';
import { useSubmission } from './use-submission';
import { VerdictPanel } from './verdict-panel';

export function SubmissionDetail({ submission }: { submission: SubmissionView }) {
  const { sourceCode, ...initial } = submission;
  const { view, problem } = useSubmission(submission.id, initial);

  return (
    <main className="page">
      <header>
        <h1>
          <Link className="link" href={`/problems/${submission.problem.slug}`}>
            {submission.problem.title}
          </Link>
        </h1>
        <p className="muted">
          {LANGUAGE_NAMES[submission.language]} · submitted {formatDate(submission.createdAt)}
        </p>
      </header>
      {problem && (
        <p role="status" className="text-sm text-amber-300">
          {problem}
        </p>
      )}
      <div className="card">
        <VerdictPanel progress={view ?? initial} />
      </div>
      <section className="space-y-2">
        <h2>Source code</h2>
        <pre className="code max-h-[60vh]" data-testid="source">
          {sourceCode}
        </pre>
      </section>
    </main>
  );
}
