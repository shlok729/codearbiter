// What the user has written and not necessarily submitted, kept in the browser.
import type { Language } from '@codearbiter/shared';
import { TEMPLATES } from './templates';

export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const draftKey = (problemId: string, language: Language) =>
  `codearbiter:draft:${problemId}:${language}`;
const languageKey = (problemId: string) => `codearbiter:language:${problemId}`;

// Storage can be full or forbidden, and then even naming it throws. The editor
// works without it.
function browserStore(): Store | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

function read(store: Store | null, key: string): string | null {
  try {
    return store?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

/** The draft for one language of a problem, if there is one. */
export const savedDraft = (problemId: string, language: Language, store = browserStore()) =>
  read(store, draftKey(problemId, language));

/** What the editor should hold: the draft, or else the template. */
export const loadCode = (problemId: string, language: Language, store = browserStore()) =>
  savedDraft(problemId, language, store) ?? TEMPLATES[language];

/**
 * Keeps the draft. Nothing is stored for an empty editor or an untouched
 * template, so that a later change to a template reaches everyone who has not
 * written anything. Returns false if the browser could not store it.
 */
export function saveCode(
  problemId: string,
  language: Language,
  code: string,
  store = browserStore(),
): boolean {
  if (!store) return false;
  try {
    const key = draftKey(problemId, language);
    if (code && code !== TEMPLATES[language]) store.setItem(key, code);
    else store.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

/** The language last used for this problem, or the first it offers. */
export function loadLanguage(
  problemId: string,
  available: Language[],
  store = browserStore(),
): Language {
  const saved = read(store, languageKey(problemId));
  return available.find((language) => language === saved) ?? available[0] ?? 'CPP20';
}

export function saveLanguage(problemId: string, language: Language, store = browserStore()): void {
  try {
    store?.setItem(languageKey(problemId), language);
  } catch {
    // The next visit starts in the first language again.
  }
}
