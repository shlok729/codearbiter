'use client';

import { Language, Verdict } from '@codearbiter/shared';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { LANGUAGE_NAMES } from '../lib/format';
import { listHref, parseFilters, type Filters } from '../lib/list-query';
import { Select } from './select';
import { useHydrated } from './use-hydrated';

export function SubmissionFilters({ filters }: { filters: Filters }) {
  const router = useRouter();
  const ready = useHydrated();
  // A new choice starts again from the first page.
  const choose = (name: keyof Filters, value: string) =>
    router.push(listHref('/submissions', parseFilters({ ...filters, [name]: value })));

  return (
    <div className="flex flex-wrap items-center gap-4">
      <label className="flex items-center gap-2 text-xs font-medium text-zinc-400">
        Verdict
        <Select
          // Shows what the address says, also after going back.
          key={filters.verdict ?? ''}
          defaultValue={filters.verdict ?? ''}
          disabled={!ready}
          onChange={(event) => choose('verdict', event.target.value)}
        >
          <option value="">All verdicts</option>
          {Verdict.options.map((verdict) => (
            <option key={verdict} value={verdict}>
              {verdict}
            </option>
          ))}
        </Select>
      </label>
      <label className="flex items-center gap-2 text-xs font-medium text-zinc-400">
        Language
        <Select
          key={filters.language ?? ''}
          defaultValue={filters.language ?? ''}
          disabled={!ready}
          onChange={(event) => choose('language', event.target.value)}
        >
          <option value="">All languages</option>
          {Language.options.map((language) => (
            <option key={language} value={language}>
              {LANGUAGE_NAMES[language]}
            </option>
          ))}
        </Select>
      </label>
      {(filters.verdict ?? filters.language) && (
        <Link className="link text-sm" href="/submissions">
          Clear filters
        </Link>
      )}
    </div>
  );
}
