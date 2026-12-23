import type { RequestHandler } from 'express';
import { AppError } from '../errors.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** CSRF protection: a browser always sends Origin on a cross-site mutation. */
export function requireOrigin(allowed: string): RequestHandler {
  return (req, _res, next) => {
    if (!SAFE_METHODS.has(req.method) && req.headers.origin !== allowed) {
      throw new AppError('ORIGIN_REJECTED', 'The request origin is not allowed');
    }
    next();
  };
}
