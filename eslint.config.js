import js from '@eslint/js';
import nextPlugin from '@next/eslint-plugin-next';
import { defineConfig, globalIgnores } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

/** The web app is only an HTTP client: no database, queue, sandbox or judging code. */
const WEB_FORBIDDEN = [
  '^@codearbiter/(?!shared$)',
  '^@prisma/',
  '^(pg|ioredis|redis|bullmq)(/|$)',
  '(^|/)(packages/(database|runner|judge-core)|apps/(api|judge-worker))(/|$)',
  '(^|/)\\.\\./(database|runner|judge-core|api|judge-worker)/',
];
/** The app also starts no processes. Its end-to-end harness has to start the servers. */
const WEB_APP_FORBIDDEN = [...WEB_FORBIDDEN, '^(node:)?child_process$'];
const WEB_MESSAGE = 'apps/web talks to the API over HTTP and nothing else.';

function webImportRules(forbidden) {
  return {
    'no-restricted-imports': [
      'error',
      { patterns: forbidden.map((regex) => ({ regex, message: WEB_MESSAGE })) },
    ],
    // The rule above does not see import() or require().
    'no-restricted-syntax': [
      'error',
      ...forbidden.flatMap((regex) => {
        const value = `/${regex.replaceAll('/', '\\/')}/`;
        return [
          { selector: `ImportExpression[source.value=${value}]`, message: WEB_MESSAGE },
          {
            selector: `CallExpression[callee.name='require'][arguments.0.value=${value}]`,
            message: WEB_MESSAGE,
          },
        ];
      }),
    ],
  };
}

export default defineConfig(
  globalIgnores([
    '**/node_modules/',
    '**/coverage/',
    '**/generated/',
    '**/.next/',
    '**/next-env.d.ts',
    '**/playwright-report/',
    '**/test-results/',
  ]),
  js.configs.recommended,
  {
    // Runs inside k6, not Node.
    files: ['**/*.k6.js'],
    languageOptions: { globals: { __ENV: 'readonly', open: 'readonly' } },
  },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
    },
  },
  {
    // Response bodies are untyped here: the server checks them against the contracts.
    files: ['apps/api/test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-unsafe-argument': 'off',
      '@typescript-eslint/no-unsafe-assignment': 'off',
      '@typescript-eslint/no-unsafe-call': 'off',
      '@typescript-eslint/no-unsafe-member-access': 'off',
      '@typescript-eslint/no-unsafe-return': 'off',
    },
  },
  {
    // The control plane never runs submitted code.
    files: ['apps/api/src/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: ['child_process', 'node:child_process', 'bullmq', '@codearbiter/database/testing'],
          patterns: ['@codearbiter/runner', '@codearbiter/runner/*', '**/packages/runner/**'],
        },
      ],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    extends: [nextPlugin.configs['core-web-vitals'], reactHooks.configs.flat.recommended],
    settings: { next: { rootDir: 'apps/web' } },
    rules: {
      // `onChange={() => setOpen(true)}` and `const { omitted, ...rest }` are ordinary React.
      '@typescript-eslint/no-confusing-void-expression': ['error', { ignoreArrowShorthand: true }],
      '@typescript-eslint/no-unused-vars': ['error', { ignoreRestSiblings: true }],
      ...webImportRules(WEB_APP_FORBIDDEN),
    },
  },
  { files: ['apps/web/e2e/**/*.ts'], rules: webImportRules(WEB_FORBIDDEN) },
);
