import type { User } from '@codearbiter/shared';
import Link from 'next/link';
import { LogoutButton } from './logout-button';

export function Nav({ user }: { user: User | null }) {
  return (
    <nav aria-label="Main" className="flex h-14 items-center gap-5 border-b border-zinc-800 px-6 text-sm">
      <Link href="/problems" className="font-semibold">
        CodeArbiter
      </Link>
      <Link href="/problems" className="hover:text-white">
        Problems
      </Link>
      {user && (
        <Link href="/submissions" className="hover:text-white">
          Submissions
        </Link>
      )}
      {user?.role === 'ADMIN' && (
        <Link href="/admin/problems" className="hover:text-white">
          Admin
        </Link>
      )}
      <div className="ml-auto flex items-center gap-4">
        {user ? (
          <>
            <span className="text-zinc-400" data-testid="username">
              {user.username}
            </span>
            <LogoutButton />
          </>
        ) : (
          <>
            <Link href="/login" className="hover:text-white">
              Log in
            </Link>
            <Link href="/register" className="hover:text-white">
              Register
            </Link>
          </>
        )}
      </div>
    </nav>
  );
}
