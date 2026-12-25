# CodeArbiter

A distributed online judge. Users submit C++20, Java or Python programs. CodeArbiter compiles and runs them against hidden tests in isolated gVisor containers, and streams the verdict to the browser as it happens.

The project is about three hard parts of that sentence: **running hostile code safely**, **never losing or double-counting a submission**, and **measuring honestly**.

```mermaid
flowchart LR
  browser([Browser]) -->|HTTPS| caddy[Caddy]
  caddy -->|/| web[web<br>Next.js]
  caddy -->|/api/v1, SSE| api[api<br>Express]
  web --> api
  api -->|submission + run + outbox event,<br>one transaction| pg[(PostgreSQL<br>source of truth)]
  pg --> publisher[publisher + reaper]
  publisher -->|jobs: IDs only| redis[(Redis<br>BullMQ)]
  redis --> worker[judge-worker × N]
  worker -->|writes fenced by lease token| pg
  worker -.->|status hints| redis
  redis -.-> api
  worker -->|one new container<br>per compile and per test| sandbox[[gVisor sandboxes<br>supervisor as PID 1]]
```

## What is interesting here

### Running hostile code

- **A small C17 supervisor is PID 1 in every sandbox.** Submitted code runs as the same unprivileged user as anything that could measure it, so `/usr/bin/time` could be tampered with. The supervisor is protected, enforces the limits itself and reports over a private channel.
- **gVisor is mandatory in production.** The worker refuses to start without it, and rejects a report from a sandbox that ran on another runtime.
- **gVisor broke assumptions that hold on Linux.** Its PID 1 can be killed from inside, it has no `memory.peak`, and a fork bomb could crash the sandbox. Each was found by experiment, fixed, and has an attack test. For example, a seccomp filter now blocks every route we found to signal the supervisor.
- **Each test runs in a new container** with no network, no capabilities, a read-only root and no writable host path.
- **Expected outputs never enter a container.** Hidden tests are write-only, even for admins: no response can return them.

### Not losing work

- **Transactional outbox.** A submission, its run and its dispatch event are stored in one transaction. Redis can be wiped at any moment, and the queued runs are dispatched again.
- **Leases with fencing tokens.** Every write by a worker must present its token. A worker that was frozen and wakes up after losing its lease cannot change a single row.
- **A reaper** picks up runs whose worker died. Delivery is at-least-once and processing is idempotent. The project does not claim exactly-once.
- **User verdicts are never retried.** Only failures of the judge are, and then they end as IE, not as the user's fault.

### Measuring honestly

- Time is CPU time from the cgroup, without the supervisor's own share. Known inaccuracies are [written down](docs/execution-security.md#measurement).
- Every number in this repository has a command, a machine and a date. What was not checked is marked as unverified.

The reasoning, including rejected options and costs, is in [engineering decisions](docs/engineering-decisions.md). Real bugs and how they were found are in the [debugging log](docs/debugging-log.md).

## Benchmarks

Real programs in three languages, through the whole production stack with gVisor. Two values are two runs.

| Workers | Verdicts per minute, saturated | Time to verdict at 10 submissions a minute, p50 / p95 / p99 |
|---|---|---|
| 1 | 29.3, 29.2 | 2.1 / 3.4 / 4.5 s |
| 2 | 63.2, 61.8 | 2.6 / 4.4 / 19.5 s, 2.0 / 3.3 / 3.5 s |
| 4 | 87.6, 80.5 | 2.0 / 3.3 / 3.4 s |

- **Overload:** 200 submissions within a second were all accepted and all judged.
- **gVisor** cost about a quarter of the throughput compared with `runc`.
- **A busy judge is less fair.** With four workers on four physical cores, the same Java or Python program was charged up to twice the CPU time.
- The 19.5 s comes from one stall, which held up at least two submissions and did not happen again. Its cause is unknown.

Measured on 2026-12-25 on a laptop (i7-13620H, mains power) with `pnpm test:load`. The method, the raw output and what is still unexplained are in [benchmarks](docs/benchmarks.md).

## Tests

Results of 2026-12-25 on Linux 6.17 with Docker 29.10 and gVisor `release-20261224.0`. Nothing that touches Docker, PostgreSQL or Redis is mocked.

