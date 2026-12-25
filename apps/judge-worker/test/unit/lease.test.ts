import type { Database } from '@codearbiter/database';
import { pino } from 'pino';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guardLease, LeaseLostError } from '../../src/lease.ts';

const lease = { judgeRunId: '00000000-0000-4000-8000-000000000000', leaseToken: 1n };
/** A database in which renewing a lease changes this many rows. */
const renewing = (rows: number) =>
  ({ $executeRaw: () => Promise.resolve(rows) }) as unknown as Database;

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('the lease guard', () => {
  const guard = (rows: number) => {
    const refused = vi.fn();
    return { refused, ...guardLease(renewing(rows), lease, 3000, pino({ level: 'silent' }), refused) };
  };

  it('counts a refused write, and ends the run', async () => {
    const held = guard(1);
    await held.require(Promise.resolve(true));
    expect(held.refused).not.toHaveBeenCalled();
    await expect(held.require(Promise.resolve(false))).rejects.toThrow(LeaseLostError);
    expect(held.refused).toHaveBeenCalledOnce();
    expect(held.signal.aborted).toBe(true);
    held.stop();
  });

  it('counts a refused renewal, and keeps a renewed lease', async () => {
    const lost = guard(0);
    const kept = guard(1);
    await vi.advanceTimersByTimeAsync(1100);
    expect([lost.signal.aborted, lost.refused.mock.calls.length]).toEqual([true, 1]);
    await vi.advanceTimersByTimeAsync(9000);
    expect([kept.signal.aborted, kept.refused.mock.calls.length]).toEqual([false, 0]);
    lost.stop();
    kept.stop();
  });
});
