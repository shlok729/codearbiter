import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { PublisherHeartbeat, WorkerHeartbeat } from '@codearbiter/shared';
import type { Redis } from 'ioredis';
import type { Registry } from '@prometheus-io/client';

/**
 * Writes this process's heartbeat. It expires by itself after three missed
 * beats, on the Redis clock, so a dead process disappears from the list.
 */
export async function beat(
  redis: Redis,
  key: string,
  heartbeat: WorkerHeartbeat | PublisherHeartbeat,
  intervalMs: number,
): Promise<void> {
  const { id } = heartbeat;
  const replies = await redis
    .multi()
    .hset(key, id, JSON.stringify(heartbeat))
    .hpexpire(key, 3 * intervalMs, 'FIELDS', 1, id)
    .exec();
  for (const [error] of replies ?? []) if (error) throw error;
}

/**
 * `GET /healthz` and `GET /metrics`, for this host or a private network only.
 * Resolves once the port is open, and rejects if it is taken, so call it before
 * taking any work.
 */
export async function serveHealth(
  { HEALTH_PORT: port, HEALTH_HOST: host }: { HEALTH_PORT?: number | undefined; HEALTH_HOST: string },
  describe: () => object,
  metrics: { registry: Registry; refresh?: () => Promise<void> },
): Promise<Server | null> {
  if (port === undefined) return null;
  const { registry } = metrics;
  const server = createServer((req, res) => {
    if (req.url === '/metrics') {
      Promise.resolve(metrics.refresh?.())
        .then(() => registry.metrics())
        .then(
          (text) => res.writeHead(200, { 'Content-Type': registry.contentType }).end(text),
          () => res.writeHead(500).end(),
        );
      return;
    }
    const found = req.url === '/healthz';
    res.writeHead(found ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(found ? describe() : {}));
  }).listen(port, host);
  await once(server, 'listening');
  return server;
}
