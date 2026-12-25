'use client';

import { RejudgeBatch } from '@codearbiter/shared';
import { useCallback } from 'react';
import { api } from '../../lib/api';
import { ErrorNote } from '../error-note';
import { usePoll } from '../use-poll';
import { VerdictBadge } from '../verdict-badge';

const POLL_MS = 1000;
const finished = (batch: RejudgeBatch) => batch.completed >= batch.total;

export function RejudgeProgress({ batchId }: { batchId: string }) {
  const read = useCallback(() => api(RejudgeBatch, `/admin/rejudges/${batchId}`), [batchId]);
  const { value: batch, error } = usePoll(read, POLL_MS, finished);

  return (
    <section className="card space-y-2" aria-label="Rejudge progress">
      <h2>Rejudge</h2>
      <ErrorNote error={error} />
      {batch && (
        <>
          <progress className="h-2 w-full accent-emerald-500" max={batch.total || 1} value={batch.total ? batch.completed : 1} />
          <p className="text-sm" data-testid="rejudge-progress">
            {batch.completed} of {batch.total} judged{finished(batch) ? '. Done.' : ''}
          </p>
          <p className="flex gap-3 text-sm">
            {Object.entries(batch.verdicts).map(([verdict, count]) => (
              <span key={verdict}>
                <VerdictBadge verdict={verdict as keyof RejudgeBatch['verdicts']} /> {count}
              </span>
            ))}
          </p>
        </>
      )}
    </section>
  );
}
