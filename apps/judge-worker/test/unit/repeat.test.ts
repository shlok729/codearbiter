import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { repeat } from '../../src/repeat.ts';

const logger = pino({ level: 'silent' });

describe('repeat', () => {
  it('goes on at once while there is more to do, and stops when aborted', async () => {
    const stop = new AbortController();
    let calls = 0;
    await repeat(
      'work',
      () => {
        calls++;
        if (calls === 5) stop.abort();
        return Promise.resolve(true);
      },
      { intervalMs: 1_000_000, signal: stop.signal, logger },
    );
    expect(calls).toBe(5);
  });

  it('keeps going after errors, waiting longer each time', async () => {
    const stop = new AbortController();
    const times: number[] = [];
    await repeat(
      'work',
      () => {
        times.push(performance.now());
        if (times.length === 5) stop.abort();
        return Promise.reject(new Error('down'));
      },
      { intervalMs: 10, signal: stop.signal, logger },
    );
    const waits = times.slice(1).map((time, i) => time - (times[i] ?? 0));
    for (const [i, expected] of [20, 40, 80, 160].entries()) {
      expect(waits[i]).toBeGreaterThanOrEqual(expected - 2);
    }
  });

  it('wakes from a long wait when aborted', async () => {
    const stop = new AbortController();
    setTimeout(() => {
      stop.abort();
    }, 20);
    await repeat('work', () => Promise.resolve(false), { intervalMs: 1_000_000, signal: stop.signal, logger });
  });
});
