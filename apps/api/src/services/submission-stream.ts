import { SubmissionEvent } from '@codearbiter/shared';
import type { Response } from 'express';
import type { Logger } from 'pino';
import type { Config } from '../config.ts';
import { notFound } from '../errors.ts';

export interface StreamOptions {
  /** Reads the current state from PostgreSQL. Null if there is no such submission. */
  read: () => Promise<SubmissionEvent | null>;
  subscribe: (listener: () => void) => () => void;
  closing: AbortSignal;
  config: Pick<Config, 'SSE_POLL_INTERVAL_MS' | 'SSE_KEEPALIVE_MS' | 'SSE_MAX_DURATION_MS'>;
  logger: Logger;
}

/** A finished run is not final while a rejudge may still replace it. */
const isFinal = (view: SubmissionEvent) => view.status === 'COMPLETED' && !view.rejudgeInProgress;

/**
 * Sends the current state, then every change, until the state is final or the
 * client leaves. Hints and the timer only prompt another read, so what is sent
 * always comes from PostgreSQL.
 */
export async function streamSubmission(res: Response, options: StreamOptions): Promise<void> {
  const { read, closing, config, logger } = options;
  const pending = { changed: false, wake: () => {} };
  const notify = () => {
    pending.changed = true;
    pending.wake();
  };
  const stop = () => {
    if (res.headersSent) res.end();
    notify();
  };
  const ended = () => res.destroyed || res.writableEnded;

  // Subscribed before the first read, so no change can fall between the two.
  const unsubscribe = options.subscribe(notify);
  res.on('close', notify);
  closing.addEventListener('abort', stop);
  const poll = setInterval(notify, config.SSE_POLL_INTERVAL_MS);
  const keepalive = setInterval(() => {
    if (res.headersSent && !ended()) res.write(': keepalive\n\n');
  }, config.SSE_KEEPALIVE_MS);
  const limit = setTimeout(stop, config.SSE_MAX_DURATION_MS);

  let sent = '';
  try {
    while (!ended()) {
      pending.changed = false;
      let view: SubmissionEvent | null = null;
      try {
        view = await read();
        if (!view && !res.headersSent) throw notFound();
      } catch (error) {
        // Before the first event this becomes an ordinary error response.
        if (!res.headersSent) throw error;
        logger.warn({ err: error }, 'cannot read the submission, trying again');
      }
      if (ended()) return;
      if (view) {
        const data = JSON.stringify(SubmissionEvent.parse(view));
        if (!res.headersSent) {
          res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            // Proxies must not compress or buffer the stream.
            'Cache-Control': 'no-cache, no-transform',
            'X-Accel-Buffering': 'no',
          });
        }
        if (data !== sent) res.write(`event: submission\ndata: ${data}\n\n`);
        sent = data;
        if (isFinal(view)) {
          res.end('event: end\ndata: {}\n\n');
          return;
        }
        if (closing.aborted) {
          res.end();
          return;
        }
      }
      await new Promise<void>((resolve) => {
        pending.wake = resolve;
        if (pending.changed) resolve(); // Notified during the read.
      });
    }
  } finally {
    unsubscribe();
    res.off('close', notify);
    closing.removeEventListener('abort', stop);
    clearInterval(poll);
    clearInterval(keepalive);
    clearTimeout(limit);
  }
}
