import { describe, expect, it } from 'vitest';
import { decodeCursor, encodeCursor, toPage } from '../../src/pagination.ts';

const row = (n: number) => ({
  id: `00000000-0000-4000-8000-00000000000${n}`,
  createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, n, 123)),
});

describe('pagination', () => {
  it('round trips a cursor to the millisecond', () => {
    expect(decodeCursor(encodeCursor(row(1)))).toEqual(row(1));
  });

  it.each(['', 'junk', Buffer.from('["x","y"]').toString('base64url')])('rejects %j', (cursor) => {
    expect(() => decodeCursor(cursor)).toThrow('cursor');
  });

  it('gives a cursor only when more rows exist', () => {
    const id = (r: { id: string }) => r.id;
    expect(toPage([row(1), row(2)], 2, id).nextCursor).toBeNull();
    const more = toPage([row(1), row(2), row(3)], 2, id);
    expect(more.items).toEqual([row(1).id, row(2).id]);
    expect(decodeCursor(more.nextCursor ?? '')).toEqual(row(2));
  });
});
