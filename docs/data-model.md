# Data model

PostgreSQL through Prisma. Partial indexes, triggers and check constraints that Prisma cannot express are written as SQL in its migrations. IDs are UUIDs and times are `timestamptz(3)`, so that JavaScript dates and page cursors keep full precision. The schema, constraints and triggers were built in M2. Rejudging and the operations below were added in M3; `packages/database/src` holds the exact SQL.

## Relationships

```
users 1-n sessions
users 1-n submissions
problems 1-n problem_versions 1-n test_cases
problem_versions 1-n submissions          (version submitted against)
submissions 1-n judge_runs                (first run plus rejudges)
problem_versions 1-n judge_runs           (version judged against)
judge_runs 1-n submission_test_results
judge_runs 1-n outbox_events
rejudge_batches 1-n judge_runs
```

## Enums

| Enum | Values |
|---|---|
| `user_role` | `USER`, `ADMIN` |
| `language` | `CPP20`, `JAVA`, `PYTHON` |
| `version_state` | `DRAFT`, `PUBLISHED` |
| `run_status` | `QUEUED`, `COMPILING`, `JUDGING`, `COMPLETED` |
| `verdict` | `AC`, `WA`, `TLE`, `MLE`, `RE`, `CE`, `IE` |
| `test_outcome` | `AC`, `WA`, `TLE`, `MLE`, `RE`, `SKIPPED` |
| `outbox_status` | `PENDING`, `PUBLISHING`, `PUBLISHED` |

## Tables

### users
`id`, `username` (unique, case-insensitive), `email` (unique, case-insensitive), `password_hash`, `role`, `created_at`

### sessions
`id`, `user_id`, `token_hash` (unique), `created_at`, `expires_at` (indexed, for pruning)

### problems
`id`, `slug` (unique), `published_version_id` (nullable), `created_by`, `created_at`

A null `published_version_id` means the problem is not visible to users. Unpublishing sets it to null and leaves the version frozen.

### problem_versions
`id`, `problem_id`, `version_number`, `state`, `title`, `statement_md`, `time_limit_ms`, `memory_limit_mb`, `language_overrides` (jsonb, optional), `created_by`, `created_at`, `published_at`

- Unique `(problem_id, version_number)`.
- At most one draft per problem: a unique index on `problem_id` where `state = 'DRAFT'`.

### test_cases
`id`, `problem_version_id`, `ordinal`, `is_sample`, `input`, `expected_output`

- Unique `(problem_version_id, ordinal)`, deferrable, so tests can be renumbered in one statement.
- Samples are ordered before hidden tests.
- Data is stored in PostgreSQL as `bytea`, with size limits enforced by the API. Object storage is unnecessary at this scale.

### submissions
`id`, `user_id`, `problem_version_id`, `language`, `source_code`, `idempotency_key`, `request_hash`, `current_judge_run_id` (nullable), `created_at`

- Unique `(user_id, idempotency_key)`.
- `request_hash` detects a key reused with different content.
- `problem_version_id` never changes, even after a rejudge.
- Indexes `(user_id, created_at DESC)` and `(problem_version_id)`, for rejudging.

### judge_runs

| Column | Purpose |
|---|---|
| `id`, `submission_id`, `run_number` | Unique `(submission_id, run_number)` |
| `problem_version_id` | The version this run is judged against |
| `rejudge_batch_id` | Null for the first run |
| `status`, `verdict`, `verdict_reason` | State and result |
| `attempt`, `max_attempts` | Infrastructure attempts used and allowed |
| `locked_by`, `processing_lease_until` | Current lease. `locked_by` stays on a completed run, as a record of who judged it |
| `lease_token` | `bigint`, only ever increases |
| `effective_time_limit_ms`, `effective_memory_limit_mb` | Limits after language adjustment, saved for auditing |
| `max_time_ms`, `max_memory_kb` | Highest values among executed tests |
| `compile_output` | Capped compiler diagnostics |
| `sandbox_runtime`, `sandbox_image` | What produced the result |
| `created_at`, `started_at`, `completed_at` | |

```sql
CHECK ((status = 'COMPLETED') = (verdict IS NOT NULL))
```

Indexes: `(processing_lease_until)` where status is `COMPILING` or `JUDGING`, `(created_at)` where status is `QUEUED`, and `(rejudge_batch_id)`.

### submission_test_results
`id`, `judge_run_id`, `test_case_id`, `outcome`, `time_ms`, `memory_kb`, `stdout_excerpt`, `created_at`

- `stdout_excerpt` is `bytea`, since program output may contain NUL bytes or invalid UTF-8.
- **Unique `(judge_run_id, test_case_id)`** blocks duplicates on redelivery while allowing rejudges.
- `stdout_excerpt` is stored only for sample tests. Hidden-test output is never stored.

### outbox_events
`id`, `judge_run_id`, `event_type`, `payload`, `priority`, `status`, `attempts`, `next_attempt_at`, `locked_at`, `last_error`, `created_at`, `published_at`

