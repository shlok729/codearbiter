import type { TestOutcome, Verdict } from '@codearbiter/shared';

const TONES: Record<Verdict | 'SKIPPED', string> = {
  AC: 'bg-emerald-900 text-emerald-200',
  WA: 'bg-red-900 text-red-200',
  TLE: 'bg-amber-900 text-amber-200',
  MLE: 'bg-amber-900 text-amber-200',
  RE: 'bg-red-900 text-red-200',
  CE: 'bg-fuchsia-900 text-fuchsia-200',
  IE: 'bg-zinc-700 text-zinc-100',
  SKIPPED: 'bg-zinc-800 text-zinc-400',
};

export function VerdictBadge({ verdict, testId }: { verdict: Verdict | TestOutcome; testId?: string }) {
  return (
    <span data-testid={testId} className={`rounded px-2 py-0.5 text-xs font-semibold ${TONES[verdict]}`}>
      {verdict}
    </span>
  );
}
