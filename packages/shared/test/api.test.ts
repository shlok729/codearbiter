import { describe, expect, it } from 'vitest';
import {
  AdminTestCase,
  CreateSubmissionRequest,
  CreateTestCaseRequest,
  ERROR_STATUS,
  IdempotencyKey,
  PageQuery,
  ProblemDetail,
  RegisterRequest,
  Slug,
  SubmissionTest,
  UpdateTestCaseRequest,
  UpdateVersionRequest,
} from '../src/index.ts';

const id = '3f8b0c1e-5d2a-4b7e-9c11-2a4f6e8d0b13';
const ok = (schema: { safeParse(value: unknown): { success: boolean } }, value: unknown) =>
  schema.safeParse(value).success;

describe('registration', () => {
  const body = { username: 'ada_1', email: 'Ada@Example.com', password: '12345678' };

  it('lower-cases the email', () => {
    expect(RegisterRequest.parse(body).email).toBe('ada@example.com');
  });

  it('accepts no role and no weak values', () => {
    for (const change of [
      { role: 'ADMIN' },
      { username: 'ab' },
      { username: 'has space' },
      { email: 'nope' },
      { password: 'short' },
      { password: 'x'.repeat(129) },
    ]) {
      expect(ok(RegisterRequest, { ...body, ...change })).toBe(false);
    }
  });
});

describe('submission requests', () => {
  const body = { problemId: id, language: 'CPP20', sourceCode: 'int main() { return 0; } // 😀' };

  it('accepts Unicode but not what a text column cannot hold', () => {
    expect(ok(CreateSubmissionRequest, body)).toBe(true);
    for (const sourceCode of ['', 'a\0', '\ud800', 'x\udc00y']) {
      expect(ok(CreateSubmissionRequest, { ...body, sourceCode })).toBe(false);
    }
  });

  it('does not let the client choose a version', () => {
    expect(ok(CreateSubmissionRequest, { ...body, problemVersionId: id })).toBe(false);
  });

  it('limits idempotency keys to visible ASCII', () => {
    expect(ok(IdempotencyKey, 'a'.repeat(200))).toBe(true);
    for (const key of ['', 'a'.repeat(201), 'a b', 'é', undefined]) {
      expect(ok(IdempotencyKey, key)).toBe(false);
    }
  });
});

describe('responses have no room for hidden data', () => {
  const hidden = { ordinal: 2, sample: false, outcome: 'WA' };

  it('rejects output on a hidden test', () => {
    expect(ok(SubmissionTest, hidden)).toBe(true);
    for (const field of ['stdoutExcerpt', 'stderr', 'exitCode', 'input', 'expectedOutput']) {
      expect(ok(SubmissionTest, { ...hidden, [field]: 'x' })).toBe(false);
    }
  });

  it('rejects data on a hidden admin test case', () => {
    const test = {
      id,
      ordinal: 1,
      isSample: false,
      inputBytes: 1,
      expectedOutputBytes: 1,
      inputSha256: 'a',
      expectedOutputSha256: 'b',
    };
    expect(ok(AdminTestCase, test)).toBe(true);
    expect(ok(AdminTestCase, { ...test, input: 'x' })).toBe(false);
  });

  it('rejects any test list on a public problem', () => {
    const problem = {
      id,
      slug: 's',
      title: 't',
      timeLimitMs: 1,
      memoryLimitMb: 1,
      statementMd: '',
      languages: ['CPP20'],
      samples: [],
    };
    expect(ok(ProblemDetail, problem)).toBe(true);
    expect(ok(ProblemDetail, { ...problem, testCases: [] })).toBe(false);
  });
});

describe('admin requests', () => {
  it('need something to change', () => {
    expect(ok(UpdateVersionRequest, {})).toBe(false);
    expect(ok(UpdateTestCaseRequest, {})).toBe(false);
    expect(ok(UpdateVersionRequest, { timeLimitMs: 500 })).toBe(true);
    expect(ok(UpdateVersionRequest, { timeLimitMs: 1 })).toBe(false);
  });

  it('allow NUL in test data, which is stored as bytes', () => {
    expect(ok(CreateTestCaseRequest, { isSample: true, input: 'a\0', expectedOutput: '' })).toBe(
      true,
    );
  });

  it('validate slugs', () => {
    expect(ok(Slug, 'two-sum-2')).toBe(true);
    for (const slug of ['Two', 'a--b', '-a', 'a_b', '']) expect(ok(Slug, slug)).toBe(false);
  });
});

describe('common shapes', () => {
  it('bounds the page size', () => {
    expect(PageQuery.parse({})).toEqual({ limit: 20 });
    expect(PageQuery.parse({ limit: '100' })).toEqual({ limit: 100 });
    for (const limit of ['0', '101', '1.5', 'x']) expect(ok(PageQuery, { limit })).toBe(false);
  });

  it('matches the documented error statuses', () => {
    expect(ERROR_STATUS).toMatchObject({
      VALIDATION_FAILED: 400,
      ORIGIN_REJECTED: 403,
      NOT_FOUND: 404,
      VERSION_IMMUTABLE: 409,
      IDEMPOTENCY_KEY_REUSED: 422,
      RATE_LIMITED: 429,
      SERVICE_UNAVAILABLE: 503,
    });
  });
});
