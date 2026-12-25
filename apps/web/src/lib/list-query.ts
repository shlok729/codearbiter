// The address of a list page: its filters and its cursor, and nothing else.
import { Language, Verdict } from '@codearbiter/shared';

export interface Filters {
  verdict?: Verdict;
  language?: Language;
}

type SearchParams = Record<string, string | string[] | undefined>;

/** Whatever the address bar holds that is not a filter is dropped, not passed on. */
export function parseFilters(params: SearchParams): Filters {
  const verdict = Verdict.safeParse(params['verdict']);
  const language = Language.safeParse(params['language']);
  return {
    ...(verdict.success ? { verdict: verdict.data } : {}),
    ...(language.success ? { language: language.data } : {}),
  };
}

export function listHref(path: string, filters: Filters = {}, cursor?: string): string {
  const query = new URLSearchParams();
  if (filters.verdict) query.set('verdict', filters.verdict);
  if (filters.language) query.set('language', filters.language);
  if (cursor) query.set('cursor', cursor);
  const text = query.toString();
  return text ? `${path}?${text}` : path;
}

/** A `?cursor=` value, if there is exactly one. */
export const cursorOf = (params: SearchParams): string | undefined =>
  typeof params['cursor'] === 'string' && params['cursor'] ? params['cursor'] : undefined;
