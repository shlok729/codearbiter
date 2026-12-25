'use client';

import { useEffect, useRef } from 'react';
import { monaco, THEME } from './monaco';

export interface EditorProps {
  value: string;
  onChange: (value: string) => void;
  /** A Monaco language ID. */
  language: string;
  label: string;
}

/**
 * The editor's text with `\n` line endings on every system. Monaco would use
 * `\r\n` on Windows, so that drafts and submitted source depended on the
 * user's computer, and never equalled the value passed back in.
 */
const textOf = (model: monaco.editor.ITextModel) =>
  model.getValue(monaco.editor.EndOfLinePreference.LF);

export default function MonacoView({ value, onChange, language, label }: EditorProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<monaco.editor.IStandaloneCodeEditor>(null);
  const changed = useRef(onChange);

  useEffect(() => {
    changed.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!host.current) return;
    const created = monaco.editor.create(host.current, {
      theme: THEME,
      padding: { top: 12 },
      automaticLayout: true,
      minimap: { enabled: false },
      scrollBeyondLastLine: false,
      fontSize: 14,
      tabSize: 4,
      ariaLabel: label,
    });
    created.onDidChangeModelContent(() => {
      const model = created.getModel();
      if (model) changed.current(textOf(model));
    });
    editor.current = created;
    return () => {
      created.getModel()?.dispose();
      created.dispose();
      editor.current = null;
    };
  }, [label]);

  useEffect(() => {
    const model = editor.current?.getModel();
    if (!model) return;
    monaco.editor.setModelLanguage(model, language);
    // Not while typing: it would move the cursor and clear the undo stack.
    if (textOf(model) !== value) model.setValue(value);
  }, [value, language, label]);

  return <div ref={host} className="h-full w-full" data-testid="code-editor" />;
}
