import { describe, expect, it } from 'vitest';
import { hashPassword, verifyPassword } from '../../src/passwords.ts';

describe('passwords', () => {
  it('are stored as salted argon2id hashes', async () => {
    const first = await hashPassword('correct horse');
    expect(first).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(first).not.toContain('correct horse');
    expect(await hashPassword('correct horse')).not.toBe(first);
    expect(await verifyPassword(first, 'correct horse')).toBe(true);
    expect(await verifyPassword(first, 'wrong horse')).toBe(false);
  });

  it('never match an unknown account', async () => {
    expect(await verifyPassword(null, 'anything')).toBe(false);
  });
});
