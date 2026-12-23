import { describe, expect, it } from 'vitest';
import { outputsMatch } from '../src/index.ts';

const match = (actual: string, expected: string) =>
  outputsMatch(Buffer.from(actual), Buffer.from(expected));

describe('outputsMatch', () => {
  it.each([
    ['identical', '1 2\n3\n', '1 2\n3\n'],
    ['missing final newline', '1\n2', '1\n2\n'],
    ['extra blank lines at the end', '1\n\n \n\n', '1\n'],
    ['trailing spaces and tabs on a line', '1  \t\n2 \n', '1\n2\n'],
    ['CRLF line endings', '1\r\n2\r\n', '1\n2\n'],
    ['both empty', '', ''],
    ['empty against whitespace', '', ' \n\n'],
    ['a blank line in the middle of both', '1\n \n2', '1\n\n2'],
  ])('accepts %s', (_name, actual, expected) => {
    expect(match(actual, expected)).toBe(true);
    expect(match(expected, actual)).toBe(true);
  });

  it.each([
    ['different values', '1\n', '2\n'],
    ['leading whitespace', ' 1\n', '1\n'],
    ['inner spacing', '1  2\n', '1 2\n'],
    ['a missing line', '1\n', '1\n2\n'],
    ['a blank line on one side only', '1\n\n2\n', '1\n2\n'],
    ['a leading blank line', '\n1\n', '1\n'],
    ['case', 'yes\n', 'YES\n'],
    ['a prefix', '12\n', '123\n'],
    ['empty against text', '', '1\n'],
    ['a carriage return inside a line', '1\r2\n', '12\n'],
  ])('rejects %s', (_name, actual, expected) => {
    expect(match(actual, expected)).toBe(false);
    expect(match(expected, actual)).toBe(false);
  });

  it('compares bytes, not decoded text', () => {
    // Both decode to U+FFFD as UTF-8.
    expect(outputsMatch(Uint8Array.of(0xff), Uint8Array.of(0xfe))).toBe(false);
    expect(outputsMatch(Uint8Array.of(0x31, 0x00), Uint8Array.of(0x31))).toBe(false);
  });
});
