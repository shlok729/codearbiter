import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { RequestHandler } from 'express';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from '@prometheus-io/client';
import { ErrorCode } from '@codearbiter/shared';

export type Metrics = ReturnType<typeof createMetrics>;

/** Labels hold only fixed names, never an address, ID or path that a client chose. */
export function createMetrics() {
  const registry = new Registry();
  const registers = [registry];
  collectDefaultMetrics({ register: registry });
  const errors = new Counter({
    name: 'codearbiter_http_errors_total',
    help: 'Error answers by API error code.',
    labelNames: ['code'],
    registers,
  });
  const rateLimited = new Counter({
    name: 'codearbiter_rate_limited_total',
    help: 'Requests refused by each rate limit.',
    labelNames: ['limit'],
    registers,
  });
  // Prometheus sees no increase in a series that first appears as 1.
  for (const code of ErrorCode.options) errors.inc({ code }, 0);
  for (const limit of ['authIp', 'authAccount', 'submissions']) rateLimited.inc({ limit }, 0);
  return {
    registry,
    errors,
    rateLimited,
    requests: new Histogram({
      name: 'codearbiter_http_request_duration_seconds',
      help: 'Time to answer a request, by route pattern. Event streams are not included.',
      labelNames: ['method', 'route', 'status'],
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 20],
      registers,
    }),
    eventStreams: new Gauge({
      name: 'codearbiter_event_streams',
      help: 'Open submission event streams.',
      registers,
    }),
  };
}

/** What a route handler leaves for the measurement below. */
export interface MeasuredLocals {
  route?: { method: string; path: string; stream?: boolean };
}

export function measureRequests({ requests }: Metrics): RequestHandler {
  return (_req, res, next) => {
    const stop = requests.startTimer();
    res.once('close', () => {
      const { route } = res.locals as MeasuredLocals;
      // A stream lasts as long as judging does, which says nothing about the API.
      if (route?.stream && res.statusCode === 200) return;
      stop({
        method: route?.method ?? 'other',
        route: route?.path ?? 'unmatched',
        status: res.statusCode,
      });
    });
    next();
  };
}

/** Resolves once the port is open, and rejects if it is taken. */
export async function serveMetrics(port: number, host: string, registry: Registry): Promise<Server> {
  const server = createServer((req, res) => {
    if (req.url !== '/metrics') {
      res.writeHead(404).end();
      return;
    }
    registry.metrics().then(
      (text) => res.writeHead(200, { 'Content-Type': registry.contentType }).end(text),
      () => res.writeHead(500).end(),
    );
  }).listen(port, host);
  await once(server, 'listening');
  return server;
}
