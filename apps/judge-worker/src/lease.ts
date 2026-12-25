import { renewLease, type Database, type Lease } from '@codearbiter/database';
import type { Logger } from './logger.ts';

export class LeaseLostError extends Error {
  override readonly name = 'LeaseLostError';
}

export interface LeaseGuard {
  /** Aborted when the lease is lost. */
  signal: AbortSignal;
  /** Throws, and aborts the run, unless the fenced write went through. */
  require(write: Promise<boolean>): Promise<void>;
  stop(): void;
}

/**
 * Renews a lease until stopped. It counts as lost when PostgreSQL says so, or
 * when no renewal succeeded for a whole lease, since another worker may then
 * own the run.
 */
export function guardLease(
  db: Database,
  lease: Lease,
  leaseMs: number,
  logger: Logger,
  onRefused: () => void,
): LeaseGuard {
  const lost = new AbortController();
  const lose = (reason: string) => {
    lost.abort(new LeaseLostError(reason));
  };

  let deadline: NodeJS.Timeout;
  const extend = (from: number) => {
    clearTimeout(deadline);
    const left = from + leaseMs - performance.now();
    deadline = setTimeout(lose, Math.max(left, 0), 'the lease was not renewed in time');
  };
  extend(performance.now());

  let renewing = false;
  const timer = setInterval(() => {
    if (renewing) return;
    renewing = true;
    // Measured from before the request, so it never outlasts the database's view.
    const sentAt = performance.now();
    renewLease(db, lease, leaseMs)
      .then((owned) => {
        if (stopped) return;
        if (owned) extend(sentAt);
        else {
          onRefused();
          lose('another worker may own the run');
        }
      })
      .catch((error: unknown) => {
        logger.warn({ err: error }, 'cannot renew the lease');
      })
      .finally(() => {
        renewing = false;
      });
  }, leaseMs / 3);

  let stopped = false;
  return {
    signal: lost.signal,
    require: async (write) => {
      if (await write) return;
      onRefused();
      lose('a write was refused');
      lost.signal.throwIfAborted();
    },
    stop: () => {
      stopped = true;
      clearInterval(timer);
      clearTimeout(deadline);
    },
  };
}
