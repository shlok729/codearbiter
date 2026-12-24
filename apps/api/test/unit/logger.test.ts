import { describe, expect, it } from 'vitest';
import { describeError } from '@codearbiter/database';

describe('logged errors', () => {
  it('drop the message of anything from the database, including in the stack', () => {
    class PrismaClientValidationError extends Error {}
    const described = describeError(new PrismaClientValidationError('row: secret-value'));
    expect(JSON.stringify(described)).not.toContain('secret-value');
    expect(described.name).toBe('PrismaClientValidationError');
  });

  it('keep the message of other errors', () => {
    expect(describeError(new TypeError('boom'))).toMatchObject({
      name: 'TypeError',
      message: 'boom',
    });
    expect(describeError('a thrown string')).toEqual({ name: 'string' });
  });
});
