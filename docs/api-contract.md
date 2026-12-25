# API contract

Base path `/api/v1`, JSON bodies, camelCase fields. Schemas live in `@codearbiter/shared` as Zod contracts used by both the API and the web app. Numeric limits here are proposed defaults and are configurable.

## Conventions

- **Auth:** an `HttpOnly` session cookie. No tokens in URLs or response bodies.
- **CSRF:** mutating requests must have an `Origin` header matching the configured site.
- **Bodies:** JSON, uncompressed. Unknown fields are rejected.
- **Request ID:** every response has `X-Request-Id`, which errors and logs repeat.
- **Pagination:** `?limit=20&cursor=...` returns `{ "items": [], "nextCursor": null }`.
- **Other users' submissions** return 404, not 403, so IDs reveal nothing.
- **Errors:**

```json
{ "error": { "code": "VALIDATION_FAILED", "message": "...", "details": [], "requestId": "..." } }
```

| Status | Codes |
|---|---|
| 400 | `VALIDATION_FAILED` |
| 401 | `UNAUTHENTICATED`, `INVALID_CREDENTIALS` |
| 403 | `FORBIDDEN`, `ORIGIN_REJECTED`, `REGISTRATION_DISABLED` |
| 404 | `NOT_FOUND` |
| 409 | `CONFLICT`, `VERSION_IMMUTABLE`, `DRAFT_EXISTS` |
| 413 | `PAYLOAD_TOO_LARGE` |
| 422 | `IDEMPOTENCY_KEY_REUSED`, `LANGUAGE_NOT_AVAILABLE`, `VERSION_NOT_PUBLISHABLE` |
| 429 | `RATE_LIMITED`, with `Retry-After` |
| 500 | `INTERNAL_ERROR` |
| 503 | `SERVICE_UNAVAILABLE` |

## Auth

| Method and path | Purpose | Success |
|---|---|---|
| `POST /auth/register` | `{ username, email, password }` | 201, sets cookie |
| `POST /auth/login` | `{ email, password }` | 200, sets cookie |
| `POST /auth/logout` | Deletes the session | 204 |
| `GET /auth/me` | Current user | 200 |

Login gives the same error for an unknown email and a wrong password. Both return `{ "user": { "id", "username", "email", "role", "createdAt" } }`, as does `GET /auth/me`.

- Usernames are 3 to 30 letters, digits, `_` or `-`, unique regardless of case. Passwords are 8 to 128 characters. Emails are stored in lower case.
- Registration returns `REGISTRATION_DISABLED` unless `REGISTRATION_ENABLED=true` (the launch gate in `PRD.md`).
- Registering or logging in replaces the session the browser already had.
- Login and registration are limited per address, and per address and email.

## Problems

| Method and path | Purpose |
|---|---|
| `GET /problems` | List published problems |
| `GET /problems/:slug` | Statement, limits, languages and sample tests |

Both show published problems only, for every role. Admins list the rest under `/admin/problems`. The response never includes hidden tests or how many there are.

For a signed-in user, each problem also has `userStatus`:

| Value | Meaning |
|---|---|
| `SOLVED` | One of the user's submissions, on any version, has a current run with verdict AC |
| `ATTEMPTED` | The user has submissions to it, but none of those |
| `null` | The user has not submitted to it |

Visitors, and requests with an ended session, get no `userStatus` field at all. A rejudge can turn `SOLVED` into `ATTEMPTED` and back.

`userStatus` and the filters below were added in 1.1. The contracts reject unknown fields, so the web app and the API must be upgraded together.

## Submissions

### `POST /submissions`

Requires an `Idempotency-Key` header.

```json
{ "problemId": "...", "language": "CPP20", "sourceCode": "..." }
```

Response `202 Accepted`:

```json
{ "submissionId": "...", "judgeRunId": "...", "status": "QUEUED" }
```

- The server selects the currently published version. The client cannot choose one.
- The key is 1 to 200 visible ASCII characters and belongs to the user.
- A replay returns the first run's current status. It works even if the problem has since been unpublished.
- Source is limited to 64 KiB.
- Repeating a key with the same body returns the original submission with 202 and `Idempotent-Replay: true`. A different body returns 422.
- `CPP20`, `JAVA` and `PYTHON` are available. A known language that is switched off returns 422 `LANGUAGE_NOT_AVAILABLE`.

### `GET /me/submissions`

The user's own submissions, newest first. Source is omitted. Optional filters, which can be combined:

| Query | Matches |
|---|---|
| `problemId` | Submissions to this problem, on any version |
| `verdict` | The verdict of the current run. Unfinished runs match none |
| `language` | `CPP20`, `JAVA` or `PYTHON` |

An unknown value returns 400. A cursor continues the list only with the same filters.

### `GET /submissions/:id`

