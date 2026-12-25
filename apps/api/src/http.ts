import type { Request, Response } from 'express';
import type { z } from 'zod';
import type { SessionUser } from './services/sessions.ts';

export interface Route {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  /**
   * Who may call it. An `optional` route is public, but knows who is signed in.
   */
  access: 'public' | 'optional' | 'user' | 'admin';
  /** Rate limit applied before the body is read. */
  limit?: 'authIp' | 'submissions';
  /** Largest JSON body in bytes. A route without it does not read a body. */
  bodyLimit?: number;
  /** Answers with an event stream. */
  stream?: boolean;
  handle(req: Request, res: Response): Promise<void>;
}

/**
 * Sends a response that matches its contract exactly. An unexpected field is a
 * server error, so a query that selects too much cannot leak it.
 */
export function send<Schema extends z.ZodType>(
  res: Response,
  status: number,
  schema: Schema,
  body: z.input<Schema>,
): void {
  res.status(status).json(schema.parse(body));
}

/** The signed-in user of an `optional` route, or undefined for a visitor. */
export function optionalUser(res: Response): SessionUser | undefined {
  return (res.locals as { user?: SessionUser }).user;
}

/** The signed-in user. Only for routes that require one. */
export function currentUser(res: Response): SessionUser {
  const user = (res.locals as { user?: SessionUser }).user;
  if (!user) throw new Error('route has no session');
  return user;
}
