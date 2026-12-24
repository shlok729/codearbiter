import { createHash, randomUUID } from 'node:crypto';
import { MAX_TEST_INPUT_BYTES } from '@codearbiter/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes } from '../../src/app.ts';
import { publishProblem, signUp, startApi, type Account, type Api } from '../support/api.ts';

let api: Api;
let admin: Account;
beforeAll(async () => {
  api = await startApi();
  admin = await signUp(api, 'ADMIN');
});
afterAll(() => api.close());

const code = (reply: { status: number; body: { error?: { code: string } } }) => [
  reply.status,
  reply.body.error?.code,
];

async function newDraft(title = 'Title') {
  const reply = await admin.post('/api/v1/admin/problems', {
    body: { slug: `d-${randomUUID().slice(0, 12)}`, title },
  });
  expect(reply.status).toBe(201);
  return { problemId: reply.body.id as string, versionId: reply.body.versions[0].id as string };
}

const addTest = (versionId: string, isSample: boolean, input: string, expectedOutput = 'out') =>
  admin.post(`/api/v1/admin/versions/${versionId}/test-cases`, {
    body: { isSample, input, expectedOutput },
  });

async function testsOf(versionId: string) {
  const reply = await admin.get(`/api/v1/admin/versions/${versionId}`);
  return reply.body.testCases as {
    id: string;
    ordinal: number;
    isSample: boolean;
    input?: string;
    inputSha256: string;
  }[];
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe('the admin role', () => {
  it('guards every admin route against visitors and users', async () => {
    const adminRoutes = routes({} as never).filter((route) => route.access === 'admin');
    expect(adminRoutes).toHaveLength(14);
    expect(routes({} as never).every((r) => r.access === 'admin' || !r.path.includes('/admin'))).toBe(
      true,
    );
    const user = await signUp(api);
    const problem = await publishProblem(admin);
    const before = await api.db.problemVersion.findMany();

    for (const route of adminRoutes) {
      const id = route.path.includes('/versions/') ? problem.versionId : problem.id;
      const path = route.path.replace(':id', id);
      const method = route.method.toUpperCase();
      expect(code(await api.client().request(method, path))).toEqual([401, 'UNAUTHENTICATED']);
      const options = method === 'GET' ? {} : { body: {} };
      expect(code(await user.request(method, path, options))).toEqual([403, 'FORBIDDEN']);
    }
    expect(await api.db.problemVersion.findMany()).toEqual(before);
  });
});

describe('drafting and publishing', () => {
  it('creates an empty draft that cannot be published yet', async () => {
    const { problemId, versionId } = await newDraft('');
    const reply = await admin.post(`/api/v1/admin/versions/${versionId}/publish`);
    expect(code(reply)).toEqual([422, 'VERSION_NOT_PUBLISHABLE']);
    expect(reply.body.error.details.map((d: { path: string }) => d.path)).toEqual([
      'title',
      'statementMd',
      'testCases',
    ]);
    const problem = await admin.get(`/api/v1/admin/problems/${problemId}`);
    expect(problem.body.publishedVersionId).toBeNull();
  });

  it('refuses a taken slug and limits outside the allowed range', async () => {
    const body = { slug: `s-${randomUUID().slice(0, 12)}` };
    expect((await admin.post('/api/v1/admin/problems', { body })).status).toBe(201);
    expect(code(await admin.post('/api/v1/admin/problems', { body }))).toEqual([409, 'CONFLICT']);
    const { versionId } = await newDraft();
    for (const change of [{ timeLimitMs: 1 }, { memoryLimitMb: 100_000 }, {}, { state: 'x' }]) {
      const reply = await admin.patch(`/api/v1/admin/versions/${versionId}`, { body: change });
      expect(code(reply)).toEqual([400, 'VALIDATION_FAILED']);
    }
  });

  it('keeps samples first and ordinals contiguous', async () => {
    const { versionId } = await newDraft();
    for (const [isSample, input] of [
      [false, 'h1'],
      [true, 's1'],
      [false, 'h2'],
      [true, 's2'],
    ] as const) {
      expect((await addTest(versionId, isSample, input)).status).toBe(201);
    }
    const order = async () =>
      (await testsOf(versionId)).map((t) => [t.ordinal, t.isSample, t.inputSha256]);
    expect(await order()).toEqual([
      [1, true, sha256('s1')],
      [2, true, sha256('s2')],
      [3, false, sha256('h1')],
      [4, false, sha256('h2')],
    ]);

    const [first] = await testsOf(versionId);
    expect((await admin.delete(`/api/v1/admin/test-cases/${first?.id}`)).status).toBe(204);
    expect((await testsOf(versionId)).map((t) => t.ordinal)).toEqual([1, 2, 3]);
  });

  it('never returns hidden test data, and will not reveal it by re-flagging', async () => {
    const { versionId } = await newDraft();
    const added = await addTest(versionId, false, 'secret input', 'secret output');
    expect(added.body).toMatchObject({
      isSample: false,
      inputBytes: 12,
      inputSha256: sha256('secret input'),
      expectedOutputSha256: sha256('secret output'),
    });
    const path = `/api/v1/admin/test-cases/${added.body.id}`;
    const replies = [added, await admin.get(`/api/v1/admin/versions/${versionId}`)];

    for (const body of [
      { isSample: true },
      { isSample: true, input: 'new input' },
      { isSample: true, expectedOutput: 'new output' },
    ]) {
      const reply = await admin.patch(path, { body });
      expect(code(reply)).toEqual([400, 'VALIDATION_FAILED']);
      replies.push(reply);
    }
    replies.push(await admin.patch(path, { body: { input: 'replaced input' } }));
    for (const reply of replies) {
      expect(reply.text).not.toContain('secret input');
      expect(reply.text).not.toContain('secret output');
      expect(reply.text).not.toContain('replaced input');
    }

    const shown = await admin.patch(path, {
      body: { isSample: true, input: 'public in', expectedOutput: 'public out' },
    });
    expect(shown.body).toMatchObject({ isSample: true, input: 'public in' });
  });

  it('freezes a published version through every route', async () => {
    const problem = await publishProblem(admin);
    const [test] = await testsOf(problem.versionId);
    const version = `/api/v1/admin/versions/${problem.versionId}`;
    for (const reply of [
      await admin.patch(version, { body: { title: 'changed' } }),
      await addTest(problem.versionId, true, 'late'),
      await admin.patch(`/api/v1/admin/test-cases/${test?.id}`, { body: { input: 'x' } }),
      await admin.delete(`/api/v1/admin/test-cases/${test?.id}`),
    ]) {
      expect(code(reply)).toEqual([409, 'VERSION_IMMUTABLE']);
    }
  });

  it('edits a published problem through a new draft, without changing what users see', async () => {
    const problem = await publishProblem(admin);
    const versions = `/api/v1/admin/problems/${problem.id}/versions`;
    const draft = await admin.post(versions);
    expect(draft.status).toBe(201);
    expect(draft.body).toMatchObject({ versionNumber: 2, state: 'DRAFT', title: 'A sum' });
    expect(draft.body.testCases.map((t: { inputSha256: string }) => t.inputSha256)).toEqual([
      sha256('1 2\n'),
      sha256('2 2\n'),
    ]);
    expect(code(await admin.post(versions))).toEqual([409, 'DRAFT_EXISTS']);

    await admin.patch(`/api/v1/admin/versions/${draft.body.id}`, { body: { title: 'Better' } });
    const visible = () => api.client().get(`/api/v1/problems/${problem.slug}`);
    expect((await visible()).body.title).toBe('A sum');

    await admin.post(`/api/v1/admin/versions/${draft.body.id}/publish`);
    expect((await visible()).body.title).toBe('Better');
  });

  it('unpublishes, and can make the same version current again', async () => {
    const problem = await publishProblem(admin);
    const before = await api.db.problemVersion.findUniqueOrThrow({
      where: { id: problem.versionId },
    });
    const hidden = await admin.post(`/api/v1/admin/problems/${problem.id}/unpublish`);
    expect(hidden.body.publishedVersionId).toBeNull();
    expect((await api.client().get(`/api/v1/problems/${problem.slug}`)).status).toBe(404);
    const listed = await api.client().get('/api/v1/problems?limit=100');
    expect(listed.body.items.map((item: { id: string }) => item.id)).not.toContain(problem.id);

    const again = await admin.post(`/api/v1/admin/versions/${problem.versionId}/publish`);
    expect(again.status).toBe(200);
    expect((await api.client().get(`/api/v1/problems/${problem.slug}`)).status).toBe(200);
    expect(
      await api.db.problemVersion.findUniqueOrThrow({ where: { id: problem.versionId } }),
    ).toEqual(before);
  });

  it('limits the size of one test and of a whole version', async () => {
    const { versionId } = await newDraft();
    const large = await addTest(versionId, false, 'a'.repeat(MAX_TEST_INPUT_BYTES + 1));
    expect(code(large)).toEqual([413, 'PAYLOAD_TOO_LARGE']);

    // Fill the version to exactly 64 MiB inside the database.
    for (let ordinal = 1; ordinal <= 4; ordinal++) {
      await api.db.$executeRaw`
        INSERT INTO test_cases (problem_version_id, ordinal, is_sample, input, expected_output)
        VALUES (${versionId}::uuid, ${ordinal}, false,
                decode(repeat('00', ${MAX_TEST_INPUT_BYTES}), 'hex'), ''::bytea)`;
    }
    const over = await addTest(versionId, false, 'a');
    expect(code(over)).toEqual([413, 'PAYLOAD_TOO_LARGE']);
    expect(await api.db.testCase.count({ where: { problemVersionId: versionId } })).toBe(4);
  });

  it('answers 404 for ids that do not exist', async () => {
    const id = randomUUID();
    for (const reply of [
      await admin.get(`/api/v1/admin/problems/${id}`),
      await admin.get('/api/v1/admin/versions/not-a-uuid'),
      await admin.post(`/api/v1/admin/problems/${id}/versions`),
      await admin.post(`/api/v1/admin/problems/${id}/unpublish`),
      await admin.post(`/api/v1/admin/problems/${id}/rejudge`),
      await admin.get(`/api/v1/admin/rejudges/${id}`),
      await admin.post(`/api/v1/admin/versions/${id}/publish`),
      await addTest(id, true, 'x'),
      await admin.delete(`/api/v1/admin/test-cases/${id}`),
    ]) {
      expect(code(reply)).toEqual([404, 'NOT_FOUND']);
    }
  });
});
