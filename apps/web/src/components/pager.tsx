import Link from 'next/link';
import { listHref, type Filters } from '../lib/list-query';

interface Props {
  path: string;
  cursor: string | undefined;
  nextCursor: string | null;
  filters?: Filters;
}

export function Pager({ path, cursor, nextCursor, filters }: Props) {
  if (cursor === undefined && !nextCursor) return null;
  return (
    <div className="flex justify-end gap-3">
      {cursor !== undefined && (
        <Link className="btn" href={listHref(path, filters)}>
          First page
        </Link>
      )}
      {nextCursor && (
        <Link className="btn" href={listHref(path, filters, nextCursor)}>
          Next page
        </Link>
      )}
    </div>
  );
}
