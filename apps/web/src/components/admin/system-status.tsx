'use client';

import { SystemStatus } from '@codearbiter/shared';
import { api } from '../../lib/api';
import { formatDate } from '../../lib/format';
import { ErrorNote } from '../error-note';
import { usePoll } from '../use-poll';

const POLL_MS = 5000;
const read = () => api(SystemStatus, '/admin/status');

function Stat({ label, value, testId }: { label: string; value: string | number; testId?: string }) {
  return (
    <div className="card">
      <p className="muted">{label}</p>
      <p className="mt-1 font-mono text-2xl font-semibold" data-testid={testId}>
        {value}
      </p>
    </div>
  );
}

export function SystemStatusView({ initial }: { initial: SystemStatus }) {
  const { value, error } = usePoll(read, POLL_MS, undefined, initial);
  const { runs, outbox, redis, workers, publishers } = value ?? initial;
  // Queue counts are part of each publisher's heartbeat, and each sees the same queue.
  const queue = publishers?.[0]?.queue;

  return (
    <div className="space-y-6">
      <ErrorNote error={error} />
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Queued runs" value={runs.QUEUED} />
        <Stat label="Compiling" value={runs.COMPILING} />
        <Stat label="Judging" value={runs.JUDGING} />
        <Stat label="Redis" value={redis.replace('_', ' ')} testId="redis" />
        <Stat label="Outbox pending" value={outbox.pending} />
        <Stat label="Outbox publishing" value={outbox.publishing} />
        <Stat label="Queue waiting" value={queue?.waiting ?? 'unknown'} />
        <Stat label="Queue active" value={queue?.active ?? 'unknown'} />
      </div>
      {outbox.oldestDueSeconds !== null && (
        <p className="muted">The oldest due event has waited {Math.round(outbox.oldestDueSeconds)} s.</p>
      )}
      <section className="space-y-2">
        <h2>Workers</h2>
        {workers === null ? (
          <p className="muted">Unknown: heartbeats travel through Redis.</p>
        ) : workers.length === 0 ? (
          <p className="note note-error">No worker is running. Submissions stay queued.</p>
        ) : (
          <div className="table-wrap">
            <table className="table" data-testid="workers">
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Active runs</th>
                  <th>Concurrency</th>
                  <th>Last seen</th>
                </tr>
              </thead>
              <tbody>
                {workers.map((worker) => (
                  <tr key={worker.id}>
                    <td className="font-mono">{worker.id}</td>
                    <td>{worker.activeRuns}</td>
                    <td>{worker.concurrency}</td>
                    <td>{formatDate(worker.seenAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="space-y-2">
        <h2>Publishers</h2>
        {publishers === null ? (
          <p className="muted">Unknown: heartbeats travel through Redis.</p>
        ) : publishers.length === 0 ? (
          <p className="note note-error">No publisher is running. New submissions are not dispatched.</p>
        ) : (
          <ul className="card font-mono text-sm" data-testid="publishers">
            {publishers.map((publisher) => (
              <li key={publisher.id}>
                {publisher.id} · last seen {formatDate(publisher.seenAt)}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
