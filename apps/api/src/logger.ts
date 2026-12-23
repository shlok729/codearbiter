import { Prisma, sqlState } from '@codearbiter/database';
import { pino, type DestinationStream, type Logger } from 'pino';

/**
 * Database error messages and details can quote whole rows, including password
 * hashes, source code and test data. Only their codes are logged.
 */
export function describeError(error: unknown) {
  if (!(error instanceof Error)) return { name: typeof error };
  const fromDatabase =
    error.constructor.name.startsWith('PrismaClient') || error.name === 'DriverAdapterError';
  return {
    name: error.constructor.name,
    code: error instanceof Prisma.PrismaClientKnownRequestError ? error.code : undefined,
    sqlState: sqlState(error),
    message: fromDatabase ? undefined : error.message,
    // Frames only, because the first lines of a stack repeat the message.
    stack: error.stack?.split('\n').filter((line) => line.startsWith('    at ')),
  };
}

export function createLogger(level: string, destination?: DestinationStream): Logger {
  return pino({ level, serializers: { err: describeError } }, destination);
}
