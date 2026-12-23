import { setTimeout as sleep } from 'node:timers/promises';
import type { Logger } from './logger.ts';

const MAX_BACKOFF_MS = 5000;

/** Waits, but returns early when the signal is aborted. */
export async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await sleep(ms, undefined, { signal }).catch(() => undefined);
}

/**
 * Runs `work` until the signal is aborted. When `work` returns true there is
 * more to do and it runs again at once. Errors are logged once per outage and
 * retried with a growing, bounded delay.
 */
export async function repeat(
  name: string,
  work: () => Promise<boolean>,
  options: { intervalMs: number; signal: AbortSignal; logger: Logger },
): Promise<void> {
  const { intervalMs, signal, logger } = options;
  let failures = 0;
  while (!signal.aborted) {
    try {
      const more = await work();
      if (failures > 0) logger.info({ task: name, failures }, 'task recovered');
      failures = 0;
      if (!more) await pause(intervalMs, signal);
    } catch (error) {
      if (failures === 0) logger.error({ err: error, task: name }, 'task failed');
      failures++;
      const delay = Math.min(intervalMs * 2 ** Math.min(failures, 10), MAX_BACKOFF_MS);
      await pause(Math.max(delay, intervalMs), signal);
    }
  }
}
