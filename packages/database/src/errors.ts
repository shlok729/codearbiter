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

/** True if the database could not be reached or dropped the connection. */
export function isDatabaseUnavailable(error: unknown): boolean {
  if (error instanceof Prisma.PrismaClientInitializationError) return true;
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    // Connection, timeout and pool codes, then server shutdown states.
    if (['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028', 'P2037'].includes(error.code)) {
      return true;
    }
    const state = sqlState(error);
    return state !== undefined && /^(08|53|57P)/.test(state);
  }
  return false;
}
