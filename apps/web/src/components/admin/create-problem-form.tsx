'use client';

import { AdminProblem } from '@codearbiter/shared';
import { useRouter } from 'next/navigation';
import { api } from '../../lib/api';
import { ErrorNote } from '../error-note';
import { useAction } from '../use-action';

export function CreateProblemForm() {
  const router = useRouter();
  const { pending, error, run } = useAction();

  return (
    <form
      className="card space-y-3"
      aria-label="New problem"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        const body = { slug: form.get('slug'), title: form.get('title') };
        void run(async () => {
          const problem = await api(AdminProblem, '/admin/problems', { method: 'POST', body });
          router.push(`/admin/problems/${problem.id}`);
        });
      }}
    >
      <h2>New problem</h2>
      <div className="grid gap-3 sm:grid-cols-[1fr_2fr_auto] sm:items-end">
        <label>
          <span className="label">Slug</span>
          <input className="input" name="slug" placeholder="two-sum" />
        </label>
        <label>
          <span className="label">Title</span>
          <input className="input" name="title" />
        </label>
        <button type="submit" className="btn btn-primary" disabled={pending}>
          Create
        </button>
      </div>
      <ErrorNote error={error} />
    </form>
  );
}
