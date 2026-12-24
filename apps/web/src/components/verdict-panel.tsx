import type { SubmissionEvent } from '@codearbiter/shared';
import { formatMemory, formatTime } from '../lib/format';
import { VerdictBadge } from './verdict-badge';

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

export function VerdictPanel({ progress }: { progress: Progress }) {
  const { status, verdict, verdictReason, timeMs, memoryKb, compileOutput, tests } = progress;
  return (
    <section aria-label="Result" className="space-y-3">
      <div className="flex flex-wrap items-center gap-4 text-sm" aria-live="polite">
        <span className="font-mono" data-testid="run-status">
          {status}
        </span>
        {verdict && <VerdictBadge verdict={verdict} testId="verdict" />}
        {verdictReason && <span className="muted">{verdictReason}</span>}
        {verdict && (
          <span className="muted">
            CPU time <b data-testid="time">{formatTime(timeMs)}</b> · Peak memory{' '}
            <b data-testid="memory">{formatMemory(memoryKb)}</b>
          </span>
        )}
      </div>
      {progress.rejudgeInProgress && (
        <p className="text-sm text-amber-300" data-testid="rejudging">
          Rejudging. The previous result is shown until the new one is ready.
        </p>
      )}
      {compileOutput && (
        <div>
          <h2>Compiler output</h2>
          <pre className="code max-h-64" data-testid="compile-output">
            {compileOutput}
          </pre>
        </div>
      )}
      {tests.length > 0 && (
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
                <td>{test.ordinal}</td>
                <td>{test.sample ? 'Sample' : 'Hidden'}</td>
                <td>
                  <VerdictBadge verdict={test.outcome} />
                </td>
                <td>{formatTime(test.timeMs)}</td>
                <td>{formatMemory(test.memoryKb)}</td>
                <td>
                  {/* Only sample tests ever have program output. */}
                  {test.sample && test.stdoutExcerpt !== undefined && (
                    <pre className="code max-h-24">{test.stdoutExcerpt}</pre>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
