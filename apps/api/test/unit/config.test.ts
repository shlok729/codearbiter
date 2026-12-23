import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/config.ts';

const required = {
  DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
  APP_ORIGIN: 'http://localhost:3000/',
};

describe('configuration', () => {
  it('has safe defaults', () => {
    expect(loadConfig(required)).toMatchObject({
      APP_ORIGIN: 'http://localhost:3000',
      API_HOST: '127.0.0.1',
      COOKIE_SECURE: true,
      REGISTRATION_ENABLED: false,
      TRUSTED_PROXY_HOPS: 0,
    });
    expect(loadConfig(required).REDIS_URL).toBeUndefined();
  });

  it('treats empty variables as unset', () => {
    expect(loadConfig({ ...required, REDIS_URL: '', COOKIE_SECURE: '' })).toMatchObject({
      COOKIE_SECURE: true,
    });
  });

  it('names what is wrong without repeating values', () => {
    const load = () => loadConfig({ DATABASE_URL: 'mysql://secret', COOKIE_SECURE: 'yes' });
    expect(load).toThrow(/DATABASE_URL/);
    expect(load).toThrow(/APP_ORIGIN/);
    expect(load).toThrow(/COOKIE_SECURE/);
    expect(load).not.toThrow(/secret/);
  });
});
