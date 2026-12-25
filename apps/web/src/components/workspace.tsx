'use client';

import dynamic from 'next/dynamic';
import type { SolutionPaneProps } from './solution-pane';

const SolutionPane = dynamic(() => import('./solution-pane'), {
  ssr: false,
  loading: () => (
    <div role="status" className="space-y-3 p-4">
      <p className="muted">Loading the editor…</p>
      <div className="skeleton h-64" />
    </div>
  ),
});

export function Workspace(props: SolutionPaneProps) {
  return <SolutionPane key={props.problem.id} {...props} />;
}
