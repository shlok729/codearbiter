import { createDatabase } from '@codearbiter/database';
import { createApp } from './app.ts';
import { loadConfig } from './config.ts';
import { createLogger } from './logger.ts';
import { createRedis } from './redis.ts';

const config = loadConfig(process.env);
const logger = createLogger(config.LOG_LEVEL);
const db = createDatabase({ url: config.DATABASE_URL });
const redis = config.REDIS_URL ? createRedis(config.REDIS_URL, logger) : null;

const server = createApp({ config, db, redis, logger }).listen(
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
    server.close(() => {
      redis?.disconnect();
      void db.$disconnect();
    });
  });
}
