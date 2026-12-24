import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig } from 'vitest/config';

// Gives this run its own label and job directory, so the global teardown can
// prove that nothing was left behind. Test workers inherit the environment.
process.env['JUDGE_INSTANCE_ID'] ??= `test-${randomUUID()}`;
process.env['JUDGE_JOB_ROOT'] ??= mkdtempSync(join(tmpdir(), 'codearbiter-test-'));

export default defineConfig({
  test: {
    globalSetup: './test/support/docker-setup.ts',
    testTimeout: 60_000,
    // Each worker keeps about one sandbox CPU busy.
    maxWorkers: 4,
    maxConcurrency: 8,
  },
});
