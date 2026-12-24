import { SubmissionView, Uuid } from '@codearbiter/shared';
import { notFound } from 'next/navigation';
import { SubmissionDetail } from '../../../components/submission-detail';
import { requireUser, serverGetOrNotFound } from '../../../lib/server-api';

export default async function SubmissionPage({ params }: PageProps<'/submissions/[id]'>) {
  const id = Uuid.safeParse((await params).id);
  if (!id.success) notFound();
  await requireUser(`/submissions/${id.data}`);
  const submission = await serverGetOrNotFound(SubmissionView, `/submissions/${id.data}`);
  return <SubmissionDetail key={submission.id} submission={submission} />;
}
