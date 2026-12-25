// Only the editor core, its features and highlighting for our languages, all
// served by this app. Import it in the browser only.
import * as monaco from 'monaco-editor/editor/editor.api';
import 'monaco-editor/features/register.all';
import 'monaco-editor/languages/definitions/cpp/register';
import 'monaco-editor/languages/definitions/java/register';
import 'monaco-editor/languages/definitions/python/register';

self.MonacoEnvironment = {
  getWorker: () => new Worker(new URL('./monaco.worker.ts', import.meta.url), { type: 'module' }),
};

/** The dark theme, on the same surface as the rest of the page. */
export const THEME = 'codearbiter';
monaco.editor.defineTheme(THEME, {
  base: 'vs-dark',
  inherit: true,
  rules: [],
  colors: {
    'editor.background': '#0b0d11',
    'editor.lineHighlightBackground': '#12151c',
    'editorLineNumber.foreground': '#4b5563',
  },
});

export { monaco };
