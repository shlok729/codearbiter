import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    dir: './test/integration',
    globalSetup: '../../packages/database/src/testing/index.ts',
    testTimeout: 30_000,
    hookTimeout: 90_000,
  },
});
