// Follows one submission over Server-Sent Events until its result is final.
import { SubmissionEvent, SubmissionView } from '@codearbiter/shared';
import { api, ApiRequestError } from './api';
import { errorMessage } from './messages';

export interface EventStream {
  readonly readyState: number;
  addEventListener(type: string, listener: (event: { data?: unknown }) => void): void;
  close(): void;
}

export interface Watcher {
  view(view: SubmissionEvent): void;
  /** Why updates are not arriving. Null once they are again. */
  problem(message: string | null): void;
  /** The result is final. Nothing more will be reported. */
  done(): void;
}

export interface Transport {
  open(url: string): EventStream;
  read(id: string): Promise<SubmissionEvent>;
}

const browser: Transport = {
  open: (url) => new EventSource(url),
  read: async (id) => {
    const { sourceCode: _, ...event } = await api(SubmissionView, `/submissions/${id}`);
    return event;
  },
};

/** `EventSource.CLOSED`: the browser has given up and will not reconnect. */
const CLOSED = 2;
const MAX_DELAY_MS = 15_000;

export const isFinal = (view: Pick<SubmissionEvent, 'status' | 'rejudgeInProgress'>): boolean =>
  view.status === 'COMPLETED' && !view.rejudgeInProgress;

/** Returns a function that stops watching. */
export function watchSubmission(id: string, watcher: Watcher, transport = browser): () => void {
  let source: EventStream | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let failures = 0;

  const stop = () => {
    stopped = true;
    source?.close();
    clearTimeout(timer);
  };
  const finish = () => {
    stop();
    watcher.done();
  };

  function open(): void {
    source = transport.open(`/api/v1/submissions/${id}/events`);
    source.addEventListener('submission', (event) => {
      const parsed = SubmissionEvent.safeParse(parseJson(event.data));
      if (stopped || !parsed.success) return;
      failures = 0;
      watcher.problem(null);
      watcher.view(parsed.data);
    });
    // The stream must be closed here, or `EventSource` opens it again.
    source.addEventListener('end', () => {
      if (!stopped) finish();
    });
    source.addEventListener('error', () => {
      // A dropped connection is retried by the browser. An error reply is not.
      if (!stopped && source?.readyState === CLOSED) void recover();
    });
  }

  /** The stream was refused and `EventSource` does not say why, so ask. */
  async function recover(): Promise<void> {
    source?.close();
    let delay = Math.min(1000 * 2 ** failures, MAX_DELAY_MS);
    failures += 1;
    try {
      const view = await transport.read(id);
      if (stopped) return;
      watcher.view(view);
      if (isFinal(view)) {
        watcher.problem(null);
        finish();
        return;
      }
      watcher.problem('Live updates are interrupted. Reconnecting…');
    } catch (error) {
      if (stopped) return;
      watcher.problem(errorMessage(error));
      if (error instanceof ApiRequestError) {
        if (error.code === 'NOT_FOUND' || error.code === 'UNAUTHENTICATED') {
          stop();
          return;
        }
        delay = Math.max(delay, (error.retryAfterSeconds ?? 0) * 1000);
      }
    }
    timer = setTimeout(open, delay);
  }

  open();
  return stop;
}

function parseJson(data: unknown): unknown {
  if (typeof data !== 'string') return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}
