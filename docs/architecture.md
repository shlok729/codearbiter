# Architecture

## Overview

```
Browser
  |
Reverse proxy (one origin)
  |-- /        -> web  (Next.js, no judging logic)
  `-- /api/v1  -> api  (Express control plane)
                   |
                   v
              PostgreSQL  <---- fenced writes -----------+
                   |                                     |
                   v                                     |
           publisher + reaper                            |
                   |                                     |
                   v                                     |
             Redis / BullMQ  ------------------->  judge-worker
                   ^                                     |
                   `--- pub/sub status hints ------------+
                                                         |
                                                         v
                                              Docker sandbox containers
```

PostgreSQL is the source of truth. Redis holds only rebuildable state: jobs, status hints and rate-limit counters.

## Components

| Path | Responsibility | Must not |
|---|---|---|
| `apps/web` | User and admin interface | Contain judging logic or access the database |
| `apps/api` | Auth, validation, REST, SSE | Execute submitted code or reach the Docker socket |
| `apps/judge-worker` (worker) | Claim runs, call the runner, store results | Serve public traffic |
| `apps/judge-worker` (publisher) | Publish outbox events and run the reaper | Execute submitted code or reach the Docker socket |
| `packages/database` | Prisma schema, migrations, claim and fencing helpers | Contain HTTP or judging logic |
| `packages/shared` | Types, Zod contracts, enums | Depend on other workspace packages |
| `packages/judge-core` | State machine, comparator, verdict rules | Perform I/O |
| `packages/runner` | Sandbox orchestration, language adapters, `arbiter-runner` CLI | Access the database or Redis |
| `docker/sandboxes/{cpp,java,python}` | Sandbox images | Contain secrets |
| `docker/sandbox-config` | Seccomp profile and supervisor source | |

The worker and publisher share one image and codebase but run as separate processes, so a busy worker cannot delay publishing.

## Submission flow

1. `POST /api/v1/submissions` validates the request and resolves the currently published version.
2. One PostgreSQL transaction inserts `submissions`, `judge_runs` and `outbox_events`. The API returns 202.
3. The publisher claims due outbox rows with `FOR UPDATE SKIP LOCKED`, adds a BullMQ job, and marks the row `PUBLISHED`.
4. The job payload is only `{ submissionId, judgeRunId, outboxEventId }`. Its ID is `${judgeRunId}_${outboxEventId}`.
5. The worker claims the run in PostgreSQL. If the run is complete or has a live lease, the job ends without work.
6. The worker loads the source and tests, compiles once, and runs tests in order until one fails.
7. A final transaction stores the verdict, marks remaining tests `SKIPPED` and updates the submission's current run.

Test data for published versions is immutable, so workers may cache it by version ID.

## State machine

| From | To | When |
|---|---|---|
| `QUEUED` | `COMPILING` | A worker claims the run |
| `COMPILING` | `JUDGING` | Compilation succeeds |
| `COMPILING` | `COMPLETED` | CE |
| `JUDGING` | `COMPLETED` | All tests pass, or one fails |
| `COMPILING`, `JUDGING` | `QUEUED` | Infrastructure error or expired lease, with attempts left |
| `COMPILING`, `JUDGING` | `COMPLETED` | Infrastructure error or expired lease, with no attempts left (IE) |

A worker may also claim a run directly from an expired lease, which returns it to `COMPILING`.

`verdict` is separate from `status` and is set only when the status is `COMPLETED`.

## Reliability

**Delivery is at-least-once.** A job may be delivered or executed more than once. Results stay correct because claims are conditional, writes are fenced and results are unique per run.

**Leases.** A claim increments `lease_token` and `attempt` and sets `processing_lease_until`. The worker renews the lease with a heartbeat. If a renewal finds that the lease is gone, or none succeeds for a whole lease, the worker aborts and kills that run's containers.

**Retries.** PostgreSQL owns them. On an infrastructure error the worker returns the run to `QUEUED` and inserts an outbox event whose `next_attempt_at` applies exponential backoff with jitter. After `max_attempts`, the run completes as IE. BullMQ's own retries are off. A worker that is shut down gives its run back without using an attempt.

**Reaper.** It runs in the publisher process, periodically, and handles two cases:
- An expired lease in `COMPILING` or `JUDGING`: re-dispatch, or complete as IE if attempts are used up.
- A `QUEUED` run with no pending outbox event and no live BullMQ job: re-dispatch.

It also prunes expired sessions and old outbox events.

**Sweeping.** Only workers can reach Docker, so they remove what dead workers left. At startup a worker removes every container under its own `WORKER_ID`. Then it periodically removes containers and job directories whose lease token is no longer current. Runs that its database does not know are left alone.

