'use client';

import { useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react';
import { clampRatio } from '../lib/split';

const HANDLE_PX = 6;
const KEY_STEP = 0.02;

interface Props {
  /** `row` puts the panes side by side from the `lg` width up, and stacks them below it. */
  direction: 'row' | 'column';
  /** Share of the first pane at the start, and again after a double click. */
  initial: number;
  minFirst: number;
  minSecond: number;
  /** What the handle resizes, for screen readers. */
  label: string;
  first: ReactNode;
  second: ReactNode;
}

const CLASSES = {
  row: {
    container: 'flex flex-col lg:h-full lg:flex-row',
    first: 'min-w-0 lg:min-h-0 lg:min-w-(--min-first) lg:shrink lg:grow-0 lg:basis-(--share)',
    second: 'h-[85vh] min-w-0 lg:h-auto lg:min-h-0 lg:min-w-(--min-second) lg:flex-1',
    handle: 'hidden w-1.5 cursor-col-resize lg:block',
  },
  column: {
    container: 'flex h-full min-h-0 flex-col',
    first: 'min-h-(--min-first) shrink grow-0 basis-(--share)',
    second: 'min-h-(--min-second) flex-1 basis-0',
    handle: 'h-1.5 cursor-row-resize',
  },
};

/** Two panes and a handle between them, moved by pointer or keyboard. */
export function Split({ direction, initial, minFirst, minSecond, label, first, second }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const dragging = useRef(false);
  const [share, setShare] = useState(initial);
  const row = direction === 'row';
  const classes = CLASSES[direction];

  function box() {
    const rect = container.current?.getBoundingClientRect();
    return { start: (row ? rect?.left : rect?.top) ?? 0, size: (row ? rect?.width : rect?.height) ?? 0 };
  }

  const move = (next: number) => {
    setShare(clampRatio(next, { size: box().size, minFirst, minSecond: minSecond + HANDLE_PX }));
  };

  function onKeyDown(event: KeyboardEvent) {
    const [back, forward] = row ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown'];
    const next =
      event.key === back
        ? share - KEY_STEP
        : event.key === forward
          ? share + KEY_STEP
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? 1
              : null;
    if (next === null) return;
    event.preventDefault();
    move(next);
  }

  const style = {
    '--share': `${share * 100}%`,
    '--min-first': `${minFirst}px`,
    '--min-second': `${minSecond}px`,
  } as CSSProperties;

  return (
    <div ref={container} className={classes.container} style={style}>
      <div className={classes.first}>{first}</div>
      <div
        role="separator"
        tabIndex={0}
        aria-label={label}
        aria-orientation={row ? 'vertical' : 'horizontal'}
        aria-valuenow={Math.round(share * 100)}
        aria-valuemin={0}
        aria-valuemax={100}
        className={`bg-line shrink-0 touch-none transition-colors hover:bg-emerald-600 focus-visible:bg-emerald-500 active:bg-emerald-500 ${classes.handle}`}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          // Otherwise the drag selects the text it passes over.
          event.preventDefault();
          event.currentTarget.focus();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragging.current = true;
        }}
        onPointerMove={(event) => {
          if (!dragging.current) return;
          const { start, size } = box();
          move(((row ? event.clientX : event.clientY) - start - HANDLE_PX / 2) / size);
        }}
        onLostPointerCapture={() => {
          dragging.current = false;
        }}
        onDoubleClick={() => setShare(initial)}
        onKeyDown={onKeyDown}
      />
      <div className={classes.second}>{second}</div>
    </div>
  );
}
