import { Prisma } from './generated/prisma/client.ts';

/** SQLSTATE raised by the triggers when something published would change. */
export const VERSION_IMMUTABLE_STATE = 'CA001';

interface DriverCause {
  driverAdapterError?: { cause?: { originalCode?: unknown; kind?: unknown } };
}

/** The PostgreSQL SQLSTATE behind a Prisma error, if there is one. */
export function sqlState(error: unknown): string | undefined {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError)) return undefined;
  const code = (error.meta as DriverCause | undefined)?.driverAdapterError?.cause?.originalCode;
  return typeof code === 'string' ? code : undefined;
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

// Raised by the driver itself. They have no code, and Prisma passes them on as they are.
const DRIVER_TIMEOUTS = new Set([
  'Query read timeout',
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
]);

/** True if the database could not be reached, dropped the connection or took too long. */
export function isDatabaseUnavailable(error: unknown): boolean {
  if (error instanceof Error && DRIVER_TIMEOUTS.has(error.message)) return true;
  if (error instanceof Prisma.PrismaClientInitializationError) return true;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    // Connection, timeout and pool codes, then server shutdown states.
    if (['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028', 'P2037'].includes(error.code)) {
      return true;
    }
    const state = sqlState(error);
    // 57014 is a statement that reached its time limit.
    return state !== undefined && /^(08|53|57P|57014)/.test(state);
  }
  return false;
}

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
