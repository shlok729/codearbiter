import { describe, expect, it } from 'vitest';
import { cursorOf, listHref, parseFilters } from '../src/lib/list-query';

describe('list addresses', () => {
  it('keep filters that are verdicts and languages, and drop the rest', () => {
    expect(parseFilters({ verdict: 'WA', language: 'JAVA', limit: '100' })).toEqual({
      verdict: 'WA',
      language: 'JAVA',
    });
    for (const verdict of ['wa', '', 'OK', ['WA', 'AC'], undefined]) {
      expect(parseFilters({ verdict })).toEqual({});
    }
  });

  it('carry the filters into the next page', () => {
    expect(listHref('/submissions')).toBe('/submissions');
    expect(listHref('/submissions', { verdict: 'AC' })).toBe('/submissions?verdict=AC');
    expect(listHref('/submissions', { verdict: 'AC', language: 'CPP20' }, 'a=&b')).toBe(
      '/submissions?verdict=AC&language=CPP20&cursor=a%3D%26b',
    );
  });

  it('read one cursor', () => {
    expect(cursorOf({ cursor: 'abc' })).toBe('abc');
    for (const cursor of ['', ['a', 'b'], undefined]) expect(cursorOf({ cursor })).toBeUndefined();
  });
});