| Suite | Command | Passed |
|---|---|---|
| Unit | `pnpm test:unit` | 188 |
| Database: constraints, claims, fencing, timeouts | `pnpm --filter @codearbiter/database test:integration` | 66 |
| API: auth, leaks, idempotency, streams, outages | `pnpm --filter @codearbiter/api test:integration` | 61 |
| Worker: real judging from submission to verdict | `pnpm --filter @codearbiter/judge-worker test:integration` | 26 |
| Chaos: killed and frozen processes, wiped Redis | `pnpm test:chaos` | 13 |
| Runner: verdicts and measurement | `pnpm --filter @codearbiter/runner test:integration` | 88 under `runc`, 88 under `runsc` |
| Sandbox attacks | `pnpm --filter @codearbiter/runner test:security` | 72 under `runc`, 72 under `runsc` |
| Browser, against the real stack | `pnpm --filter @codearbiter/web test:e2e` | 16 |
| Production stack | `pnpm test:smoke` | all checks |

Set `SANDBOX_RUNTIME=runsc` for gVisor, and `JUDGE_CPUSET` to keep sandboxes on cores of the same speed.

## Quick start

For development on Linux with cgroup v2. You need Docker, Node 22.18 or later and pnpm (through Corepack).

```
pnpm install
cp .env.example .env              # then set the passwords, as the comments explain
docker compose up -d --wait       # PostgreSQL and Redis
pnpm sandbox:build
pnpm db:migrate && pnpm db:seed   # the admin and four starter problems
```

Then start each of these in its own terminal, and open <http://localhost:3000>:

```
pnpm api
pnpm judge:publisher
pnpm judge:worker
pnpm web
```

This uses `runc`, which shares the host's kernel, so submit only code that you trust. For gVisor, [install `runsc`](docs/deployment.md#1-prepare-the-host) and set `SANDBOX_RUNTIME=runsc`.

You can also judge a file without any server:

```
pnpm arbiter-runner run --language cpp20 --source main.cpp --tests ./tests \
  --time-limit-ms 1000 --memory-limit-mb 256 --json
```

## Production

`docker-compose.prod.yml` runs everything on one server behind Caddy, and `docker-compose.observability.yml` adds Prometheus and a ready-made Grafana dashboard. See [deployment](docs/deployment.md), which covers setup, backups, restoring and updates.

```
scripts/build-images.sh
pnpm test:smoke
```

The smoke test starts the whole production stack under a name of its own, submits programs through Caddy, checks the metrics, and restores a backup.

## Limitations

- **It has not run on a public server yet.** Certificates, the firewall and off-host backups are documented but untested.
- **gVisor lowers the risk of an escape; it does not remove it.** Everything runs on one host, so an escape would reach the database. No test here attacks gVisor or the kernel itself.
- Under gVisor, memory is sampled every 5 ms, so a short spike of less than 64 MiB over the limit can go unnoticed. CPU time moves in steps of 10 ms.
- CPU time grows when the judge is busy, so time limits need a margin.
- Judging stops at the first failing test. There are no custom checkers, interactive problems, partial scores or contests.
- No email verification, no password reset by users and no alerting.

## Repository

| Path | Purpose |
|---|---|
| `apps/web` | Next.js interface with the Monaco editor. No judging logic, no database access |
| `apps/api` | Express API: auth, problems, submissions, event streams. Never runs submitted code |
| `apps/judge-worker` | Worker, and the publisher with the reaper |
| `packages/runner` | Sandbox orchestration, language adapters, `arbiter-runner` CLI |
| `packages/judge-core` | Verdict rules and output comparison, without I/O |
| `packages/database` | Prisma schema, migrations, claims and fencing |
| `packages/shared` | Zod contracts used by all of the above |
| `docker` | Sandbox images, supervisor and seccomp profile |
| `benchmarks`, `experiments` | Load tests, and the measurements behind design decisions |

Documents: [requirements](docs/PRD.md) · [architecture](docs/architecture.md) · [data model](docs/data-model.md) · [API](docs/api-contract.md) · [execution security](docs/execution-security.md) · [deployment](docs/deployment.md) · [benchmarks](docs/benchmarks.md) · [roadmap](docs/implementation-roadmap.md)

## License

[MIT](LICENSE)
