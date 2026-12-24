'use client';

import dynamic from 'next/dynamic';
import type { SolutionPaneProps } from './solution-pane';

const SolutionPane = dynamic(() => import('./solution-pane'), {
  ssr: false,
  loading: () => <p className="p-4 text-sm text-zinc-400">Loading the editor…</p>,
});

export function Workspace(props: SolutionPaneProps) {
  return <SolutionPane key={props.problem.id} {...props} />;
}
