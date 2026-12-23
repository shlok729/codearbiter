import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { useDatabase } from './support.ts';

const PACKAGE_DIR = fileURLToPath(new URL('../..', import.meta.url));

function prisma(args: string[], url: string): string {
  return execFileSync('pnpm', ['--silent', 'exec', 'prisma', ...args], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
  });
}

describe('migrations', () => {
  // The database was cloned from a template that started empty.
  const database = useDatabase();

  it('create every table', async () => {
    const rows = await database.db().$queryRaw<{ name: string }[]>`
      SELECT table_name::text AS name FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name <> '_prisma_migrations'
      ORDER BY table_name`;
    expect(rows.map((row) => row.name)).toEqual([
      'judge_runs',
      'outbox_events',
      'problem_versions',
      'problems',
      'rejudge_batches',
      'sessions',
      'submission_test_results',
      'submissions',
      'test_cases',
      'users',
    ]);
  });

  it('create the partial indexes and the triggers', async () => {
    const indexes = await database.db().$queryRaw<{ name: string }[]>`
      SELECT indexname::text AS name FROM pg_indexes
      WHERE schemaname = 'public' AND indexdef LIKE '% WHERE %' ORDER BY indexname`;
    expect(indexes.map((row) => row.name)).toEqual([
      'judge_runs_active_lease_idx',
      'judge_runs_queued_idx',
      'outbox_events_published_at_idx',
      'outbox_events_unpublished_idx',
      'problem_versions_one_draft_key',
    ]);
    const triggers = await database.db().$queryRaw<{ name: string }[]>`
      SELECT tgname::text AS name FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname`;
    expect(triggers.map((row) => row.name)).toEqual([
      'problem_versions_freeze',
      'problem_versions_freeze_truncate',
      'problems_published_version_check',
      'test_cases_freeze',
      'test_cases_freeze_truncate',
    ]);
  });

  it('leave no difference from the Prisma schema, and apply only once', () => {
    // --exit-code makes a difference exit with status 2, which throws here.
    prisma(
      ['migrate', 'diff', '--from-config-datasource', '--to-schema', 'prisma/schema.prisma', '--exit-code'],
      database.url(),
    );
    expect(prisma(['migrate', 'deploy'], database.url())).toContain('No pending migrations');
  });
});
