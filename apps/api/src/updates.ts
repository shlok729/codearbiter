import { SUBMISSION_HINTS, SubmissionHint } from '@codearbiter/shared';
import type { Logger } from 'pino';
import { createRedis } from './redis.ts';

type Listener = () => void;

export interface SubmissionUpdates {
  /** Calls `listener` when a submission may have changed. Returns the unsubscribe function. */
  subscribe(submissionId: string, listener: Listener): () => void;
  /** Aborted when the API shuts down. */
  closing: AbortSignal;
  listenerCount(): number;
  close(): void;
}

/**
 * One Redis subscription shared by every event stream of this process. Hints
 * can be lost, so listeners must also poll.
 */
export function createSubmissionUpdates(
  redisUrl: string | undefined,
  logger: Logger,
): SubmissionUpdates {
  const listeners = new Map<string, Set<Listener>>();
  const closing = new AbortController();
  // A connection that subscribes cannot run other commands.
  const redis = redisUrl === undefined ? null : createRedis(redisUrl, logger);

  redis?.on('ready', () => {
    redis
      .subscribe(SUBMISSION_HINTS)
      .then(() => {
        // Hints sent during the outage are gone, so everyone looks again.
        for (const group of listeners.values()) for (const listener of group) listener();
      })
      .catch((error: unknown) => {
        logger.warn({ err: error }, 'cannot subscribe to hints');
        if (!closing.signal.aborted) redis.disconnect(true);
      });
  });
  redis?.on('message', (_channel: string, message: string) => {
    let submissionId: string;
    try {
      ({ submissionId } = SubmissionHint.parse(JSON.parse(message)));
    } catch {
      logger.warn('malformed hint ignored');
      return;
    }
    for (const listener of listeners.get(submissionId) ?? []) listener();
  });

  return {
    subscribe: (submissionId, listener) => {
      const group = listeners.get(submissionId) ?? new Set();
      listeners.set(submissionId, group.add(listener));
      return () => {
        group.delete(listener);
        if (group.size === 0 && listeners.get(submissionId) === group) {
          listeners.delete(submissionId);
        }
      };
    },
    closing: closing.signal,
    listenerCount: () => [...listeners.values()].reduce((sum, group) => sum + group.size, 0),
    close: () => {
      closing.abort();
      redis?.disconnect();
    },
  };
}
