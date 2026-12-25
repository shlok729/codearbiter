import { createDatabase } from '@codearbiter/database';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createLogger } from './logger.ts';
import { createMetrics, serveMetrics } from './metrics.ts';
import { createRedis } from './redis.ts';
import { createSubmissionUpdates } from './updates.ts';

const config = loadConfig(process.env);
const logger = createLogger(config.LOG_LEVEL);
const db = createDatabase({
  url: config.DATABASE_URL,
  statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
  queryTimeoutMs: config.DB_QUERY_TIMEOUT_MS,
});
const redis = config.REDIS_URL ? createRedis(config.REDIS_URL, logger) : null;

const updates = createSubmissionUpdates(config.REDIS_URL, logger);

const metrics = createMetrics();
const metricsServer =
  config.METRICS_PORT === undefined
    ? null
    : await serveMetrics(config.METRICS_PORT, config.METRICS_HOST, metrics.registry);

const server = createApp({ config, db, redis, logger, updates, metrics }).listen(
  config.API_PORT,
  config.API_HOST,
  (error) => {
    if (error) {
      logger.fatal({ err: error }, 'cannot listen');
      process.exit(1);
    }
    logger.info({ host: config.API_HOST, port: config.API_PORT }, 'API listening');
  },
);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    logger.info({ signal }, 'shutting down');
    updates.close(); // Ends open event streams, which would keep the server running.
    metricsServer?.close();
    server.close(() => {
      redis?.disconnect();
      void db.$disconnect();
    });
  });
}
