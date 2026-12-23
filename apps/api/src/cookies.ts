import { parseCookie } from 'cookie';
import type { CookieOptions, Request, Response } from 'express';
import type { Config } from './config.ts';

export const SESSION_COOKIE = 'codearbiter_session';

export function readSessionToken(req: Request): string | undefined {
  return parseCookie(req.headers.cookie ?? '')[SESSION_COOKIE];
}

function options(config: Config): CookieOptions {
  return { httpOnly: true, sameSite: 'lax', secure: config.COOKIE_SECURE, path: '/' };
}

export function setSessionCookie(res: Response, config: Config, token: string): void {
  const maxAge = config.SESSION_TTL_HOURS * 3_600_000;
  res.cookie(SESSION_COOKIE, token, { ...options(config), maxAge });
}

export function clearSessionCookie(res: Response, config: Config): void {
  res.clearCookie(SESSION_COOKIE, options(config));
}
