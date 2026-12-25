'use client';

import Link from 'next/link';
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { CompilerOutput, TestsTable, VerdictSummary, type Progress } from './verdict-panel';

const TABS = [
  { id: 'tests', label: 'Verdict & Tests' },
  { id: 'compiler', label: 'Compiler Output' },
] as const;

type Tab = (typeof TABS)[number]['id'];

interface Props {
  /** The submission on show, if any. */
  submissionId: string | null;
  progress: Progress | undefined;
  /** Still waiting to hear about it. */
  loading: boolean;
  /** Errors and warnings, shown whichever tab is open. */
  messages: ReactNode;
}

/** The result of a submission, under the editor. */
export function ResultDrawer({ submissionId, progress, loading, messages }: Props) {
  // Compiler output after a compile error, the verdict otherwise. A choice made
  // by hand lasts until there is another result to show.
  const scope = `${submissionId ?? ''}:${progress?.verdict ?? ''}`;
  const [picked, setPicked] = useState<{ scope: string; tab: Tab } | null>(null);
  const tab: Tab =
    picked?.scope === scope ? picked.tab : progress?.verdict === 'CE' ? 'compiler' : 'tests';
  const buttons = useRef<Partial<Record<Tab, HTMLButtonElement | null>>>({});

  function onKeyDown(event: KeyboardEvent) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const other = tab === 'tests' ? 'compiler' : 'tests';
    setPicked({ scope, tab: other });
    buttons.current[other]?.focus();
  }

  const nothingYet = loading ? (
    <div className="space-y-2" role="status" aria-label="Loading">
      <div className="skeleton h-5 w-2/3" />
      <div className="skeleton h-24" />
    </div>
  ) : (
    <p className="muted">The result of your submission appears here.</p>
  );

  return (
    <div className="bg-panel flex h-full min-h-0 flex-col">
      <div className="border-line flex items-center gap-1 border-b px-2">
        <div role="tablist" aria-label="Result" className="flex gap-1">
          {TABS.map(({ id, label }) => (
            <button
              key={id}
              ref={(element) => {
                buttons.current[id] = element;
              }}
              type="button"
              role="tab"
              id={`tab-${id}`}
              aria-selected={tab === id}
              aria-controls={`panel-${id}`}
              tabIndex={tab === id ? 0 : -1}
              className="cursor-pointer border-b-2 border-transparent px-3 py-2 text-xs font-medium text-zinc-500 hover:text-zinc-200 aria-selected:border-emerald-500 aria-selected:text-zinc-100"
              onClick={() => setPicked({ scope, tab: id })}
              onKeyDown={onKeyDown}
            >
              {label}
              {id === 'compiler' && progress?.compileOutput && (
                <span aria-hidden="true" className="ml-1.5 inline-block size-1.5 rounded-full bg-purple-400" />
              )}
            </button>
          ))}
        </div>
        {submissionId && (
          <Link className="link ml-auto pr-2 text-xs whitespace-nowrap" href={`/submissions/${submissionId}`}>
            Open submission
          </Link>
        )}
      </div>
      <div className="max-h-1/2 shrink-0 space-y-2 overflow-auto px-3 pt-3 empty:hidden">
        {messages}
        {progress && <VerdictSummary progress={progress} />}
      </div>
      {TABS.map(({ id }) => (
        // Both stay in the page, so that each keeps its own scroll position.
        <div
          key={id}
          role="tabpanel"
          id={`panel-${id}`}
          aria-labelledby={`tab-${id}`}
          hidden={tab !== id}
          tabIndex={0}
          className="min-h-0 flex-1 overflow-auto p-3"
        >
          {!progress ? (
            nothingYet
          ) : id === 'tests' ? (
            progress.tests.length > 0 ? (
              <TestsTable tests={progress.tests} />
            ) : (
              <p className="muted">
                {progress.verdict ? 'No tests were run.' : 'Tests appear here once judging is done.'}
              </p>
            )
          ) : progress.compileOutput ? (
            <CompilerOutput output={progress.compileOutput} className="min-h-full" />
          ) : (
            <p className="muted">No compiler output.</p>
          )}
        </div>
      ))}
    </div>
  );
}
