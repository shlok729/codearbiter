import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes } from '../../src/app.ts';
import {
  PASSWORD,
  publishProblem,
  signUp,
  startApi,
  submit,
  type Account,
  type Api,
  type Client,
  type Problem,
  type Reply,
  type RequestOptions,
} from '../support/api.ts';

// Marker strings stored as hidden test data and hidden program output. None of
// them may appear in any response or log line, for any role.
const HIDDEN = {
  input: `hidden-input-${randomUUID()}`,
  expected: `hidden-expected-${randomUUID()}`,
  stdout: `hidden-stdout-${randomUUID()}`,
};
const SAMPLE_INPUT = `sample-input-${randomUUID()}`;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

/** The marker as text, and in the encodings a serialised buffer would use. */
const forms = (value: string) => [
  value,
  Buffer.from(value).toString('base64'),
  Buffer.from(value).toString('hex'),
  JSON.stringify([...Buffer.from(value)]).slice(1, -1),
];

interface Case {
  /** The route as registered, which the coverage check compares. */
  route: string;
  path: () => string;
  options?: () => RequestOptions;
  /** Uses a new client, so that signing in does not change the role under test. */
  newClient?: true;
}

let api: Api;
let admin: Account;
let owner: Account;
let other: Account;
let problem: Problem;
let submissionId: string;
let draftId: string;
let draftTestId: string;
let freshTestId: string;
let batchId: string;

beforeAll(async () => {
  api = await startApi();
  admin = await signUp(api, 'ADMIN');
  owner = await signUp(api);
  other = await signUp(api);
  const tests = [
    { isSample: true, input: SAMPLE_INPUT, expectedOutput: 'sample' },
    { isSample: false, input: HIDDEN.input, expectedOutput: HIDDEN.expected },
  ];
  problem = await publishProblem(admin, tests);

  submissionId = (await submit(owner, problem.id)).body.submissionId;
  const run = await api.db.judgeRun.findFirstOrThrow({ where: { submissionId } });
  await api.db.judgeRun.update({
    where: { id: run.id },
    data: { status: 'COMPLETED', verdict: 'WA' },
  });
  for (const test of await api.db.testCase.findMany({
    where: { problemVersionId: problem.versionId },
  })) {
    await api.db.submissionTestResult.create({
      data: {
        judgeRunId: run.id,
        testCaseId: test.id,
        outcome: 'WA',
        stdoutExcerpt: Buffer.from(test.isSample ? 'shown' : HIDDEN.stdout),
      },
    });
  }

  const batch = await api.db.rejudgeBatch.create({
    data: { problemId: problem.id, targetVersionId: problem.versionId, requestedBy: admin.userId },
  });
  batchId = batch.id;

  const draft = await admin.post(`/api/v1/admin/problems/${problem.id}/versions`);
  draftId = draft.body.id;
  draftTestId = draft.body.testCases[1].id;
  const fresh = await admin.post(`/api/v1/admin/versions/${draftId}/test-cases`, {
    body: tests[1],
  });
  freshTestId = fresh.body.id;
});
afterAll(() => api.close());

