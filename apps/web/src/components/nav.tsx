import type { User } from '@codearbiter/shared';
import Link from 'next/link';
import { LogoutButton } from './logout-button';
import { NavLink } from './nav-link';

export function Nav({ user }: { user: User | null }) {
  return (
    <nav
      aria-label="Main"
      className="border-line bg-panel flex h-14 items-center gap-1 border-b px-3 text-sm sm:px-5"
    >
      <Link href="/problems" className="mr-2 flex items-center gap-2 font-semibold sm:mr-4">
        <span
          aria-hidden="true"
          className="grid size-6 place-items-center rounded-md bg-emerald-600 font-mono text-xs text-white"
        >
          {'>'}_
        </span>
        <span className="sr-only sm:not-sr-only">CodeArbiter</span>
      </Link>
      <NavLink href="/problems">Problems</NavLink>
      {user && <NavLink href="/submissions">Submissions</NavLink>}
      {user?.role === 'ADMIN' && (
        <NavLink href="/admin/problems" match={['/admin']}>
          Admin
        </NavLink>
      )}
      <div className="ml-auto flex min-w-0 items-center gap-2 sm:gap-3">
        {user ? (
          <>
            <span className="border-line bg-raised hidden min-w-0 items-center gap-2 rounded-full border py-1 pr-2 pl-1 md:flex">
              <span
                aria-hidden="true"
                className="grid size-5 place-items-center rounded-full bg-sky-600/30 text-xs font-semibold text-sky-200 uppercase"
              >
                {user.username.slice(0, 1)}
              </span>
              <span className="max-w-40 truncate font-medium" data-testid="username">
                {user.username}
              </span>
              <span
                className={
                  user.role === 'ADMIN'
                    ? 'pill bg-amber-500/10 text-amber-300 ring-amber-500/30'
                    : 'pill bg-zinc-500/10 text-zinc-400 ring-zinc-500/30'
                }
              >
                {user.role === 'ADMIN' ? 'Admin' : 'User'}
              </span>
            </span>
            <LogoutButton />
          </>
        ) : (
          <>
            <NavLink href="/login">Log in</NavLink>
            <NavLink href="/register">Register</NavLink>
          </>
        )}
      </div>
    </nav>
  );
}
