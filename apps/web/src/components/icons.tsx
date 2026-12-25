// Small inline drawings, so that no icon font or package is needed. They are
// decoration: whatever carries meaning has a text label as well.
import type { ReactNode } from 'react';

function Icon({ className = 'size-4', children }: { className?: string; children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={`shrink-0 ${className}`}
    >
      {children}
    </svg>
  );
}

export const ChevronDownIcon = ({ className }: { className?: string }) => (
  <Icon {...(className ? { className } : {})}>
    <path d="m4 6 4 4 4-4" />
  </Icon>
);

export const CheckIcon = ({ className }: { className?: string }) => (
  <Icon {...(className ? { className } : {})}>
    <path d="m3 8.5 3.5 3.5L13 4.5" />
  </Icon>
);

export const CopyIcon = () => (
  <Icon className="size-3.5">
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M10.5 3.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5" />
  </Icon>
);

export const ResetIcon = () => (
  <Icon className="size-3.5">
    <path d="M3 8a5 5 0 1 0 1.6-3.7L3 5.8" />
    <path d="M3 2.5v3.3h3.3" />
  </Icon>
);

export const CodeIcon = () => (
  <Icon className="size-3.5">
    <path d="m5.5 4.5-3.5 3.5 3.5 3.5M10.5 4.5 14 8l-3.5 3.5" />
  </Icon>
);