```json
{
  "id": "...",
  "problem": { "id": "...", "slug": "two-sum", "title": "Two Sum" },
  "language": "CPP20",
  "sourceCode": "...",
  "status": "COMPLETED",
  "verdict": "WA",
  "verdictReason": null,
  "timeMs": 12,
  "memoryKb": 4096,
  "compileOutput": null,
  "rejudgeInProgress": false,
  "tests": [
    { "ordinal": 1, "sample": true, "outcome": "AC", "timeMs": 10, "memoryKb": 4096, "stdoutExcerpt": "3\n" },
    { "ordinal": 2, "sample": false, "outcome": "WA", "timeMs": 12, "memoryKb": 4096 },
    { "ordinal": 3, "sample": false, "outcome": "SKIPPED" }
  ],
  "createdAt": "..."
}
```

The values show the format and are not measurements.

### `GET /submissions/:id/events`

Server-Sent Events, authenticated by the session cookie.

```
event: submission
data: { ...the same view as above, without sourceCode... }

event: end
data: {}
```

- The first event is always the current state. Each later event replaces the previous one.
- The state is terminal when `status` is `COMPLETED` and `rejudgeInProgress` is false. The server then sends `end` and closes. **The client must then call `close()`**, because `EventSource` reconnects by default.
- A comment line is sent regularly to keep the connection alive.
- Responses set `Cache-Control: no-cache, no-transform` so proxies do not compress or buffer them.
- A stream that closes without `end` should be reopened, which `EventSource` does. This happens after 15 minutes, so that the session is checked again, and when the API restarts.
- The API limits open streams per user (5 in each API process) and answers `RATE_LIMITED` beyond that. The page keeps at most one open, since HTTP/1.1 browsers allow few connections per origin.

## What users can see

| Data | Sample test | Hidden test |
|---|---|---|
| Ordinal, outcome, time, memory | Yes | Yes |
| Input and expected output | Yes, on the problem page | **Never** |
| Program stdout | Capped excerpt | **Never** |
| Program stderr, exit code, signal | **Never** | **Never** |

A program can print its input or encode it in an exit code, so those fields would leak hidden tests. Outcome, time and memory can still leak a little information per submission. Rate limits slow this down but do not prevent it.

Compiler output is safe to show because the compile container holds only the user's source.

## Admin

All routes require the `ADMIN` role and are under `/admin`.

| Method and path | Purpose |
|---|---|
| `GET /admin/problems` | List all problems |
| `POST /admin/problems` | Create a problem with an empty draft |
| `GET /admin/problems/:id` | Problem and its versions |
| `POST /admin/problems/:id/versions` | Create a draft copied from the latest version |
| `GET /admin/versions/:id` | Version with its tests |
| `PATCH /admin/versions/:id` | Edit a draft's statement and limits |
| `POST /admin/versions/:id/test-cases` | Add a test to a draft |
| `PATCH /admin/test-cases/:id` | Edit a draft's test |
| `DELETE /admin/test-cases/:id` | Remove a draft's test |
| `POST /admin/versions/:id/publish` | Freeze the version and make it current. A published one is only made current again |
| `POST /admin/problems/:id/unpublish` | Hide the problem |
| `POST /admin/problems/:id/rejudge` | Rejudge all its submissions against the published version |
| `GET /admin/rejudges/:id` | Rejudge progress |
| `GET /admin/status` | Unfinished runs, outbox backlog, queue and live processes |

- Publishing requires a title, a statement, valid limits and at least one test.
- `POST /admin/problems` takes `{ slug, title? }`. `PATCH /admin/versions/:id` takes any of `title`, `statementMd`, `timeLimitMs`, `memoryLimitMb`. A test case is `{ isSample, input, expectedOutput }`, and `PATCH` takes any of those.
- Test data is UTF-8 text. The server numbers the tests, samples first.
- **Hidden tests are write-only, also for admins.** A version shows each test's ordinal, byte sizes and SHA-256, and the data of sample tests only. Making a hidden test a sample requires sending both texts again.
- Both rejudge routes return `{ id, problemId, targetVersionId, createdAt, total, completed, verdicts }`, where `verdicts` counts finished runs, such as `{ "AC": 3 }`. Starting one returns 202, or `CONFLICT` if the problem is not published. Submissions already waiting for the same version are not queued twice.
- `GET /admin/status` returns `{ runs, outbox, redis, workers, publishers }`. The last two are null without Redis. Queue counts are part of each publisher.
- Changing a published version returns `VERSION_IMMUTABLE`.
- Each test input is limited to 16 MiB, each expected output to 8 MiB, and each version to 64 MiB in total.

## Operations

| Path | Purpose |
|---|---|
| `GET /healthz` | Process is running |
| `GET /readyz` | `{ status, postgres, redis }`. 503 if PostgreSQL is unreachable. A Redis outage, or no Redis, is 200 with status `degraded` |

These are outside `/api/v1` and are not exposed by the public proxy. `GET /metrics` is served on a separate port (`METRICS_PORT`), and is off by default.

Submissions need only PostgreSQL. If Redis is down, `POST /submissions` still succeeds and the outbox publishes later. Rate limiting then falls back to a stricter in-memory limit.