- Index `(priority, next_attempt_at)` where status is not `PUBLISHED`.
- Live submissions have priority over rejudges. They use `priority = 1` and rejudges use 10; lower goes first.
- There is no terminal failure state, since dropping an event would strand its run. `attempts` and `last_error` show repeated failures.
- `PUBLISHED` rows of completed runs are pruned after 7 days (`OUTBOX_RETENTION_HOURS`).

### rejudge_batches
`id`, `problem_id`, `target_version_id`, `requested_by`, `created_at`

Progress is not stored. It is counted from the batch's runs.

## Immutability

A trigger on `problem_versions` and `test_cases` rejects updates and deletes when the version is `PUBLISHED`, and inserts of new tests into it. The one-way `DRAFT` to `PUBLISHED` change is allowed. API checks give friendlier errors, but the trigger is the guarantee.

- It also rejects `TRUNCATE`, moving a test into or out of a published version, and creating a version that is already published.
- The test trigger locks the version `FOR SHARE`. Without that, a test could be inserted while another transaction is publishing.
- `problems.published_version_id` must name a published version of the same problem.
- The errors use SQLSTATE `CA001` (immutable) and `CA002` (wrong published version).

## Key operations

**Create a submission** (one transaction): look up the idempotency key, resolve the published version, insert the submission with `ON CONFLICT DO NOTHING`, insert run number 1, set `current_judge_run_id`, insert the outbox event. A concurrent duplicate waits on the insert, then reads the winner. Return an existing submission if `request_hash` matches; otherwise return an error.

**Claim outbox events**

```sql
WITH due AS MATERIALIZED (
  SELECT id FROM outbox_events
  WHERE (status = 'PENDING' AND next_attempt_at <= now())
     OR (status = 'PUBLISHING' AND locked_at < now() - $1::interval)
  ORDER BY priority, next_attempt_at
  LIMIT $2
  FOR UPDATE SKIP LOCKED
)
UPDATE outbox_events e
SET status = 'PUBLISHING', locked_at = now(), attempts = e.attempts + 1
FROM due WHERE e.id = due.id
RETURNING e.*;
```

The Redis call happens after this commits, so no transaction is held open across the network. A stale `PUBLISHING` row is claimed again. `attempts` identifies the claim, so a publisher that lost it changes nothing.

**Claim a run**

```sql
UPDATE judge_runs
SET status = 'COMPILING', attempt = attempt + 1, lease_token = lease_token + 1,
    locked_by = $2, processing_lease_until = now() + $3::interval,
    started_at = COALESCE(started_at, now())
WHERE id = $1 AND status <> 'COMPLETED' AND attempt < max_attempts
  AND (processing_lease_until IS NULL OR processing_lease_until < now())
RETURNING lease_token, attempt;
```

No row means another worker owns the run or it is finished. The same transaction deletes results left by an earlier attempt.

**Fenced write**

```sql
WITH owned AS (
  SELECT id, problem_version_id FROM judge_runs
  WHERE id = $1 AND lease_token = $2 AND status = 'JUDGING'
  FOR UPDATE
), stored AS (
  INSERT INTO submission_test_results (judge_run_id, test_case_id, outcome, time_ms, memory_kb, stdout_excerpt)
  SELECT owned.id, t.id, $4, $5, $6, CASE WHEN t.is_sample THEN $7 END
  FROM owned JOIN test_cases t ON t.id = $3 AND t.problem_version_id = owned.problem_version_id
  ON CONFLICT (judge_run_id, test_case_id) DO NOTHING
)
SELECT EXISTS (SELECT 1 FROM owned) AS owned;
```

Heartbeats, status changes and completion use the same `lease_token` condition. Zero rows, or `owned = false`, means the worker has lost ownership and must abort. The database itself drops output of hidden tests.

**Complete a run** (one fenced transaction): set `COMPLETED` and the verdict, clear the lease, insert `SKIPPED` rows, then update the current run:

```sql
UPDATE submissions s SET current_judge_run_id = n.id
FROM judge_runs n
WHERE n.id = $1 AND s.id = n.submission_id
  AND NOT EXISTS (
    SELECT 1 FROM judge_runs c
    WHERE c.id = s.current_judge_run_id
      AND (c.run_number >= n.run_number
           OR (n.verdict = 'IE' AND c.verdict IS DISTINCT FROM 'IE')));
```

An older run cannot replace a newer one, and an IE cannot replace a real verdict. The submission row is locked first, by its own statement, so concurrent rejudges finish one at a time and see each other. AC is refused if any test has no result.

**Retry** (one fenced transaction): delete partial results, set `QUEUED`, clear the lease, increment `lease_token`, and insert an outbox event with a delayed `next_attempt_at`. If no attempts remain, complete as IE instead. A worker that shuts down does the same without a delay and gives the attempt back.

**Reap:** the same as a retry, but the condition is an expired lease. The new `lease_token` shuts the old worker out at once.

**Rejudge** (one transaction): lock the problem, insert a batch, then a run and an outbox event for every submission to any version of the problem. Submissions with an unfinished run against the target version are skipped.

All lease comparisons use the database clock, so clock differences between hosts do not matter.
