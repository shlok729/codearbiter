'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

interface Props {
  href: string;
  /** Paths under which this link is the current one. */
  match?: string[];
  children: ReactNode;
}

export function NavLink({ href, match = [href], children }: Props) {
  const path = usePathname();
  const active = match.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      className="rounded-md px-2.5 py-1.5 text-zinc-400 transition-colors hover:bg-white/5 hover:text-zinc-100 aria-[current=page]:bg-white/10 aria-[current=page]:text-white"
    >
      {children}
    </Link>
  );
}
