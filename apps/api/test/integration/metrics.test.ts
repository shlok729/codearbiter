import { randomUUID } from 'node:crypto';
import { freePort } from '@codearbiter/database/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serveMetrics } from '../../src/metrics.ts';
import { PASSWORD, publishProblem, signUp, startApi, submit, type Api } from '../support/api.ts';
import { EventStream } from '../support/events.ts';

let api: Api;
beforeAll(async () => {
  api = await startApi({ RATE_LIMIT_AUTH_ACCOUNT_PER_MINUTE: '2' });
});
afterAll(() => api.close());

const lines = async () => (await api.metrics.registry.metrics()).split('\n');
const value = async (series: string) => {
  const line = (await lines()).find((text) => text.startsWith(`${series} `));
  return line === undefined ? undefined : Number(line.split(' ').at(-1));
};

describe('metrics', () => {
  it('describe requests by route, and never by anything a client chose', async () => {
    const admin = await signUp(api, 'ADMIN');
    const problem = await publishProblem(admin);
    await admin.get(`/api/v1/problems/${problem.slug}`);
    const secret = randomUUID();
    await admin.get(`/api/v1/${secret}?q=${secret}`);
    await admin.get(`/api/v1/submissions/${secret}`);

    const count = 'codearbiter_http_request_duration_seconds_count';
    expect(await value(`${count}{method="get",route="/api/v1/problems/:slug",status="200"}`)).toBe(1);
    expect(await value(`${count}{method="other",route="unmatched",status="404"}`)).toBe(1);
    expect(await value('codearbiter_http_errors_total{code="NOT_FOUND"}')).toBe(2);
    const text = (await lines()).join('\n');
    for (const hidden of [secret, problem.slug, problem.id, admin.email, '127.0.0.1']) {
      expect(text).not.toContain(hidden);
    }
  });

  it('count refusals by limit', async () => {
    expect(await value('codearbiter_rate_limited_total{limit="authIp"}')).toBe(0);
    const body = { email: 'nobody@example.test', password: PASSWORD };
    for (let i = 0; i < 3; i++) await api.client().post('/api/v1/auth/login', { body });
    expect(await value('codearbiter_rate_limited_total{limit="authAccount"}')).toBe(2);
    expect(await value('codearbiter_http_errors_total{code="RATE_LIMITED"}')).toBe(2);
  });

  it('count open event streams, but not their duration', async () => {
    const admin = await signUp(api, 'ADMIN');
    const problem = await publishProblem(admin);
    const { body } = await submit(admin, problem.id);
    const stream = await EventStream.open(admin, body.submissionId as string);
    expect(await value('codearbiter_event_streams')).toBe(1);
    stream.close();
    await expect.poll(() => value('codearbiter_event_streams')).toBe(0);
    expect((await lines()).filter((line) => line.includes('/events'))).toEqual([]);
  });

  it('are served on a port of their own only', async () => {
    expect((await api.client().get('/metrics')).status).toBe(404);
    const port = await freePort();
    const server = await serveMetrics(port, '127.0.0.1', api.metrics.registry);
    const reply = await fetch(`http://127.0.0.1:${port}/metrics`);
    expect(reply.headers.get('content-type')).toContain('text/plain');
    expect(await reply.text()).toContain('codearbiter_event_streams 0');
    expect((await fetch(`http://127.0.0.1:${port}/api/v1/problems`)).status).toBe(404);
    await expect(serveMetrics(port, '127.0.0.1', api.metrics.registry)).rejects.toThrow('EADDRINUSE');
    server.close();
  });
});
