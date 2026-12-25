# Implementation roadmap

## Rules for every milestone

- Only the active milestone's scope is built.
- It is complete only when its real test commands have run, with raw output shown, and every criterion is met.
- `pnpm typecheck`, `pnpm lint` and all earlier test suites must also pass.
- The user reviews and approves before the next milestone starts.

Each command is created in the milestone that first lists it. All of them exist.

## M1: C++20 execution engine

**Status:** complete, merged and tagged `m1-complete`.

**Scope:** pnpm workspace and tooling, `packages/shared`, `packages/judge-core`, `packages/runner`, the supervisor, the C++ sandbox image and the `arbiter-runner` CLI. No database, queue, API or UI.

**First step, a short experiment:** measure the memory baseline that container start-up adds to `memory.peak`, container start cost, and timing spread on fast and slow cores. If `memory.peak` is unsuitable for reporting, revise the design before continuing.

```
arbiter-runner run --language cpp20 --source main.cpp --tests ./tests \
  --time-limit-ms 1000 --memory-limit-mb 256 --json
```

**Acceptance criteria**
1. Fixtures produce AC, WA, TLE, MLE, RE and CE correctly in real Docker containers. IE is produced by a real fault, such as a missing image.
2. Every attack test in `execution-security.md` passes under `runc`.
3. Code compiles once per submission, and each test uses a new container.
4. Judging stops at the first failure and reports later tests as skipped.
5. No labelled containers or job directories remain after success, failure or interruption.
6. Verdict fixtures give the same result in 20 consecutive runs.
7. The experiment's results are recorded with commands and hardware.

```
pnpm test:unit
pnpm --filter @codearbiter/runner test:integration
pnpm --filter @codearbiter/runner test:security
```

The Docker suites build the sandbox image first. Set `JUDGE_CPUSET` to pin sandboxes to one core type.

## M2: Data and API

**Status:** complete, merged and tagged `m2-complete`.

**Scope:** `packages/database`, `apps/api`, development Compose file for PostgreSQL and Redis, auth, problems, versions, tests, submission creation and history, outbox rows. Submissions stay `QUEUED`.

**Acceptance criteria**
1. A forced failure at any step of submission creation leaves no partial rows.
2. Concurrent requests with one idempotency key create exactly one submission. Reuse with different content returns 422.
3. The database itself rejects changes to published versions and tests.
4. No response contains hidden test data, checked for every endpoint and role.
5. Users cannot read each other's submissions or use admin routes.
6. Sessions expire, logout invalidates them, and mutations from another origin are rejected.
7. Migrations apply cleanly to an empty database.

```
pnpm --filter @codearbiter/database test:integration
pnpm --filter @codearbiter/api test:integration
```

Tests use real PostgreSQL and Redis in containers.

## M3: Distributed judging

**Status:** complete, merged and tagged `m3-complete`.

**Scope:** `apps/judge-worker` (worker, publisher, reaper), leases and fencing, retries, rejudging, SSE.

**Acceptance criteria**
1. A submission made through the API reaches the correct verdict using real sandboxes.
2. Killing a worker with `SIGKILL` during compiling and judging still gives one final verdict and no duplicate results.
3. A paused worker that resumes after losing its lease cannot change any row.
4. Flushing Redis with submissions queued loses none of them.
5. Several publishers running together do not strand or skip events.
6. Infrastructure faults retry with backoff and end in IE. User verdicts use exactly one attempt.
7. Rejudging creates a new run, keeps the old verdict visible until it finishes, and never lets an older run win.
8. SSE delivers the final state even when Redis hints are lost.
9. A large rejudge does not block new submissions.
10. A worker removes containers and job directories left by an earlier worker that was killed with `SIGKILL`. M1 showed that the supervisor still stops such a container on time, but nothing removes it.

```
pnpm --filter @codearbiter/judge-worker test:integration
pnpm test:chaos
```

## M4: Web application

**Status:** complete, merged and tagged `m4-complete`.

**Scope:** `apps/web` for users and admins: auth, problem list and page, Monaco editor, live status, history, problem management, publishing, rejudging.

**Acceptance criteria**
1. A user can register, solve a problem, watch the status change and read the verdict.
2. Past submissions show their source and results.
3. An admin can create, publish, revise and rejudge a problem.
4. Reloading during judging restores the correct state.
5. Problem statements are sanitised, so Markdown cannot run scripts.
6. The web app contains no judging logic and no database access.

```
pnpm --filter @codearbiter/web exec playwright install chromium
pnpm --filter @codearbiter/web test:e2e
```

End-to-end tests run against the real API, worker and sandboxes.

## M5: Java, Python and gVisor

**Status:** complete, merged and tagged `m5-complete`.

**Scope:** two language adapters and images, language limit adjustments, `runsc` support, seccomp tightening where tests support it.

**First step:** answer the four gVisor questions in `execution-security.md`. Installing `runsc` changes the host's Docker configuration and needs the user's approval.

