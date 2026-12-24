import Link from 'next/link';

export function AdminTabs() {
  return (
    <nav aria-label="Admin" className="flex gap-4 text-sm">
      <Link className="link" href="/admin/problems">
        Problems
      </Link>
      <Link className="link" href="/admin/status">
        System status
      </Link>
    </nav>
  );
}
