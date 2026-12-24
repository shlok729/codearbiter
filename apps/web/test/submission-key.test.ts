import { describe, expect, it } from 'vitest';
import { submissionKeys } from '../src/lib/submission-key';

function numbered() {
  let count = 0;
  return submissionKeys(() => String((count += 1)));
}

describe('submissionKeys', () => {
  it('repeats the key for a retry of the same code', () => {
    const keys = numbered();
    expect([keys.keyFor('a'), keys.keyFor('a')]).toEqual(['1', '1']);
  });

  it('makes a new key when the code changes, even back again', () => {
    const keys = numbered();
    expect([keys.keyFor('a'), keys.keyFor('b'), keys.keyFor('a')]).toEqual(['1', '2', '3']);
  });

  it('makes a new key after acceptance, so the same code can be submitted again', () => {
    const keys = numbered();
    keys.keyFor('a');
    keys.accepted();
    expect(keys.keyFor('a')).toBe('2');
  });
});
