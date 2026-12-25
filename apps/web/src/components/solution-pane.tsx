'use client';

// Rendered only in the browser: it reads drafts from localStorage and loads Monaco.
import {
  CreateSubmissionResponse,
  Language,
  MAX_SOURCE_BYTES,
  type ProblemDetail,
} from '@codearbiter/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { loadCode, loadLanguage, saveCode, saveLanguage } from '../lib/drafts';
import { LANGUAGE_NAMES } from '../lib/format';
import { submissionKeys } from '../lib/submission-key';
import { TEMPLATES } from '../lib/templates';
import { isFinal } from '../lib/watch-submission';
import { ErrorNote } from './error-note';
import { ResetIcon } from './icons';
import MonacoView from './monaco-view';
import { ResultDrawer } from './result-drawer';
import { Select } from './select';
import { Split } from './split';
import { useAction } from './use-action';
import { useSubmission } from './use-submission';
import type { Progress } from './verdict-panel';

const MONACO_LANGUAGES: Record<Language, string> = { CPP20: 'cpp', JAVA: 'java', PYTHON: 'python' };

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
  const router = useRouter();
  const [language, setLanguage] = useState<Language>(() =>
    loadLanguage(problem.id, problem.languages),
  );
  const [code, setCode] = useState(() => loadCode(problem.id, language));
  const [current, setCurrent] = useState(submissionId);
  // Known to be queued because the API has just said so, unlike one from the URL.
  const [accepted, setAccepted] = useState<{ id: string; progress: Progress } | null>(null);
  const [keys] = useState(() => submissionKeys());
  const { pending, error, run } = useAction();
  const { view, problem: streamProblem } = useSubmission(signedIn ? current : null);

  const progress = view ?? (accepted?.id === current ? accepted.progress : undefined);
  const tooLarge = new TextEncoder().encode(code).length > MAX_SOURCE_BYTES;
  const canSubmit = signedIn && !pending && !tooLarge && code.trim() !== '';

  function edit(next: string) {
    setCode(next);
    saveCode(problem.id, language, next);
  }

  function choose(next: Language) {
    setLanguage(next);
    saveLanguage(problem.id, next);
    setCode(loadCode(problem.id, next));
  }

  function reset() {
    const template = TEMPLATES[language];
    const written = code !== template && code.trim() !== '';
    if (written && !window.confirm('Replace your code with the template? This cannot be undone.')) {
      return;
    }
    edit(template);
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

  // What Ctrl+Enter does now. A ref, so that the listener is added only once.
  const shortcut = useRef(() => {});
  useEffect(() => {
    shortcut.current = () => {
      if (canSubmit) void submit();
    };
  });
  useEffect(() => {
    if (!signedIn) return;
    const onKey = (event: KeyboardEvent) => {
      const modified = (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey;
      if (event.key !== 'Enter' || !modified) return;
      // On a link, the browser's own meaning stays.
      if (event.target instanceof Element && event.target.closest('a')) return;
      // Before the editor, which would otherwise add a line.
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) shortcut.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [signedIn]);

  // The badge above the statement is drawn by the server, so ask it again when
  // this result would change it.
  const finalVerdict = view && isFinal(view) ? view.verdict : null;
  const solved = problem.userStatus === 'SOLVED';
  const attempted = problem.userStatus === 'ATTEMPTED';
  useEffect(() => {
    if (!finalVerdict || solved) return;
    if (finalVerdict === 'AC' || !attempted) router.refresh();
  }, [finalVerdict, solved, attempted, router]);

  const messages = (tooLarge || error !== null || streamProblem) && (
    <>
      {tooLarge && (
        <p role="alert" className="note note-error">
          The source code is over {MAX_SOURCE_BYTES / 1024} KiB.
        </p>
      )}
      <ErrorNote error={error} />
      {streamProblem && (
        <p role="status" className="note note-warning">
          {streamProblem}
        </p>
      )}
    </>
  );
  const shown = signedIn ? current : null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="border-line bg-panel flex flex-wrap items-center gap-2 border-b px-3 py-2">
        <label className="flex items-center gap-2 text-xs font-medium text-zinc-400">
          Language
          <Select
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
          </Select>
        </label>
        <button type="button" className="btn" disabled={code === TEMPLATES[language]} onClick={reset}>
          <ResetIcon />
          Reset to template
        </button>
        <div className="ml-auto flex items-center gap-3">
          {signedIn ? (
            <>
              <span className="hidden text-xs text-zinc-500 2xl:inline">Ctrl / ⌘ + Enter</span>
              <button
                type="button"
                className="btn btn-primary"
                title="Submit (Ctrl+Enter or ⌘+Enter)"
                disabled={!canSubmit}
                onClick={() => void submit()}
              >
                {pending ? 'Submitting…' : 'Submit'}
              </button>
            </>
          ) : (
            <Link
              className="btn btn-primary"
              href={`/login?next=${encodeURIComponent(`/problems/${problem.slug}`)}`}
            >
              Log in to submit
            </Link>
          )}
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <Split
          direction="column"
          initial={0.55}
          minFirst={140}
          minSecond={160}
          label="Resize the editor and the result"
          first={
            <div className="h-full">
              <MonacoView
                value={code}
                onChange={edit}
                language={MONACO_LANGUAGES[language]}
                label="Source code"
              />
            </div>
          }
          second={
            <ResultDrawer
              submissionId={shown}
              progress={shown ? progress : undefined}
              loading={shown !== null && !progress && !streamProblem}
              messages={messages}
            />
          }
        />
      </div>
    </div>
  );
}
