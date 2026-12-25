import type { ProblemStatus } from '@codearbiter/shared';
import { CheckIcon } from './icons';

const LOOKS = {
  SOLVED: { name: 'Solved', tone: 'bg-emerald-500/15 text-emerald-300 ring-emerald-500/30' },
  ATTEMPTED: { name: 'Attempted', tone: 'bg-amber-500/15 text-amber-300 ring-amber-500/30' },
};

const Mark = ({ status }: { status: ProblemStatus }) =>
  status === 'SOLVED' ? (
    <CheckIcon className="size-4 text-emerald-400" />
  ) : (
    <span aria-hidden="true" className="mx-1 block size-2 rounded-full bg-amber-400" />
  );

/** A green check or an amber dot, with its name for screen readers. */
export function StatusMark({ status }: { status: ProblemStatus | null | undefined }) {
  if (!status) return null;
  const { name } = LOOKS[status];
  return (
    <span className="flex justify-center" title={name} data-testid="problem-status" data-status={status}>
      <Mark status={status} />
      <span className="sr-only">{name}</span>
    </span>
  );
}

export function StatusLabel({ status }: { status: ProblemStatus | null | undefined }) {
  if (!status) return null;
  const { name, tone } = LOOKS[status];
  return (
    <span className={`pill ${tone}`} data-testid="problem-status" data-status={status}>
      <Mark status={status} />
      {name}
    </span>
  );
}
