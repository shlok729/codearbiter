import { randomUUID } from 'node:crypto';
import { describeError, isDatabaseUnavailable, sqlState, VERSION_IMMUTABLE_STATE } from '@codearbiter/database';
import { ApiError, ERROR_STATUS } from '@codearbiter/shared';
import express, { type ErrorRequestHandler, type Express, type RequestHandler } from 'express';
import { pinoHttp } from 'pino-http';
import { readSessionToken } from './cookies.ts';
import type { Dependencies, Services } from './dependencies.ts';
import { AppError, notFound } from './errors.ts';
import type { Route } from './http.ts';
import { measureRequests, type Metrics, type MeasuredLocals } from './metrics.ts';
import { requireOrigin } from './middleware/origin.ts';
import { createRateLimits } from './rate-limits.ts';
import { adminRoutes } from './routes/admin.ts';
import { authRoutes } from './routes/auth.ts';
import { healthRoutes } from './routes/health.ts';
import { problemRoutes } from './routes/problems.ts';
import { submissionRoutes } from './routes/submissions.ts';
import { findSessionUser } from './services/sessions.ts';

/** Every route the API serves. The tests check each one for leaks. */
export function routes(services: Services): Route[] {
  return [
    ...healthRoutes(services),
    ...authRoutes(services),
    ...problemRoutes(services),
    ...submissionRoutes(services),
    ...adminRoutes(services),
  ];
}

/**
 * The steps of one route, in order. Access and rate limits are checked before
 * the body is read, so only an admin can make the API read a large one.
 */
function handlers(route: Route, { db, limit }: Services): RequestHandler[] {
  const steps: RequestHandler[] = [
    (_req, res, next) => {
      (res.locals as MeasuredLocals).route = route;
      next();
    },
  ];
  if (route.access !== 'public') {
    steps.push(async (req, res, next) => {
      const token = readSessionToken(req);
      const user = token ? await findSessionUser(db, token) : null;
      // An expired session on an optional route makes a visitor, not an error.
      if (!user && route.access !== 'optional') {
        throw new AppError('UNAUTHENTICATED', 'Sign in first');
      }
      if (route.access === 'admin' && user?.role !== 'ADMIN') {
        throw new AppError('FORBIDDEN', 'Administrators only');
      }
      if (user) res.locals['user'] = user;
      next();
    });
  }
  const limitName = route.limit;
  if (limitName) {
    steps.push(async (req, res, next) => {
      const user = (res.locals as { user?: { id: string } }).user;
      await limit(limitName, user?.id ?? req.ip ?? '');
      next();
    });
  }
  if (route.bodyLimit !== undefined) {
    steps.push(express.json({ limit: route.bodyLimit, inflate: false }));
  }
  steps.push((req, res) => route.handle(req, res));
  return steps;
}

const handleError = ({ errors }: Metrics): ErrorRequestHandler => (error: unknown, req, res, next) => {
  if (res.headersSent) {
    next(error);
    return;
  }
  const appError = toAppError(error);
  errors.inc({ code: appError.code });
  if (appError.code === 'INTERNAL_ERROR' || appError.code === 'SERVICE_UNAVAILABLE') {
    req.log.error({ err: error }, 'request failed');
  }
  if (appError.retryAfterSeconds !== undefined) {
    res.setHeader('Retry-After', String(appError.retryAfterSeconds));
  }
  res.status(ERROR_STATUS[appError.code]).json(
    ApiError.parse({
      error: {
        code: appError.code,
        message: appError.message,
        details: appError.details,
        // Set by genReqId below, always a string.
        requestId: typeof req.id === 'string' ? req.id : '',
      },
    }),
  );
};

function toAppError(error: unknown): AppError {
  if (error instanceof AppError) return error;
  // Errors from the JSON body parser. Their messages can quote the body.
  const { type, status } = (error ?? {}) as { type?: unknown; status?: unknown };
  if (typeof type === 'string' && typeof status === 'number' && status < 500) {
    return status === 413
      ? new AppError('PAYLOAD_TOO_LARGE', 'The request body is too large')
      : new AppError('VALIDATION_FAILED', 'The request body is not valid JSON');
  }
  if (sqlState(error) === VERSION_IMMUTABLE_STATE) {
    return new AppError('VERSION_IMMUTABLE', 'A published version cannot be changed');
  }
  if (isDatabaseUnavailable(error)) {
    return new AppError('SERVICE_UNAVAILABLE', 'The service is temporarily unavailable');
  }
  return new AppError('INTERNAL_ERROR', 'Something went wrong');
}

export function createApp(dependencies: Dependencies): Express {
  const { config, logger, metrics, redis } = dependencies;
  const services: Services = { ...dependencies, limit: createRateLimits(config, redis, metrics) };

  const app = express();
  app.disable('x-powered-by');
  app.disable('etag');
  app.set('trust proxy', config.TRUSTED_PROXY_HOPS);

  app.use(measureRequests(metrics));
  app.use(
    pinoHttp({
      logger,
      genReqId: (_req, res) => {
        const id = randomUUID();
        res.setHeader('X-Request-Id', id);
        return id;
      },
      // Binds the ID to every line of the request, including ones from handlers.
      quietReqLogger: true,
      customAttributeKeys: { reqId: 'requestId' },
      // No headers, cookies, query strings or bodies.
      serializers: {
        req: (req: { method: string; url: string }) => ({
          method: req.method,
          path: req.url.split('?')[0],
        }),
        res: (res: { statusCode: number }) => ({ status: res.statusCode }),
        err: describeError,
      },
      wrapSerializers: false,
    }),
  );
  app.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use('/api', requireOrigin(config.APP_ORIGIN));
  for (const route of routes(services)) {
    app[route.method](route.path, ...handlers(route, services));
  }
  app.use(() => {
    throw notFound();
  });
  app.use(handleError(metrics));
  return app;
}
