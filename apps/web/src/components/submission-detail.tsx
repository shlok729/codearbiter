'use client';

import type { SubmissionView } from '@codearbiter/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { saveCode, savedDraft, saveLanguage } from '../lib/drafts';
import { formatDate, LANGUAGE_NAMES } from '../lib/format';
import { CopyButton } from './copy-button';
import { CodeIcon } from './icons';
import { useHydrated } from './use-hydrated';
import { useSubmission } from './use-submission';
import { CompilerOutput, TestsTable, VerdictSummary } from './verdict-panel';

/**
 * Puts this code into the problem's editor. It travels as a draft in the
 * browser's own storage, never in an address.
 */
function OpenInEditor({ submission }: { submission: SubmissionView }) {
  const router = useRouter();
  const ready = useHydrated();
  const [failed, setFailed] = useState(false);
  const { id, problem, language, sourceCode } = submission;

  function open() {
    const draft = savedDraft(problem.id, language);
    const name = LANGUAGE_NAMES[language];
    if (
      draft !== null &&
      draft !== sourceCode &&
      !window.confirm(`Replace your ${name} draft for this problem with this code?`)
    ) {
      return;
    }
    if (!saveCode(problem.id, language, sourceCode)) {
      setFailed(true);
      return;
    }
    saveLanguage(problem.id, language);
    router.push(`/problems/${problem.slug}?submission=${id}`);
  }

  return (
    <div className="space-y-2 text-right">
      <button type="button" className="btn btn-primary" disabled={!ready} onClick={open}>
        <CodeIcon />
        Open in editor
      </button>
      {failed && (
        <p role="alert" className="note note-error">
          Your browser would not store the code. Copy it instead.
        </p>
      )}
    </div>
  );
}

export function SubmissionDetail({ submission }: { submission: SubmissionView }) {
  const { sourceCode, ...initial } = submission;
  const { view, problem } = useSubmission(submission.id, initial);
  const progress = view ?? initial;

  return (
    <main className="page">
      <header className="card flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h1>
            <Link className="hover:text-sky-300" href={`/problems/${submission.problem.slug}`}>
              {submission.problem.title}
            </Link>
          </h1>
          <p className="muted">
            {LANGUAGE_NAMES[submission.language]} · submitted {formatDate(submission.createdAt)}
          </p>
        </div>
        <OpenInEditor submission={submission} />
      </header>
      {problem && (
        <p role="status" className="note note-warning">
          {problem}
        </p>
      )}
      <section aria-label="Result" className="card space-y-4">
        <VerdictSummary progress={progress} />
        {progress.compileOutput && (
          <div className="space-y-2">
            <h2>Compiler output</h2>
            <CompilerOutput output={progress.compileOutput} className="max-h-64" />
          </div>
        )}
        {progress.tests.length > 0 && <TestsTable tests={progress.tests} />}
      </section>
      <section className="card space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h2>Source code</h2>
          <CopyButton text={sourceCode} label="source code" />
        </div>
        <pre className="code max-h-[60vh]" data-testid="source">
          {sourceCode}
        </pre>
      </section>
    </main>
  );
}
