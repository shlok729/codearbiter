import type { Language } from '@codearbiter/shared';
import { describe, expect, it } from 'vitest';
import {
  loadCode,
  loadLanguage,
  saveCode,
  savedDraft,
  saveLanguage,
  type Store,
} from '../src/lib/drafts';
import { TEMPLATES } from '../src/lib/templates';

const ALL: Language[] = ['CPP20', 'JAVA', 'PYTHON'];

function memory(): Store & { items: Map<string, string> } {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: (key) => void items.delete(key),
  };
}

const forbidden: Store = {
  getItem: () => {
    throw new Error('no storage');
  },
  setItem: () => {
    throw new Error('no storage');
  },
  removeItem: () => {
    throw new Error('no storage');
  },
};

describe('drafts', () => {
  it('start from the language template and keep what is written, per language', () => {
    const store = memory();
    for (const language of ALL) expect(loadCode('p', language, store)).toBe(TEMPLATES[language]);
    expect(saveCode('p', 'JAVA', 'mine', store)).toBe(true);
    expect(loadCode('p', 'JAVA', store)).toBe('mine');
    expect(loadCode('p', 'CPP20', store)).toBe(TEMPLATES.CPP20);
    expect(loadCode('other', 'JAVA', store)).toBe(TEMPLATES.JAVA);
    // The key is the one v1.0 used, so drafts written then are still found.
    expect([...store.items.keys()]).toEqual(['codearbiter:draft:p:JAVA']);
  });

  it('store neither an untouched template nor an empty editor', () => {
    const store = memory();
    saveCode('p', 'PYTHON', 'mine', store);
    saveCode('p', 'PYTHON', TEMPLATES.PYTHON, store);
    expect(savedDraft('p', 'PYTHON', store)).toBeNull();
    saveCode('p', 'PYTHON', 'mine', store);
    saveCode('p', 'PYTHON', '', store);
    expect(store.items.size).toBe(0);
  });

  it('work without storage, and say that nothing was kept', () => {
    for (const store of [forbidden, null]) {
      expect(loadCode('p', 'CPP20', store)).toBe(TEMPLATES.CPP20);
      expect(saveCode('p', 'CPP20', 'mine', store)).toBe(false);
      expect(() => saveLanguage('p', 'JAVA', store)).not.toThrow();
      expect(loadLanguage('p', ALL, store)).toBe('CPP20');
    }
  });

  it('remember the language of each problem, among those it offers', () => {
    const store = memory();
    saveLanguage('p', 'PYTHON', store);
    expect(loadLanguage('p', ALL, store)).toBe('PYTHON');
    expect(loadLanguage('q', ALL, store)).toBe('CPP20');
    expect(loadLanguage('p', ['CPP20', 'JAVA'], store)).toBe('CPP20');
    // Only drafts carry the draft prefix.
    expect([...store.items.keys()]).toEqual(['codearbiter:language:p']);
  });
});
