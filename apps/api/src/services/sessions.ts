import { createHash, randomBytes } from 'node:crypto';
import type { Database } from '@codearbiter/database';

export interface SessionUser {
  id: string;
  username: string;
  email: string;
  role: 'USER' | 'ADMIN';
  createdAt: Date;
}

export const USER_FIELDS = {
  id: true,
  username: true,
  email: true,
  role: true,
  createdAt: true,
} as const;

// The token is 256 random bits, so a fast unsalted hash is enough.
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export async function createSession(db: Database, userId: string, ttlMs: number): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await db.session.deleteMany({ where: { userId, expiresAt: { lte: new Date() } } });
  await db.session.create({
    data: { userId, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + ttlMs) },
  });
  return token;
}

export async function findSessionUser(db: Database, token: string): Promise<SessionUser | null> {
  const session = await db.session.findFirst({
    where: { tokenHash: hashToken(token), expiresAt: { gt: new Date() } },
    select: { user: { select: USER_FIELDS } },
  });
  return session?.user ?? null;
}

export async function deleteSession(db: Database, token: string): Promise<void> {
  await db.session.deleteMany({ where: { tokenHash: hashToken(token) } });
}
