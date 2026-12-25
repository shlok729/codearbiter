import { NavLink } from '../nav-link';

export function AdminTabs() {
  return (
    <nav aria-label="Admin" className="border-line bg-panel inline-flex gap-1 rounded-lg border p-1 text-sm">
      <NavLink href="/admin/problems" match={['/admin/problems', '/admin/versions']}>
        Problems
      </NavLink>
      <NavLink href="/admin/status">System status</NavLink>
    </nav>
  );
}
