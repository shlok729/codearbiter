'use client';

import { AdminVersion } from '@codearbiter/shared';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/api';
import { ErrorNote } from '../error-note';
import { Markdown } from '../markdown';
import { useAction } from '../use-action';

export function VersionForm({ version }: { version: AdminVersion }) {
  const router = useRouter();
  const { pending, error, run } = useAction();
  const [title, setTitle] = useState(version.title);
  const [statement, setStatement] = useState(version.statementMd);
  const [time, setTime] = useState(String(version.timeLimitMs));
  const [memory, setMemory] = useState(String(version.memoryLimitMb));
  const [preview, setPreview] = useState(false);
  const [saved, setSaved] = useState(false);

  const changed = (set: (value: string) => void) => (event: { target: { value: string } }) => {
    set(event.target.value);
    setSaved(false);
  };

  const body = () => ({
    title,
    statementMd: statement,
    timeLimitMs: Number(time),
    memoryLimitMb: Number(memory),
  });

  const save = () =>
    run(async () => {
      await api(AdminVersion, `/admin/versions/${version.id}`, { method: 'PATCH', body: body() });
      setSaved(true);
      router.refresh();
    });

  const publish = () =>
    run(async () => {
      // What is on screen is what gets published.
      await api(AdminVersion, `/admin/versions/${version.id}`, { method: 'PATCH', body: body() });
      await api(AdminVersion, `/admin/versions/${version.id}/publish`, { method: 'POST' });
      router.push(`/admin/problems/${version.problemId}`);
    });

  return (
    <form
      className="card space-y-3"
      aria-label="Version"
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <label className="block">
        <span className="label">Title</span>
        <input className="input" value={title} onChange={changed(setTitle)} />
      </label>
      <label className="block">
        <span className="label">Statement (Markdown)</span>
        <textarea className="input font-mono" rows={12} value={statement} onChange={changed(setStatement)} />
      </label>
      <button type="button" className="btn" aria-pressed={preview} onClick={() => setPreview(!preview)}>
        {preview ? 'Hide preview' : 'Preview'}
      </button>
      {preview && (
        <div className="border-line bg-canvas rounded-lg border p-4" data-testid="preview">
          <Markdown text={statement} />
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <label>
          <span className="label">Time limit (ms)</span>
          <input className="input" type="number" value={time} onChange={changed(setTime)} />
        </label>
        <label>
          <span className="label">Memory limit (MB)</span>
          <input className="input" type="number" value={memory} onChange={changed(setMemory)} />
        </label>
      </div>
      <ErrorNote error={error} />
      <div className="flex items-center gap-3">
        <button type="submit" className="btn" disabled={pending}>
          Save draft
        </button>
        <button type="button" className="btn btn-primary" disabled={pending} onClick={() => void publish()}>
          Publish
        </button>
        {saved && <span className="muted">Saved.</span>}
      </div>
    </form>
  );
}
