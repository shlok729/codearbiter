import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { PublisherHeartbeat, WorkerHeartbeat } from '@codearbiter/shared';
import type { Redis } from 'ioredis';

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
 * `GET /healthz` for a process supervisor on this host. Resolves once the port
 * is open, and rejects if it is taken, so call it before taking any work.
 */
export async function serveHealth(port: number, describe: () => object): Promise<Server> {
  const server = createServer((req, res) => {
    const found = req.url === '/healthz';
    res.writeHead(found ? 200 : 404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(found ? describe() : {}));
  }).listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