**Acceptance criteria**
1. Verdict fixtures pass for C++, Java and Python under both `runc` and `runsc`.
2. Every attack test passes for every language under both runtimes.
3. Java heap exhaustion is MLE and Python syntax errors are CE.
4. Measurement differences between runtimes are measured and documented.
5. The worker refuses to start in production without a working `runsc`.

```
pnpm --filter @codearbiter/runner test:integration
pnpm --filter @codearbiter/runner test:security
SANDBOX_RUNTIME=runsc pnpm --filter @codearbiter/runner test:integration
SANDBOX_RUNTIME=runsc pnpm --filter @codearbiter/runner test:security
```

**This milestone is the gate for public access.**

## M6: Observability, load and deployment

**Status:** implemented, awaiting the user's review.

**Scope:** Prometheus metrics, Grafana dashboards, k6 scenarios, production Compose, reverse proxy with TLS, off-host backups, operating guide.

**Acceptance criteria**
1. Dashboards show queue depth, time to verdict, verdicts, retries and outbox delay.
2. Load results are recorded with hardware, configuration, command and date, including where the system saturates.
3. Under overload the queue grows but no accepted submission is lost.
4. A backup is restored into a clean database and checked.
5. PostgreSQL, Redis, metrics and the Docker socket are not reachable from the internet.
6. A smoke test submits a program to the deployed instance and gets the right verdict. (Checked with the production images and Compose files on the development host. No public server exists yet.)

```
pnpm test:load
pnpm test:smoke
```

Buying a VPS, configuring a domain and opening registration are the user's actions.

## v1.1: Interface and problem set

**Status:** implemented, awaiting the user's review.

**Scope:** the look and layout of `apps/web`, a resizable problem workspace, starter templates, solved and attempted badges, submission filters, opening a past submission in the editor, and eight curated problems. No change to the runner, the supervisor, the sandbox images, the proxy or the judge worker.

**Acceptance criteria**
1. Every earlier browser test still passes. One assertion changed on purpose: a language without a draft now shows its template, not an empty editor.
2. The new problems' sample and hidden outputs agree with independent solutions, and C++, Java and Python solutions get AC under `runc` and `runsc`.
3. Seeding twice changes nothing, and an existing database only gains the new problems.
4. `apps/web` still passes its isolation lint rules and loads nothing from elsewhere.

```
pnpm --filter @codearbiter/database test:integration
pnpm --filter @codearbiter/api test:integration
pnpm --filter @codearbiter/web test:e2e
```

## Ideas outside the current scope

- **Problem tags and difficulty.** The list has neither, so it cannot be searched or sorted.

- **Pre-created containers.** M1 measured about 365 ms of container overhead per test. Creating the next container while the current one runs could hide part of it without reusing any container. Measure again on the production host first.

- **CPU time on a busy judge.** With four workers the same program is charged up to twice the CPU time. Test with one sandbox for each physical core, and with `runc`, to find the cause.
- **Alerts.** The dashboard has to be looked at. Prometheus could report old outbox events, IE verdicts and missing targets.
- **IPv6 visitors.** Needs client addresses that Docker does not hide, and rate limits by network (D62).
- **Judging on another host.** An escape from a sandbox would then not reach the database.
- **Smaller limit for sample tests.** A sample may be as large as any test (16 MiB), and the problem page returns every sample in full.
- **Docker outages.** While Docker is down, a worker still claims runs and uses up their attempts, so they end in IE after a few seconds of backoff. Pausing the worker until Docker answers would avoid that.
- **Cached test data.** A worker loads all tests of a version for every run. They never change, so it could keep recent versions in memory.

- **CPU time under gVisor.** Check whether a program can hide CPU time by sleeping around the 10 ms ticks, and whether the host's cgroup gives a better value.
- **Script policy.** The web app forbids framing but sets no `script-src`. A strict one needs a nonce on every request.
- **Uploading test files.** Admins type or paste test data, which does not suit the larger tests the API accepts, and a large sample is put whole into a text box.
- **Past rejudges.** No endpoint lists them, so the admin page follows only the rejudge it started (its ID is in the address).
- **Open result pages.** A page showing a final result does not learn of a rejudge started later until it is reloaded, because the event stream has ended.

## Requirement coverage

| Requirement | Document | Milestone |
|---|---|---|
| User and admin features | `PRD.md`, `api-contract.md` | M2 to M5 |
| Frozen stack | `engineering-decisions.md` | All |
| 3.1 Separation of concerns | `architecture.md` | M1 to M4 |
| 3.2 Async contract, outbox, idempotent processing | `architecture.md`, `data-model.md` | M2, M3 |
| 3.3 Database invariants | `data-model.md` | M2, M3 |
| 3.4 Execution invariants | `execution-security.md` | M1, M5 |
| 3.5 Errors and retries | `architecture.md` | M3 |
| Observability, load testing, deployment | `architecture.md` | M6 |
