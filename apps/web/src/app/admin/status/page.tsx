import { SystemStatus } from '@codearbiter/shared';
import { AdminTabs } from '../../../components/admin/admin-tabs';
import { SystemStatusView } from '../../../components/admin/system-status';
import { requireAdmin, serverGet } from '../../../lib/server-api';

export default async function AdminStatusPage() {
  await requireAdmin('/admin/status');
  const status = await serverGet(SystemStatus, '/admin/status');
  return (
    <main className="page">
      <AdminTabs />
      <h1>System status</h1>
      <SystemStatusView initial={status} />
    </main>
  );
}
