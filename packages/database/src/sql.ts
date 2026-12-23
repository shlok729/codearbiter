import { Prisma } from './generated/prisma/client.ts';

export type Transaction = Prisma.TransactionClient;

/** An interval, for arithmetic on the database clock. */
export const milliseconds = (ms: number) =>
  Prisma.sql`make_interval(secs => ${ms / 1000}::double precision)`;
