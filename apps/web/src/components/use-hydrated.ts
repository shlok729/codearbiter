'use client';

import { useSyncExternalStore } from 'react';

const never = () => () => {};

/** False in what the server sends, so that a control waits until it can answer. */
export const useHydrated = (): boolean =>
  useSyncExternalStore(
    never,
    () => true,
    () => false,
  );
