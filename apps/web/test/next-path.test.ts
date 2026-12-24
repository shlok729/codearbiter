import { describe, expect, it } from 'vitest';
import { safeNextPath } from '../src/lib/next-path';

describe('safeNextPath', () => {
  it('keeps a path on this site', () => {
    expect(safeNextPath('/problems/two-sum?submission=1')).toBe('/problems/two-sum?submission=1');
  });

  it.each([
    undefined,
    ['/a', '/b'],
    '',
    'problems',
    'https://evil.test',
    '//evil.test',
    '/\\evil.test',
    '/\t/evil.test',
    '/..//evil.test',
    'javascript:alert(1)',
  ])('replaces %j', (value) => {
    expect(safeNextPath(value)).toBe('/problems');
  });
});
