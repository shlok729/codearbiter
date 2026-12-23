import { hashPassword, isUniqueViolation, verifyPassword } from '@codearbiter/database';
import { LoginRequest, RegisterRequest, UserResponse } from '@codearbiter/shared';
import type { Request, Response } from 'express';
import { clearSessionCookie, readSessionToken, setSessionCookie } from '../cookies.ts';
import type { Services } from '../dependencies.ts';
import { AppError, parse } from '../errors.ts';
import { currentUser, send, type Route } from '../http.ts';
import {
  createSession,
  deleteSession,
  USER_FIELDS,
  type SessionUser,
} from '../services/sessions.ts';

const BODY_LIMIT = 4 * 1024;

const view = ({ createdAt, ...user }: SessionUser) => ({
  user: { ...user, createdAt: createdAt.toISOString() },
});

export function authRoutes({ db, config, limit }: Services): Route[] {
  /** Replaces whatever session the browser had with a new one. */
  async function signIn(req: Request, res: Response, userId: string): Promise<void> {
    const previous = readSessionToken(req);
    if (previous) await deleteSession(db, previous);
    const token = await createSession(db, userId, config.SESSION_TTL_HOURS * 3_600_000);
    setSessionCookie(res, config, token);
  }

  const accountKey = (req: Request, email: string) => `${req.ip ?? ''}|${email}`;

  return [
    {
      method: 'post',
      path: '/api/v1/auth/register',
      access: 'public',
      limit: 'authIp',
      bodyLimit: BODY_LIMIT,
      handle: async (req, res) => {
        if (!config.REGISTRATION_ENABLED) {
          throw new AppError('REGISTRATION_DISABLED', 'Registration is closed');
        }
        const { username, email, password } = parse(RegisterRequest, req.body);
        await limit('authAccount', accountKey(req, email));
        let user: SessionUser;
        try {
          // The role is never taken from the request.
          user = await db.user.create({
            data: { username, email, passwordHash: await hashPassword(password) },
            select: USER_FIELDS,
          });
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          throw new AppError('CONFLICT', 'That username or email is already taken');
        }
        await signIn(req, res, user.id);
        send(res, 201, UserResponse, view(user));
      },
    },
    {
      method: 'post',
      path: '/api/v1/auth/login',
      access: 'public',
      limit: 'authIp',
      bodyLimit: BODY_LIMIT,
      handle: async (req, res) => {
        const { email, password } = parse(LoginRequest, req.body);
        await limit('authAccount', accountKey(req, email));
        const found = await db.user.findUnique({
          where: { email },
          select: { ...USER_FIELDS, passwordHash: true },
        });
        const matches = await verifyPassword(found?.passwordHash ?? null, password);
        if (!found || !matches) {
          throw new AppError('INVALID_CREDENTIALS', 'Wrong email or password');
        }
        const { id, username, role, createdAt } = found;
        const user = { id, username, role, createdAt, email: found.email };
        await signIn(req, res, id);
        send(res, 200, UserResponse, view(user));
      },
    },
    {
      method: 'post',
      path: '/api/v1/auth/logout',
      access: 'user',
      handle: async (req, res) => {
        const token = readSessionToken(req);
        if (token) await deleteSession(db, token);
        clearSessionCookie(res, config);
        res.status(204).end();
      },
    },
    {
      method: 'get',
      path: '/api/v1/auth/me',
      access: 'user',
      handle: (_req, res) => {
        send(res, 200, UserResponse, view(currentUser(res)));
        return Promise.resolve();
      },
    },
  ];
}
