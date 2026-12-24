import { describe, expect, it } from 'vitest';
import { ApiRequestError, errorFrom } from '../src/lib/api';
import { errorDetails, errorMessage } from '../src/lib/messages';

const reply = (status: number, code: string, headers: Record<string, string> = {}) =>
  Response.json(
    { error: { code, message: 'from the server', details: [{ path: 'email', message: 'bad' }], requestId: 'r' } },
    { status, headers },
  );

describe('errorFrom', () => {
  it('reads the code, details and retry delay', async () => {
    const error = await errorFrom(reply(429, 'RATE_LIMITED', { 'Retry-After': '12' }));
    expect(error).toMatchObject({ code: 'RATE_LIMITED', retryAfterSeconds: 12 });
    expect(errorMessage(error)).toBe('Too many requests. Try again in 12 s.');
    expect(errorDetails(error)).toEqual(['email: bad']);
  });

  it('copes with a reply that is not from the API', async () => {
    const error = await errorFrom(new Response('<html>', { status: 502 }));
    expect(error.code).toBe('BAD_RESPONSE');
  });
});

describe('errorMessage', () => {
  it('explains closed registration', () => {
    expect(errorMessage(new ApiRequestError('REGISTRATION_DISABLED', 'x'))).toContain('closed');
  });

  it("falls back to the server's message, and hides unknown errors", () => {
    expect(errorMessage(new ApiRequestError('CONFLICT', 'That slug is already taken'))).toBe(
      'That slug is already taken',
    );
    expect(errorMessage(new TypeError('internal detail'))).toBe('Something went wrong.');
  });
});
