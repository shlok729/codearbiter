import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Every worker of this run carries the suite's name and uses its job directory,
// so the global teardown can prove that nothing was left behind.
process.env['TEST_SUITE'] ??= `t${randomBytes(4).toString('hex')}`;
process.env['JUDGE_JOB_ROOT'] ??= mkdtempSync(join(tmpdir(), 'codearbiter-test-'));

export default defineConfig({
  test: {
    globalSetup: './test/support/global-setup.ts',
    testTimeout: 90_000,
    hookTimeout: 90_000,
    // Each file runs up to three workers, which keep one sandbox CPU busy each.
    maxWorkers: 3,
  },
});
