'use client';

import { useEffect, useState } from 'react';

/**
 * Reads again every `intervalMs` until `finished` says so. The next read starts
 * after the last has answered, so slow replies do not pile up.
 */
export function usePoll<T>(
  read: () => Promise<T>,
  intervalMs: number,
  finished: (value: T) => boolean = () => false,
  initial: T | null = null,
) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      try {
        const next = await read();
        if (stopped) return;
        setValue(next);
        setError(null);
        if (finished(next)) return;
      } catch (failure) {
        if (stopped) return;
        setError(failure);
      }
      timer = setTimeout(() => void tick(), intervalMs);
    };
    timer = setTimeout(() => void tick(), initial === null ? 0 : intervalMs);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
    // The callers pass stable functions; restarting on each render would never wait.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, intervalMs]);

  return { value, error };
}
