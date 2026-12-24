import { redirect } from 'next/navigation';
import { requireAdmin } from '../../lib/server-api';

export default async function AdminPage() {
  await requireAdmin('/admin');
  redirect('/admin/problems');
}
