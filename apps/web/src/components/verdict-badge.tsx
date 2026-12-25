import type { RunStatus, TestOutcome, Verdict } from '@codearbiter/shared';

const EMERALD = 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30';
const ROSE = 'bg-rose-500/15 text-rose-300 ring-rose-500/30';
const AMBER = 'bg-amber-500/15 text-amber-300 ring-amber-500/30';
const PURPLE = 'bg-purple-500/15 text-purple-300 ring-purple-500/30';
const SKY = 'bg-sky-500/15 text-sky-300 ring-sky-500/30';
const ZINC = 'bg-zinc-500/15 text-zinc-300 ring-zinc-500/30';

const TONES: Record<Verdict | 'SKIPPED', string> = {
  AC: EMERALD,
  WA: ROSE,
  RE: ROSE,
  TLE: AMBER,
  MLE: AMBER,
  CE: PURPLE,
  IE: ZINC,
  SKIPPED: 'bg-zinc-500/10 text-zinc-500 ring-zinc-500/20',
};

export function VerdictBadge({ verdict, testId }: { verdict: Verdict | TestOutcome; testId?: string }) {
  return (
    <span data-testid={testId} className={`pill ${TONES[verdict]}`}>
      {verdict}
    </span>
  );
}

/** Where a run stands. The dot moves only while there is something to wait for. */
export function StatusPill({ status, testId }: { status: RunStatus; testId?: string }) {
  const running = status !== 'COMPLETED';
  return (
    <span data-testid={testId} className={`pill font-mono ${running ? SKY : ZINC}`}>
      {running && <span aria-hidden="true" className="size-1.5 animate-pulse rounded-full bg-sky-400" />}
      {status}
    </span>
  );
}
