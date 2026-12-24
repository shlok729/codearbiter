import { createServer, type IncomingHttpHeaders } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { forward, requestHeaders, responseHeaders, targetUrl } from '../src/lib/proxy';

const API = 'http://api.internal:4000';

describe('targetUrl', () => {
  it('keeps the path and query', () => {
    expect(targetUrl(API, '/api/v1/problems', '?limit=2')?.href).toBe(`${API}/api/v1/problems?limit=2`);
  });

  it.each(['/api/v1/../../readyz', '/api/v1/%2e%2e/%2E%2E/healthz', '/api/v1', '/healthz', '/api/v2/x'])(
    'refuses %s',
    (path) => {
      expect(targetUrl(API, path, '')).toBeNull();
    },
  );

  it('cannot be pointed at another host', () => {
    expect(targetUrl(API, '//evil.test/api/v1/x', '')).toBeNull();
    expect(targetUrl(API, '/api/v1//evil.test', '')?.host).toBe('api.internal:4000');
  });
});

describe('headers', () => {
  it('forwards only what the API needs', () => {
    const headers = requestHeaders(
      new Headers({ cookie: 'a=1', origin: 'http://site', 'x-forwarded-for': '1.2.3.4', authorization: 'x' }),
    );
    expect([...headers.keys()].sort()).toEqual(['accept-encoding', 'cookie', 'origin']);
  });

  it('does not invent an Origin', () => {
    expect(requestHeaders(new Headers()).has('origin')).toBe(false);
  });

  it('keeps each cookie in a header of its own', () => {
    const upstream = new Headers([
      ['set-cookie', 'a=1; Expires=Thu, 31 Dec 2026 00:00:00 GMT'],
      ['set-cookie', 'b=2'],
      ['server', 'secret'],
    ]);
    const headers = responseHeaders(upstream);
    expect(headers.getSetCookie()).toHaveLength(2);
    expect(headers.has('server')).toBe(false);
  });
});

describe('forward', () => {
  let api = '';
  let received: { method?: string | undefined; headers: IncomingHttpHeaders; body: string };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: Buffer) => (body += chunk.toString()));
    req.on('end', () => {
      received = { method: req.method, headers: req.headers, body };
      res.writeHead(429, { 'content-type': 'application/json', 'retry-after': '7' }).end('{}');
    });
  });

  beforeAll(async () => {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (address === null || typeof address === 'string') throw new Error('no port');
    api = `http://127.0.0.1:${address.port}`;
  });
  afterAll(() => {
    server.close();
  });

  it('passes the request and the reply through', async () => {
    const response = await forward(
      new Request('http://web/api/v1/submissions', {
        method: 'POST',
        headers: { 'idempotency-key': 'k', origin: 'http://web' },
        body: '{"a":1}',
      }),
      api,
    );
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('7');
    expect(received).toMatchObject({ method: 'POST', body: '{"a":1}' });
    expect(received.headers).toMatchObject({ 'idempotency-key': 'k', origin: 'http://web' });
  });

  it('answers in the API error format when the API is down', async () => {
    const response = await forward(new Request('http://web/api/v1/problems'), 'http://127.0.0.1:1');
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: { code: 'SERVICE_UNAVAILABLE' } });
  });
});
