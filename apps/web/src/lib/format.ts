import type { Language } from '@codearbiter/shared';

export const LANGUAGE_NAMES: Record<Language, string> = {
  CPP20: 'C++20',
  JAVA: 'Java',
  PYTHON: 'Python',
};

export const formatTime = (ms: number | null | undefined): string =>
  ms === null || ms === undefined ? '—' : `${ms} ms`;

export const formatMemory = (kib: number | null | undefined): string =>
  kib === null || kib === undefined ? '—' : `${(kib / 1024).toFixed(1)} MiB`;

/** The same text on the server and in any browser. */
export const formatDate = (iso: string): string => `${iso.slice(0, 16).replace('T', ' ')} UTC`;
