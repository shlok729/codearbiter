import type { SubmissionEvent } from '@codearbiter/shared';
import type { ReactNode } from 'react';
import { formatMemory, formatTime } from '../lib/format';
import { StatusPill, VerdictBadge } from './verdict-badge';

/** The parts of a submission that change while it is judged. */
export type Progress = Pick<
  SubmissionEvent,
  | 'status'
  | 'verdict'
  | 'verdictReason'
  | 'timeMs'
  | 'memoryKb'
  | 'compileOutput'
  | 'rejudgeInProgress'
  | 'tests'
>;

function Measure({ label, testId, value }: { label: string; testId: string; value: string }) {
  return (
    <span className="border-line bg-raised inline-flex items-center gap-2 rounded-full border px-3 py-0.5 text-xs text-zinc-400">
      {label}{' '}
      <b className="font-mono text-zinc-100" data-testid={testId}>
        {value}
      </b>
    </span>
  );
}

/** Status, verdict and measurements in one line. */
export function VerdictSummary({ progress, children }: { progress: Progress; children?: ReactNode }) {
  const { status, verdict, verdictReason, timeMs, memoryKb } = progress;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 text-sm" aria-live="polite">
        <StatusPill status={status} testId="run-status" />
        {verdict && <VerdictBadge verdict={verdict} testId="verdict" />}
        {verdictReason && <span className="muted">{verdictReason}</span>}
        {verdict && (
          <>
            <Measure label="CPU time" testId="time" value={formatTime(timeMs)} />
            <Measure label="Peak memory" testId="memory" value={formatMemory(memoryKb)} />
          </>
        )}
        {children}
      </div>
      {progress.rejudgeInProgress && (
        <p className="note note-warning" data-testid="rejudging">
          Rejudging. The previous result is shown until the new one is ready.
        </p>
      )}
    </div>
  );
}

export function CompilerOutput({ output, className = '' }: { output: string; className?: string }) {
  return (
    <pre className={`code ${className}`} data-testid="compile-output">
      {output}
    </pre>
  );
}

export function TestsTable({ tests }: { tests: Progress['tests'] }) {
  return (
    <div className="table-wrap">
      <table className="table" data-testid="tests">
        <thead>
          <tr>
            <th>Test</th>
            <th>Kind</th>
            <th>Outcome</th>
            <th>CPU time</th>
            <th>Memory</th>
            <th>Output</th>
          </tr>
        </thead>
        <tbody>
          {tests.map((test) => (
            <tr key={test.ordinal}>
              <td className="font-mono">{test.ordinal}</td>
              <td className="text-zinc-400">{test.sample ? 'Sample' : 'Hidden'}</td>
              <td>
                <VerdictBadge verdict={test.outcome} />
              </td>
              <td className="font-mono whitespace-nowrap">{formatTime(test.timeMs)}</td>
              <td className="font-mono whitespace-nowrap">{formatMemory(test.memoryKb)}</td>
              <td>
                {/* Only sample tests ever have program output. */}
                {test.sample && test.stdoutExcerpt !== undefined && (
                  <pre className="code max-h-24 max-w-xs">{test.stdoutExcerpt}</pre>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
