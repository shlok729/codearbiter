// The browser's own list, so that it works with a keyboard and on any device,
// drawn like the other controls.
import type { ComponentProps } from 'react';
import { ChevronDownIcon } from './icons';

export function Select({ className = '', children, ...props }: ComponentProps<'select'>) {
  return (
    <span className="relative inline-flex">
      <select {...props} className={`select ${className}`}>
        {children}
      </select>
      <ChevronDownIcon className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-zinc-500" />
    </span>
  );
}
