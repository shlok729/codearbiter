import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes } from '../../src/app.ts';
import { describeError } from '@codearbiter/database';
import { PASSWORD, signUp, startApi, type Api } from '../support/api.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi();
});
afterAll(() => api.close());

const credentials = () => {
  const username = `u${randomUUID().slice(0, 12)}`;
  return { username, email: `${username}@example.test`, password: PASSWORD };
};

const token = (cookie: string | undefined) => cookie?.split('=')[1] ?? '';
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('registration', () => {
  it('creates a user, not an admin, and sets a protected cookie', async () => {
    const client = api.client();
    const body = credentials();
    const reply = await client.post('/api/v1/auth/register', { body });

    expect(reply.status).toBe(201);
    expect(reply.body.user).toMatchObject({ username: body.username, role: 'USER' });
    const [cookie] = reply.headers.getSetCookie();
    expect(cookie).toMatch(/^codearbiter_session=[\w-]{43};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Secure');
    expect(reply.text).not.toContain(token(client.cookie));
    expect(reply.text).not.toContain(PASSWORD);
    expect(reply.text).not.toContain('argon2');
  });

  it('stores an argon2id hash and only a hash of the session token', async () => {
    const account = await signUp(api);
    const user = await api.db.user.findUniqueOrThrow({
      where: { id: account.userId },
      include: { sessions: true },
    });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.sessions.map((s) => s.tokenHash)).toEqual([sha256(token(account.cookie))]);
  });

  it('marks the cookie Secure unless configured otherwise', async () => {
    const secure = await startApi({ COOKIE_SECURE: '' });
    const reply = await secure.client().post('/api/v1/auth/register', { body: credentials() });
    expect(reply.headers.getSetCookie()[0]).toContain('Secure');
    await secure.close();
  });

  it('is closed by default', async () => {
    const closed = await startApi({ REGISTRATION_ENABLED: '' });
    const reply = await closed.client().post('/api/v1/auth/register', { body: credentials() });
    expect([reply.status, reply.body.error.code]).toEqual([403, 'REGISTRATION_DISABLED']);
    expect(await closed.db.user.count()).toBe(0);
    await closed.close();
  });

  it('accepts no role and no duplicate name or email, whatever the case', async () => {
    const body = credentials();
    const client = api.client();
    const role = await client.post('/api/v1/auth/register', { body: { ...body, role: 'ADMIN' } });
    expect(role.status).toBe(400);
    expect((await client.post('/api/v1/auth/register', { body })).status).toBe(201);

    for (const change of [
      { email: body.email.toUpperCase(), username: `${body.username}x`.slice(0, 30) },
      { email: `other-${body.email}`, username: body.username.toUpperCase() },
    ]) {
      const reply = await api.client().post('/api/v1/auth/register', {
        body: { ...body, ...change },
      });
      expect([reply.status, reply.body.error.code]).toEqual([409, 'CONFLICT']);
    }
  });
});

