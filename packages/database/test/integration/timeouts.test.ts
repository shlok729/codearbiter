import { describe, expect, it } from 'vitest';
import { createDatabase, isDatabaseUnavailable, sqlState } from '../../src/index.ts';
import { makeUser, useDatabase } from './support.ts';

const database = useDatabase();

describe('time limits', () => {
  it('stop a slow statement, roll back its transaction and leave the connection usable', async () => {
    const db = createDatabase({
      url: database.url(),
      maxConnections: 1,
      statementTimeoutMs: 300,
      queryTimeoutMs: 5000,
    });
    try {
      const before = await db.user.count();
      const started = Date.now();
      const error: unknown = await db
        .$transaction(async (tx) => {
          await tx.user.create({
            data: { username: 'slow', email: 'slow@example.test', passwordHash: 'unused' },
          });
          await tx.$queryRaw`SELECT 1 FROM pg_sleep(5)`;
        })
        .catch((failure: unknown) => failure);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(sqlState(error)).toBe('57014');
      expect(isDatabaseUnavailable(error)).toBe(true);
      expect(await db.user.count()).toBe(before);
    } finally {
      await db.$disconnect();
    }
  });

  it('are off unless asked for, because workers read and write large tests', async () => {
    const db = database.db();
    const [row] = await db.$queryRaw<{ limit: string }[]>`
      SELECT current_setting('statement_timeout') AS "limit"`;
    expect(row?.limit).toBe('0');
  });

  it('are not mistaken for ordinary errors', async () => {
    const { email } = await makeUser(database.db());
    const duplicate: unknown = await database
      .db()
      .user.create({ data: { username: 'other', email, passwordHash: 'unused' } })
      .catch((failure: unknown) => failure);
    expect(isDatabaseUnavailable(duplicate)).toBe(false);
  });
});
