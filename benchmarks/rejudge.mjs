// How long starting a rejudge takes, against the API's 15 s limit for a statement.
// Usage: node benchmarks/rejudge.mjs [SUBMISSIONS]      (default 50000)
// Uses a throwaway PostgreSQL with its normal durability settings.
import { execFileSync } from 'node:child_process';
import console from 'node:console';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { createDatabase, createRejudge } from '../packages/database/src/index.ts';
import { migrate, PG_READY, startContainer } from '../packages/database/src/testing/index.ts';

const count = Number(process.argv[2] ?? 50_000);
const postgres = await startContainer({
  image: 'postgres:18-alpine',
  containerPort: 5432,
  dockerArgs: ['--env=POSTGRES_PASSWORD=throwaway'],
  ready: PG_READY,
});
try {
  const url = `postgresql://postgres:throwaway@127.0.0.1:${postgres.port}/postgres`;
  migrate(url);
  const sql = `
    INSERT INTO users (username, email, password_hash) VALUES ('u', 'u@example.test', 'x');
    INSERT INTO problems (slug, created_by) SELECT 'p', id FROM users;
    INSERT INTO problem_versions (problem_id, version_number, title, statement_md, time_limit_ms, memory_limit_mb, created_by)
      SELECT p.id, 1, 't', 's', 1000, 256, u.id FROM problems p, users u;
    INSERT INTO test_cases (problem_version_id, ordinal, is_sample, input, expected_output)
      SELECT id, 1, true, '1', '1' FROM problem_versions;
    UPDATE problem_versions SET state = 'PUBLISHED', published_at = now();
    UPDATE problems SET published_version_id = (SELECT id FROM problem_versions);
    INSERT INTO submissions (user_id, problem_version_id, language, source_code, idempotency_key, request_hash)
      SELECT u.id, v.id, 'CPP20', repeat('x', 1000), n, 'h' FROM users u, problem_versions v, generate_series(1, ${count}) n;
    INSERT INTO judge_runs (submission_id, run_number, problem_version_id, status, verdict, completed_at)
      SELECT id, 1, problem_version_id, 'COMPLETED', 'AC', now() FROM submissions;
    ANALYZE;`;
  execFileSync('docker', ['exec', '-i', postgres.id, 'psql', '-qU', 'postgres', '-v', 'ON_ERROR_STOP=1'], { input: sql });
  const db = createDatabase({ url, statementTimeoutMs: 15_000, queryTimeoutMs: 20_000 });
  const [problem, user] = [await db.problem.findFirstOrThrow(), await db.user.findFirstOrThrow()];
  for (let i = 0; i < 3; i += 1) {
    const started = performance.now();
    await createRejudge(db, { problemId: problem.id, requestedBy: user.id });
    console.log(`rejudge of ${count} submissions: ${Math.round(performance.now() - started)} ms`);
    // Otherwise the next one would skip them, as they are still waiting.
    await db.$executeRaw`UPDATE judge_runs SET status = 'COMPLETED', verdict = 'AC' WHERE status <> 'COMPLETED'`;
  }
  await db.$disconnect();
} finally {
  await postgres.stop();
}