describe('login and sessions', () => {
  it('answers the same way for a wrong password and an unknown email', async () => {
    const account = await signUp(api);
    const attempt = async (email: string) => {
      const reply = await api.client().post('/api/v1/auth/login', {
        body: { email, password: 'not the password' },
      });
      const { requestId, ...error } = reply.body.error;
      expect(requestId).toBeTruthy();
      expect(reply.headers.getSetCookie()).toEqual([]);
      return [reply.status, error];
    };
    const wrong = await attempt(account.email);
    expect(wrong).toEqual(await attempt('nobody@example.test'));
    expect(wrong[0]).toBe(401);
  });

  it('issues a new token and ends the one it replaces', async () => {
    const account = await signUp(api);
    const old = account.cookie;
    const reply = await account.post('/api/v1/auth/login', {
      body: { email: account.email.toUpperCase(), password: PASSWORD },
    });
    expect(reply.status).toBe(200);
    expect(account.cookie).not.toBe(old);
    expect((await account.get('/api/v1/auth/me')).body.user.id).toBe(account.userId);

    const stale = api.client();
    stale.cookie = old;
    expect((await stale.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('rejects a missing, forged or expired session', async () => {
    const client = api.client();
    expect((await client.get('/api/v1/auth/me')).status).toBe(401);
    client.cookie = 'codearbiter_session=forged';
    expect((await client.get('/api/v1/auth/me')).status).toBe(401);

    const account = await signUp(api);
    await api.db.session.updateMany({
      where: { userId: account.userId },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    expect((await account.get('/api/v1/auth/me')).status).toBe(401);
  });

  it('invalidates the session on logout, even if the cookie is replayed', async () => {
    const account = await signUp(api);
    const cookie = account.cookie;
    const reply = await account.post('/api/v1/auth/logout');
    expect(reply.status).toBe(204);
    expect(account.cookie).toBeUndefined();

    const replay = api.client();
    replay.cookie = cookie;
    expect((await replay.get('/api/v1/auth/me')).status).toBe(401);
    expect(await api.db.session.count({ where: { userId: account.userId } })).toBe(0);
  });
});

describe('cross-site requests', () => {
  it('are refused by every mutating route before anything happens', async () => {
    const admin = await signUp(api, 'ADMIN');
    const mutations = routes({} as never).filter((route) => route.method !== 'get');
    expect(mutations.length).toBeGreaterThan(8);
    const before = await api.db.user.count();

    for (const origin of [null, 'http://evil.example', 'null', 'http://localhost:3001']) {
      for (const route of mutations) {
        const path = route.path.replace(':id', randomUUID());
        const reply = await admin.request(route.method.toUpperCase(), path, {
          origin,
          body: credentials(),
        });
        expect([path, reply.status, reply.body.error.code]).toEqual([
          path,
          403,
          'ORIGIN_REJECTED',
        ]);
      }
    }
    expect(await api.db.user.count()).toBe(before);
    // The session survived the forged logout attempts.
    expect((await admin.get('/api/v1/auth/me')).status).toBe(200);
  });
});

describe('malformed requests', () => {
  it('get a structured error without echoing the input', async () => {
    const client = api.client();
    const broken = await client.post('/api/v1/auth/login', { rawBody: '{"password":"hunter2' });
    expect([broken.status, broken.body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
    expect(broken.text).not.toContain('hunter2');

    const large = await client.post('/api/v1/auth/login', {
      rawBody: JSON.stringify({ email: 'a'.repeat(10_000) }),
    });
    expect([large.status, large.body.error.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);

    const form = await client.post('/api/v1/auth/login', {
      rawBody: 'email=a',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    expect(form.status).toBe(400);

    const missing = await client.get('/api/v1/nothing');
    expect([missing.status, missing.body.error.code]).toEqual([404, 'NOT_FOUND']);
    expect(missing.headers.get('x-request-id')).toBe(missing.body.error.requestId);
    expect(missing.headers.get('x-powered-by')).toBeNull();
  });
});

describe('logs', () => {
  it('hold no passwords, tokens or cookies', async () => {
    const account = await signUp(api);
    await account.get('/api/v1/auth/me?secret=query-marker');
    const output = api.logs.join('');
    expect(output).toContain('/api/v1/auth/register');
    expect(output).not.toContain(PASSWORD);
    expect(output).not.toContain(token(account.cookie));
    expect(output).not.toContain('codearbiter_session');
    expect(output).not.toContain('query-marker');
    expect(output).not.toContain('argon2');
  });

  it('omit the row that a database error quotes', async () => {
    const error = await api.db.user
      .create({
        data: { username: 'x', email: 'Upper@example.test', passwordHash: 'SECRET-HASH' },
      })
      .catch((reason: unknown) => reason);
    // Guards the premise: the raw error does carry the value.
    expect(JSON.stringify((error as { meta: unknown }).meta)).toContain('SECRET-HASH');
    expect(JSON.stringify(describeError(error))).not.toContain('SECRET-HASH');
    expect(describeError(error)).toMatchObject({ sqlState: '23514' });
  });
});
