import { describeError } from '@codearbiter/database';
import { pino, type Logger } from 'pino';

export type { Logger } from 'pino';

/** `process` names the worker or publisher on every line. */
export function createLogger(level: string, process: string): Logger {
  return pino({ level, base: { process }, serializers: { err: describeError } });
}
