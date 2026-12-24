'use client';

import type { SubmissionEvent } from '@codearbiter/shared';
import { useEffect, useState } from 'react';
import { isFinal, watchSubmission } from '../lib/watch-submission';

/**
 * The live state of one submission. `initial` is what the page already knows;
 * no stream is opened for a result that is already final.
 */
export function useSubmission(id: string | null, initial: SubmissionEvent | null = null) {
  const [live, setLive] = useState<{ id: string; view: SubmissionEvent } | null>(null);
  const [problem, setProblem] = useState<{ id: string; message: string } | null>(null);
  const settled = initial !== null && initial.id === id && isFinal(initial);

  useEffect(() => {
    if (!id || settled) return;
    return watchSubmission(id, {
      view: (view) => {
        setLive({ id, view });
      },
      problem: (message) => {
        setProblem(message === null ? null : { id, message });
      },
      done: () => {},
    });
  }, [id, settled]);

  // State left over from another submission is ignored rather than cleared.
  const view = live?.id === id ? live.view : initial?.id === id ? initial : null;
  return { view, problem: problem?.id === id ? problem.message : null };
}
