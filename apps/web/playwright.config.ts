import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  // Real compilation and sandboxes: give them time, and never retry a failure away.
  timeout: 180_000,
  expect: { timeout: 60_000 },
  retries: 0,
  workers: 3,
  reporter: [['list']],
  use: {
    // Set by the global setup, which worker processes inherit.
    ...(process.env['E2E_BASE_URL'] ? { baseURL: process.env['E2E_BASE_URL'] } : {}),
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      // The clipboard is how the tests put code in the editor, as a person would.
      use: { ...devices['Desktop Chrome'], permissions: ['clipboard-read', 'clipboard-write'] },
    },
  ],
});
