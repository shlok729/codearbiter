'use client';

import { useEffect, useRef, useState } from 'react';
import { CheckIcon, CopyIcon } from './icons';

const CONFIRM_MS = 1500;
const TEXT = { idle: 'Copy', copied: 'Copied', failed: 'Copy failed' } as const;

/** Copies `text` exactly, and says for a moment whether it worked. */
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<keyof typeof TEXT>('idle');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    try {
      // Missing altogether on a page served over plain HTTP from elsewhere.
      await navigator.clipboard.writeText(text);
      setState('copied');
    } catch {
      setState('failed');
    }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), CONFIRM_MS);
  }

  return (
    <button
      type="button"
      className="btn btn-sm"
      // The name says what is copied until there is something else to report.
      aria-label={state === 'idle' ? `Copy ${label}` : undefined}
      onClick={() => void copy()}
    >
      {state === 'copied' ? <CheckIcon className="size-3.5 text-emerald-400" /> : <CopyIcon />}
      <span aria-live="polite">{TEXT[state]}</span>
    </button>
  );
}