### Failure handling

| Failure | Outcome |
|---|---|
| API crashes before commit | Nothing is stored; the client retries with the same idempotency key |
| API crashes after commit | The submission proceeds; a retry returns the same submission |
| Publisher crashes after enqueueing, before marking | The event is published again; the duplicate job has the same ID or fails to claim |
| Worker crashes mid-run | The lease expires, then the reaper re-dispatches |
| Worker stalls, then resumes | Its token is stale, so its writes affect no rows |
| Redis loses all data | Queued runs are re-dispatched by the reaper |
| PostgreSQL is unavailable or hangs | The API returns 503, after 20 s if it hangs; workers cannot renew leases, so they abort. Their runs are judged again later |
| Docker is unavailable | Infrastructure retry, then IE |

BullMQ requires Redis to use `maxmemory-policy=noeviction`. AOF persistence reduces recovery work but is not needed for correctness.

## Live updates

The browser opens an `EventSource` on the submission. The API registers for Redis hints, then sends a snapshot from PostgreSQL, so no change falls between the two. Each API process has one Redis subscription, shared by its streams. A hint only prompts another PostgreSQL read. A slow fallback poll covers lost hints. Each event holds the full current view, so no replay is needed. A stream ends when the run is complete and no rejudge is under way.

The proxy must not buffer or compress the event stream.

## Web security

- One origin for web and API avoids CORS and keeps session cookies simple. Without a reverse proxy, as in development, a route handler in the web app streams `/api/v1` to the API (D39).
- Sessions use random opaque tokens in `HttpOnly`, `Secure`, `SameSite=Lax` cookies. Only a hash is stored.
- Passwords use argon2id. Mutating requests must pass an `Origin` check.
- Login, registration and submission are rate limited. Counters live in Redis, and each API process falls back to a stricter limit of its own without it.
- The API checks, in order: origin, session and role, rate limit, and only then reads the body.
- Every response is validated against its strict contract before it is sent. ESLint forbids `apps/api` from importing the runner or `child_process`.

## Deployment (v1)

One VPS runs everything with Docker Compose. Steps are in `deployment.md`.

- **The worker's Docker access is equivalent to root on the host.** A worker compromise is a host compromise. Only the worker gets the socket.
- **A sandbox escape would expose the database too.** So gVisor is required in production, the VPS hosts nothing else, and backups are stored elsewhere.
- PostgreSQL, Redis and metrics endpoints are not reachable from the internet.
- CPUs are split between judging (`JUDGE_CPUSET`) and other services (Compose `cpuset`). Sandboxes are not children of the worker's container, so its `cpuset` does not apply to them.
- If the worker runs in a container, its job directory must be mounted at the same path as on the host. The Docker daemon resolves bind mounts using host paths.

- The runner drives Docker through its CLI, not the Engine API (D21), so the worker's image needs the `docker` client.
- Behind a proxy, the API needs `TRUSTED_PROXY_HOPS` set, or every client shares one rate limit.

Workers need only PostgreSQL, Redis and Docker addresses, so moving them to another host later is a configuration and network change.

## Observability

- **Logs:** pino JSON with `requestId`, `submissionId`, `judgeRunId` and `attempt`. No source code, test data or credentials. Database errors are logged by code only, because their messages can quote whole rows.
- **Status:** workers and publishers write heartbeats to Redis, which expire. `GET /admin/status` shows them with counts from PostgreSQL. Each process can also serve `/healthz` on `127.0.0.1` (`HEALTH_PORT`).
- **Metrics:** Prometheus scrapes each process on an internal port. Names start with `codearbiter_`. `docker-compose.observability.yml` adds Prometheus, Grafana and a dashboard.

| Process | Metrics |
|---|---|
| API | `http_request_duration_seconds` by route pattern, `http_errors_total`, `rate_limited_total`, `event_streams` |
| Worker | `verdicts_total`, `time_to_verdict_seconds`, `queue_wait_seconds`, `sandbox_start_seconds`, `sandbox_execute_seconds`, `active_runs`, `worker_capacity`, `infrastructure_failures_total`, `fenced_writes_total` |
| Publisher | `outbox_events`, `outbox_oldest_due_seconds`, `unfinished_runs`, `queue_jobs`, `reaped_leases_total`, `recovered_jobs_total`, and the verdict metrics for runs that the reaper ends as IE |

Labels never hold IDs, addresses or anything else a client chose. Counters start at zero with each process and are only for watching. PostgreSQL has the exact history. A verdict is counted after it is stored.
