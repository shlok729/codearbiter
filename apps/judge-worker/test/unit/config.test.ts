import { describe, expect, it } from 'vitest';
import { loadPublisherConfig, loadWorkerConfig } from '../../src/config.ts';

const BASE = { DATABASE_URL: 'postgresql://u:p@h/db', REDIS_URL: 'redis://:secret@h:6379' };

describe('configuration', () => {
  it('has defaults, with an ID that differs between processes', () => {
    const config = loadWorkerConfig({ ...BASE, WORKER_ID: '', HEALTH_PORT: '' });
    expect(config).toMatchObject({ WORKER_CONCURRENCY: 2, LEASE_MS: 30_000, HEALTH_HOST: '127.0.0.1' });
    expect(config.HEALTH_PORT).toBeUndefined();
    expect(config.WORKER_ID).toMatch(new RegExp(`^[A-Za-z0-9_.-]+-${process.pid}$`));
    expect(loadPublisherConfig(BASE).PUBLISHER_ID).toBe(config.WORKER_ID);
  });

  it.each([
    ['an ID with a space', { WORKER_ID: 'a b' }],
    ['an ID that could change a Docker filter', { WORKER_ID: 'a,b=c' }],
    ['no concurrency', { WORKER_CONCURRENCY: '0' }],
    ['a lease too short to renew', { LEASE_MS: '10' }],
  ])('rejects %s', (_name, env) => {
    expect(() => loadWorkerConfig({ ...BASE, ...env })).toThrow(Object.keys(env)[0]);
  });

  it('does not repeat rejected values, which may be passwords', () => {
    expect(() => loadWorkerConfig({ ...BASE, REDIS_URL: 'http://:secret@h' })).toThrow(
      /^(?!.*secret)[\s\S]*REDIS_URL/,
    );
  });
});
