import type { SubmissionEvent } from '@codearbiter/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRequestError } from '../src/lib/api';
import { watchSubmission, type EventStream, type Watcher } from '../src/lib/watch-submission';

const ID = '00000000-0000-4000-8000-000000000001';

const view = (changes: Partial<SubmissionEvent> = {}): SubmissionEvent => ({
  id: ID,
  problem: { id: ID, slug: 'p', title: 'P' },
  language: 'CPP20',
  status: 'QUEUED',
  verdict: null,
  verdictReason: null,
  timeMs: null,
  memoryKb: null,
  createdAt: '2026-12-24T00:00:00.000Z',
  compileOutput: null,
  rejudgeInProgress: false,
  tests: [],
  ...changes,
});

class FakeStream implements EventStream {
  readyState = 1;
  closed = false;
  listeners = new Map<string, (event: { data?: unknown }) => void>();
  addEventListener(type: string, listener: (event: { data?: unknown }) => void) {
    this.listeners.set(type, listener);
  }
  close() {
    this.closed = true;
  }
  emit(type: string, data?: unknown) {
    this.listeners.get(type)?.({ data: typeof data === 'object' ? JSON.stringify(data) : data });
  }
}

function start(read: () => Promise<SubmissionEvent> = () => Promise.resolve(view())) {
  const streams: FakeStream[] = [];
  const seen = { statuses: [] as string[], problems: [] as (string | null)[], done: 0 };
  const watcher: Watcher = {
    view: (one) => seen.statuses.push(one.status),
    problem: (message) => seen.problems.push(message),
    done: () => (seen.done += 1),
  };
  const stop = watchSubmission(ID, watcher, {
    open: () => {
      const stream = new FakeStream();
      streams.push(stream);
      return stream;
    },
    read,
  });
  const last = () => streams.at(-1) as FakeStream;
  /** What `EventSource` does on an error reply. */
  const refuse = () => {
    last().readyState = 2;
    last().emit('error');
  };
  return { streams, seen, stop, last, refuse };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('watchSubmission', () => {
  it('reports each event and closes on end', () => {
    const { seen, last } = start();
    last().emit('submission', view());
    last().emit('submission', view({ status: 'JUDGING' }));
    last().emit('end', {});
    expect(seen).toMatchObject({ statuses: ['QUEUED', 'JUDGING'], done: 1 });
    expect(last().closed).toBe(true);
  });

  it('ignores an event that does not match the contract', () => {
    const { seen, last } = start();
    last().emit('submission', { status: 'JUDGING' });
    last().emit('submission', 'not json');
    expect(seen.statuses).toEqual([]);
  });

  it('leaves a dropped connection to the browser', () => {
    const { streams, last } = start();
    last().readyState = 0;
    last().emit('error');
    expect(streams).toHaveLength(1);
    expect(last().closed).toBe(false);
  });

  it('reads and reopens after a refusal, waiting longer each time', async () => {
    const { streams, refuse } = start();
    refuse();
    await vi.advanceTimersByTimeAsync(999);
    expect(streams).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(streams).toHaveLength(2);
    refuse();
    await vi.advanceTimersByTimeAsync(1999);
    expect(streams).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(streams).toHaveLength(3);
  });

  it('waits as long as a rate limit asks', async () => {
    const { streams, refuse } = start(() =>
      Promise.reject(new ApiRequestError('RATE_LIMITED', 'x', { retryAfterSeconds: 30 })),
    );
    refuse();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(streams).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(streams).toHaveLength(2);
  });

  it('finishes when the result turns out to be final', async () => {
    const { streams, seen, refuse } = start(() => Promise.resolve(view({ status: 'COMPLETED' })));
    refuse();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(streams).toHaveLength(1);
    expect(seen.done).toBe(1);
  });

  it('gives up when the session has ended', async () => {
    const { streams, seen, refuse } = start(() =>
      Promise.reject(new ApiRequestError('UNAUTHENTICATED', 'x')),
    );
    refuse();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(streams).toHaveLength(1);
    expect(seen.problems.at(-1)).toContain('Log in again');
  });

  it('does nothing more once stopped', async () => {
    const { streams, seen, stop, last, refuse } = start();
    refuse();
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    last().emit('submission', view());
    expect(streams).toHaveLength(1);
    expect(seen.statuses).toEqual([]);
  });
});
