# API contract

Base path `/api/v1`, JSON bodies, camelCase fields. Schemas live in `@codearbiter/shared` as Zod contracts used by both the API and the web app. Numeric limits here are proposed defaults and are configurable.

## Conventions

- **Auth:** an `HttpOnly` session cookie. No tokens in URLs or response bodies.
- **CSRF:** mutating requests must have an `Origin` header matching the configured site.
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
| 503 | `SERVICE_UNAVAILABLE` |

## Auth

| Method and path | Purpose | Success |
|---|---|---|
| `POST /auth/register` | `{ username, email, password }` | 201, sets cookie |
| `POST /auth/login` | `{ email, password }` | 200, sets cookie |
| `POST /auth/logout` | Deletes the session | 204 |
| `GET /auth/me` | Current user | 200 |

Login gives the same error for an unknown email and a wrong password.

## Problems

| Method and path | Purpose |
|---|---|
| `GET /problems` | List published problems |
| `GET /problems/:slug` | Statement, limits, languages and sample tests |

The response never includes hidden tests or how many there are.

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
- Source is limited to 64 KiB.
- Repeating a key with the same body returns the original submission with 202 and `Idempotent-Replay: true`. A different body returns 422.
- `JAVA` and `PYTHON` return `LANGUAGE_NOT_AVAILABLE` until M5.

### `GET /submissions`

The user's own submissions, newest first, with an optional `problemId` filter. Source is omitted.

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
- After a terminal state the server sends `end` and closes. **The client must then call `close()`**, because `EventSource` reconnects by default.
- A comment line is sent regularly to keep the connection alive.
- Responses set `Cache-Control: no-cache, no-transform` so proxies do not compress or buffer them.
- The API limits open streams per user. The page keeps at most one open, since HTTP/1.1 browsers allow few connections per origin.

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
| `POST /admin/versions/:id/publish` | Freeze the version and make it current |
| `POST /admin/problems/:id/unpublish` | Hide the problem |
| `POST /admin/problems/:id/rejudges` | Rejudge against the published version |
| `GET /admin/rejudges/:id` | Rejudge progress |

- Publishing requires a title, a statement, valid limits and at least one test.
- Changing a published version returns `VERSION_IMMUTABLE`.
- Each test input is limited to 16 MiB, each expected output to 8 MiB, and each version to 64 MiB in total.

## Operations

| Path | Purpose |
|---|---|
| `GET /healthz` | Process is running |
| `GET /readyz` | PostgreSQL is reachable. A Redis outage is reported as degraded, not as unready |
| `GET /metrics` | Prometheus metrics (M6) |

These are outside `/api/v1` and are not exposed by the public proxy.

Submissions need only PostgreSQL. If Redis is down, `POST /submissions` still succeeds and the outbox publishes later. Rate limiting then falls back to a stricter in-memory limit.
