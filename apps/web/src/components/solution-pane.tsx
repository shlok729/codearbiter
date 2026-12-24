'use client';

// Rendered only in the browser: it reads drafts from localStorage and loads Monaco.
import {
  CreateSubmissionResponse,
  Language,
  MAX_SOURCE_BYTES,
  type ProblemDetail,
} from '@codearbiter/shared';
import Link from 'next/link';
import { useState } from 'react';
import { api } from '../lib/api';
import { LANGUAGE_NAMES } from '../lib/format';
import { submissionKeys } from '../lib/submission-key';
import { ErrorNote } from './error-note';
import MonacoView from './monaco-view';
import { useAction } from './use-action';
import { useSubmission } from './use-submission';
import { VerdictPanel, type Progress } from './verdict-panel';

const MONACO_LANGUAGES: Record<Language, string> = { CPP20: 'cpp', JAVA: 'java', PYTHON: 'python' };

const draftKey = (problemId: string, language: Language) =>
  `codearbiter:draft:${problemId}:${language}`;

// Storage can be full or forbidden. The editor works without it.
function loadDraft(key: string): string {
  try {
    return window.localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
}

function saveDraft(key: string, code: string): void {
  try {
    if (code) window.localStorage.setItem(key, code);
    else window.localStorage.removeItem(key);
  } catch {
    // Nothing to do: the code stays in the editor.
  }
}

const QUEUED: Progress = {
  status: 'QUEUED',
  verdict: null,
  verdictReason: null,
  timeMs: null,
  memoryKb: null,
  compileOutput: null,
  rejudgeInProgress: false,
  tests: [],
};

export interface SolutionPaneProps {
  problem: ProblemDetail;
  signedIn: boolean;
  /** From the address bar, so that a reload shows the same submission. */
  submissionId: string | null;
}

export default function SolutionPane({ problem, signedIn, submissionId }: SolutionPaneProps) {
  const [language, setLanguage] = useState<Language>(problem.languages[0] ?? 'CPP20');
  const [code, setCode] = useState(() => loadDraft(draftKey(problem.id, language)));
  const [current, setCurrent] = useState(submissionId);
  // Known to be queued because the API has just said so, unlike one from the URL.
  const [accepted, setAccepted] = useState<{ id: string; progress: Progress } | null>(null);
  const [keys] = useState(() => submissionKeys());
  const { pending, error, run } = useAction();
  const { view, problem: streamProblem } = useSubmission(signedIn ? current : null);

  const progress = view ?? (accepted?.id === current ? accepted.progress : undefined);
  const tooLarge = new TextEncoder().encode(code).length > MAX_SOURCE_BYTES;

  function edit(next: string) {
    setCode(next);
    saveDraft(draftKey(problem.id, language), next);
  }

  function choose(next: Language) {
    setLanguage(next);
    setCode(loadDraft(draftKey(problem.id, next)));
  }

  const submit = () =>
    run(async () => {
      const key = keys.keyFor(`${language}\n${code}`);
      const { submissionId: id, status } = await api(CreateSubmissionResponse, '/submissions', {
        method: 'POST',
        headers: { 'Idempotency-Key': key },
        body: { problemId: problem.id, language, sourceCode: code },
      });
      keys.accepted();
      setAccepted({ id, progress: { ...QUEUED, status } });
      setCurrent(id);
      window.history.replaceState(null, '', `?submission=${id}`);
    });

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-3 border-b border-zinc-800 p-2">
        <label className="flex items-center gap-2 text-sm text-zinc-400">
          Language
          <select
            className="input w-auto"
            value={language}
            onChange={(event) => {
              choose(Language.parse(event.target.value));
            }}
          >
            {Language.options.map((option) => {
              const available = problem.languages.includes(option);
              return (
                <option key={option} value={option} disabled={!available}>
                  {LANGUAGE_NAMES[option]}
                  {available ? '' : ' (not available yet)'}
                </option>
              );
            })}
          </select>
        </label>
        <div className="ml-auto">
          {signedIn ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={pending || tooLarge || code.trim() === ''}
              onClick={() => void submit()}
            >
              {pending ? 'Submitting…' : 'Submit'}
            </button>
          ) : (
            <Link className="btn" href={`/login?next=${encodeURIComponent(`/problems/${problem.slug}`)}`}>
              Log in to submit
            </Link>
          )}
        </div>
      </div>
      <div className="min-h-72 flex-1">
        <MonacoView
          value={code}
          onChange={edit}
          language={MONACO_LANGUAGES[language]}
          label="Source code"
        />
      </div>
      <div className="max-h-[45%] space-y-2 overflow-auto border-t border-zinc-800 p-3">
        {tooLarge && (
          <p role="alert" className="text-sm text-red-300">
            The source code is over {MAX_SOURCE_BYTES / 1024} KiB.
          </p>
        )}
        <ErrorNote error={error} />
        {streamProblem && (
          <p role="status" className="text-sm text-amber-300">
            {streamProblem}
          </p>
        )}
        {current && signedIn ? (
          <>
            <Link className="link text-sm" href={`/submissions/${current}`}>
              Open submission
            </Link>
            {progress && <VerdictPanel progress={progress} />}
            {!progress && !streamProblem && <p className="muted">Loading…</p>}
          </>
        ) : (
          <p className="muted">The result of your submission appears here.</p>
        )}
      </div>
    </div>
  );
}
