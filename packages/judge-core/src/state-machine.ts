import type { RunStatus } from '@codearbiter/shared';

/** Allowed transitions, from docs/architecture.md. */
const TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  QUEUED: ['COMPILING'],
  // COMPILING to COMPILING is a claim taken over from an expired lease.
  COMPILING: ['COMPILING', 'JUDGING', 'QUEUED', 'COMPLETED'],
  JUDGING: ['COMPILING', 'QUEUED', 'COMPLETED'],
  COMPLETED: [],
};

export function canTransition(from: RunStatus, to: RunStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function assertTransition(from: RunStatus, to: RunStatus): void {
  if (!canTransition(from, to)) throw new Error(`Illegal judge run transition: ${from} to ${to}`);
}