// Reads first, then changes, with the destructive ones last.
const cases: Case[] = [
  { route: 'get /healthz', path: () => '/healthz' },
  { route: 'get /readyz', path: () => '/readyz' },
  { route: 'get /api/v1/auth/me', path: () => '/api/v1/auth/me' },
  { route: 'get /api/v1/problems', path: () => '/api/v1/problems' },
  { route: 'get /api/v1/problems/:slug', path: () => `/api/v1/problems/${problem.slug}` },
  { route: 'get /api/v1/submissions/:id', path: () => `/api/v1/submissions/${submissionId}` },
  // The run is finished, so the stream ends by itself.
  {
    route: 'get /api/v1/submissions/:id/events',
    path: () => `/api/v1/submissions/${submissionId}/events`,
  },
  { route: 'get /api/v1/me/submissions', path: () => '/api/v1/me/submissions' },
  { route: 'get /api/v1/admin/problems', path: () => '/api/v1/admin/problems' },
  { route: 'get /api/v1/admin/problems/:id', path: () => `/api/v1/admin/problems/${problem.id}` },
  {
    route: 'get /api/v1/admin/versions/:id',
    path: () => `/api/v1/admin/versions/${problem.versionId}`,
  },
  { route: 'get /api/v1/admin/versions/:id', path: () => `/api/v1/admin/versions/${draftId}` },
  { route: 'get /api/v1/admin/rejudges/:id', path: () => `/api/v1/admin/rejudges/${batchId}` },
  { route: 'get /api/v1/admin/status', path: () => '/api/v1/admin/status' },
  {
    route: 'post /api/v1/submissions',
    path: () => '/api/v1/submissions',
    options: () => ({
      headers: { 'Idempotency-Key': randomUUID() },
      body: { problemId: problem.id, language: 'CPP20', sourceCode: 'x' },
    }),
  },
  {
    route: 'post /api/v1/auth/register',
    path: () => '/api/v1/auth/register',
    options: () => {
      const username = `l${randomUUID().slice(0, 12)}`;
      return { body: { username, email: `${username}@example.test`, password: PASSWORD } };
    },
    newClient: true,
  },
  {
    route: 'post /api/v1/auth/login',
    path: () => '/api/v1/auth/login',
    options: () => ({ body: { email: owner.email, password: PASSWORD } }),
    newClient: true,
  },
  {
    route: 'post /api/v1/admin/problems',
    path: () => '/api/v1/admin/problems',
    options: () => ({ body: { slug: `l-${randomUUID().slice(0, 8)}` } }),
  },
  {
    route: 'patch /api/v1/admin/versions/:id',
    path: () => `/api/v1/admin/versions/${draftId}`,
    options: () => ({ body: { title: 'Renamed' } }),
  },
  {
    route: 'post /api/v1/admin/versions/:id/test-cases',
    path: () => `/api/v1/admin/versions/${draftId}/test-cases`,
    options: () => ({ body: { isSample: false, input: 'more', expectedOutput: 'more' } }),
  },
  // Trying to turn a hidden test into a readable one.
  {
    route: 'patch /api/v1/admin/test-cases/:id',
    path: () => `/api/v1/admin/test-cases/${draftTestId}`,
    options: () => ({ body: { isSample: true } }),
  },
  {
    route: 'patch /api/v1/admin/test-cases/:id',
    path: () => `/api/v1/admin/test-cases/${draftTestId}`,
    options: () => ({ body: { isSample: false } }),
  },
  // Errors on a published version must not quote what they protect.
  {
    route: 'patch /api/v1/admin/test-cases/:id',
    path: () => `/api/v1/admin/test-cases/${publishedHiddenTestId}`,
    options: () => ({ body: { input: 'x' } }),
  },
  {
    route: 'delete /api/v1/admin/test-cases/:id',
    path: () => `/api/v1/admin/test-cases/${freshTestId}`,
  },
  {
    route: 'post /api/v1/admin/versions/:id/publish',
    path: () => `/api/v1/admin/versions/${draftId}/publish`,
  },
  {
    route: 'post /api/v1/admin/problems/:id/versions',
    path: () => `/api/v1/admin/problems/${problem.id}/versions`,
  },
  {
    route: 'post /api/v1/admin/problems/:id/rejudge',
    path: () => `/api/v1/admin/problems/${problem.id}/rejudge`,
  },
  {
    route: 'post /api/v1/admin/problems/:id/unpublish',
    path: () => `/api/v1/admin/problems/${problem.id}/unpublish`,
  },
  { route: 'post /api/v1/auth/logout', path: () => '/api/v1/auth/logout' },
];

let publishedHiddenTestId: string;

describe('hidden test data', () => {
  it('has a case for every registered route', () => {
    const registered = routes({} as never).map((route) => `${route.method} ${route.path}`);
    expect([...new Set(cases.map((c) => c.route))].sort()).toEqual(registered.sort());
  });

  it('never appears in any response or log, for any role', async () => {
    publishedHiddenTestId = (
      await api.db.testCase.findFirstOrThrow({
        where: { problemVersionId: problem.versionId, isSample: false },
      })
    ).id;
    const visitor = api.client();
    const roles: [string, Client][] = [
      ['visitor', visitor],
      ['other user', other],
      ['owner', owner],
      ['admin', admin],
    ];
    const markers = Object.values(HIDDEN).flatMap(forms);
    const hashes = [sha256(HIDDEN.input), sha256(HIDDEN.expected)];
    const seen = new Set<string>();
    let sawSample = false;

    for (const [role, client] of roles) {
      for (const { route, path, options, newClient } of cases) {
        const method = route.split(' ')[0]?.toUpperCase() ?? '';
        const caller = newClient ? api.client() : client;
        const reply: Reply = await caller.request(method, path(), options?.() ?? {});
        const everything = reply.text + JSON.stringify([...reply.headers]);
        for (const marker of markers) {
          expect(everything, `${role}: ${route}`).not.toContain(marker);
        }
        if (role !== 'admin') {
          for (const hash of hashes) expect(everything, `${role}: ${route}`).not.toContain(hash);
        }
        expect(reply.status, `${role}: ${route}: ${reply.text}`).toBeLessThan(500);
        if (reply.status < 300) seen.add(route);
        sawSample ||= everything.includes(SAMPLE_INPUT);
      }
    }

    // The search would pass trivially if requests failed or bodies were empty.
    expect(sawSample).toBe(true);
    expect([...seen].sort()).toEqual([...new Set(cases.map((c) => c.route))].sort());
    const logs = api.logs.join('');
    for (const marker of markers) expect(logs).not.toContain(marker);
  });
});
