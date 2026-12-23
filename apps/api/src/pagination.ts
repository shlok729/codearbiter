import { z } from 'zod';
import { AppError } from './errors.ts';

const Cursor = z.tuple([z.iso.datetime(), z.uuid()]);

export interface Keyed {
  createdAt: Date;
  id: string;
}

export function encodeCursor({ createdAt, id }: Keyed): string {
  return Buffer.from(JSON.stringify([createdAt.toISOString(), id])).toString('base64url');
}

export function decodeCursor(cursor: string): Keyed {
  try {
    const [createdAt, id] = Cursor.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
    return { createdAt: new Date(createdAt), id };
  } catch {
    throw new AppError('VALIDATION_FAILED', 'The cursor is not valid');
  }
}

/** Query arguments for one page, newest first. */
export function pageArguments(query: { limit: number; cursor?: string | undefined }) {
  const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
  return {
    after: after
      ? {
          OR: [
            { createdAt: { lt: after.createdAt } },
            { createdAt: after.createdAt, id: { lt: after.id } },
          ],
        }
      : {},
    orderBy: [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
    // One extra row shows whether there is another page.
    take: query.limit + 1,
  };
}

export function toPage<Row extends Keyed, Item>(
  rows: Row[],
  limit: number,
  toItem: (row: Row) => Item,
): { items: Item[]; nextCursor: string | null } {
  const shown = rows.slice(0, limit);
  const last = shown.at(-1);
  return {
    items: shown.map(toItem),
    nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
  };
}
