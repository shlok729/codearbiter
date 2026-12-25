# Engineering decisions

Each entry gives the decision, why it was made, what else was considered and what it costs. Add new entries rather than rewriting old ones. If a decision is replaced, mark it as superseded.

## Choices made by the project owner (2026-12-23)

### D1. Stop at the first failing test
**Why:** a slow solution would otherwise use a full time limit on every test.
**Alternative:** run every test and show a passed count.
**Cost:** users see only the first failure.

### D2. One VPS for v1
**Why:** lower cost and simpler operation.
**Alternative:** a separate judge host, which contains an escape better.
**Cost:** a sandbox escape can reach the database. Mitigated by D3, off-host backups and hosting nothing else there.

### D3. Public access only after M5
**Why:** `runc` alone is not a sufficient boundary for strangers' code.
**Alternatives:** invite-only access, or never deploying.
**Cost:** no public demo until late in the project.

## Changes to the original specification

### D4. Job ID is `${judgeRunId}_${outboxEventId}`
**Why:** the suggested `${submissionId}:${judgeRunId}` throws `Custom Id cannot contain :` (checked in BullMQ 6.9.0, `classes/job.js`). Also, a fixed ID per run would block re-dispatch while an old job is retained.
**Cost:** none significant.

### D5. A separate `judge_runs` table holds status and lease
**Why:** a submission can be judged several times. With this state on `submissions`, a rejudge would erase the previous result and mix up lease tokens.
**Alternative:** keep one row and overwrite it.
**Cost:** one more join, and rules for choosing the current run.

### D6. Rejudging targets a newer version
**Why:** versions are immutable, so changed tests mean a new version. The run records the version judged and the submission records the version submitted against.
**Alternative:** let published tests change, which would make old verdicts impossible to explain.
**Cost:** a submission may be judged against a version its author never saw. The API can show this.

### D7. A C supervisor runs as PID 1
**Why:** `/usr/bin/time` and similar tools run as the same user as the submission, which could overwrite their results.
**Alternatives:** a root supervisor that drops privileges, which conflicts with `--user` and `--cap-drop=ALL`; host-side cgroup reads, which race with container removal; `nsjail` or `isolate`, which are proven but need extra privileges inside Docker.
**Cost:** security-sensitive C code to write and test. Keep it small and without dependencies.

### D8. A reaper recovers stranded runs
**Why:** the outbox covers publishing only. Nothing else in the specification recovers a crashed worker's run or a job lost from Redis.
**Cost:** a periodic task, and occasional duplicate dispatches that claims make harmless.

### D9. PostgreSQL owns retries
**Why:** two retry counters would disagree, and BullMQ's is lost with Redis.
**Alternative:** BullMQ `attempts` with backoff.
**Cost:** backoff is implemented in the outbox.

### D10. The publisher is a second entrypoint in `apps/judge-worker`
**Why:** the specification calls it both a service and a module. This gives a separate process without another package.
**Cost:** the worker and publisher deploy from the same image.

### D11. Output overflow is RE with reason `OUTPUT_LIMIT`
**Why:** the verdict list is fixed, and WA would misrepresent output that was never fully read.
**Cost:** users must read the reason to tell it from a crash.

## Technology choices

### D12. Pin Prisma 7.10.1
**Why:** on 2026-12-23 npm's `latest` was 8.0.1 for `prisma` and 7.10.1 for `@prisma/client`. Prisma 8 uses a different set of packages, and Prisma's status page still described it as a release candidate.
**Cost:** a later migration. Raw SQL for critical queries limits how much depends on Prisma.

### D13. Node 22
**Why:** it is installed and still supported.
**Cost:** it is the oldest supported LTS line, with 24 and 26 available. Upgrade before its end of life.

### D14. Slim sandbox images and Docker's default seccomp profile
**Why:** the development host has limited disk space, and custom profiles break easily.
**Cost:** more system calls are allowed than strictly necessary.

### D15. Same-origin web and API
**Why:** `EventSource` and cookies work without CORS.
**Cost:** a reverse proxy is needed in production.

### D16. Test data in PostgreSQL
**Why:** transactions, backups and immutability cover it with no extra service.
**Alternative:** object storage.
**Cost:** a larger database, so sizes are capped.

## Where the design may be more than needed

### D17. Redis, BullMQ and the outbox
**The simpler option:** workers could claim `judge_runs` directly with `FOR UPDATE SKIP LOCKED`. PostgreSQL already holds the state, leases and retries, so this would remove the outbox, the publisher and most of the reaper. It would probably handle v1 traffic.
**Decision:** keep the specified design. The stack is frozen and the project aims to explore distributed processing. BullMQ also adds prioritisation and worker concurrency controls.
**Cost:** more moving parts and failure cases, which M3 must test. If M3 becomes a struggle, this is the first thing to reconsider.

### D18. A new container for every test
**The simpler option:** one container per submission, with a new process per test.
**Decision:** keep the specified isolation, which stops one test affecting another.
**Cost:** start-up time per test. M1 measured about 365 ms on the development laptop on battery (`debugging-log.md`), so it does dominate for small programs: 50 tests would spend about 18 s on containers. Pre-created containers are recorded in the roadmap as the first option.

### D19. SSE
**The simpler option:** poll the submission every second or two.
**Decision:** keep SSE as specified, but treat Redis messages only as hints. Polling remains an easy fallback.
**Cost:** long-lived connections and proxy configuration.

## M1 implementation choices

### D20. TypeScript runs directly, without a build step
**Why:** Node 22.18 and later strip types natively, so packages export their `.ts` sources. There is no output to keep in sync.
**Cost:** only erasable syntax (no `enum` or parameter properties), which `erasableSyntaxOnly` enforces. The web app in M4 will need to transpile workspace packages.

### D21. The runner uses the Docker CLI: create, start, then remove
**Why:** no dependency, and separate steps make cleanup reliable. The container's name is known before anything can be interrupted, and Docker's errors cannot be mixed up with the program's.
**Alternatives:** the Engine API, which saves process start-ups but needs stream handling code; `docker run --rm`, which removes the container before its OOM flag can be read.
**Cost:** three CLI processes per container.

### D22. C++ programs are linked statically
**Why:** dynamic loading took about 1.4 ms of CPU time that would count as the program's own. The memory difference was within noise.
**Cost:** artifacts of about 1.8 MB instead of 14 KB.

### D23. Report `memory.peak` unchanged
**Why:** M1 measured a floor of about 5 MiB and an overhead of about 2 MiB, both varying between runs. Subtracting an estimate would replace a true upper bound with a guess.
**Alternative:** `memory.current` sampling, which misses short peaks.
**Cost:** small programs all show about 5 MiB.

### D24. The seccomp profile protects the supervisor's scheduling and limits
**Why:** the program shares the supervisor's uid and could otherwise starve it of CPU time (`debugging-log.md`). Docker's default profile (moby/profiles `9ee3204`) is unchanged except that `prlimit64`, `setpriority` and four `sched_set*` calls work only on the calling process.
**Cost:** calls that name another thread by ID, such as `pthread_setaffinity_np`, fail with `EPERM`. Ordinary solutions do not need them.

### D25. TypeScript 6.0
**Why:** on 2026-12-23 npm's `latest` was 7.1.2, but typescript-eslint 8.77.0 supports only versions below 6.1.
**Cost:** upgrade once typescript-eslint supports 7.

## M2 implementation choices

### D26. Prisma's `prisma-client` generator, with a driver adapter
**Why:** it emits TypeScript that runs under Node's type stripping (D20), checked with `tsc` and by loading it. Prisma 7 connects through `@prisma/adapter-pg`.
**Cost:** the client is generated on install into a git-ignored folder.

### D27. Hidden tests are write-only, even for admins
**Why:** no response may carry hidden data, for any role. A stolen admin session cannot read tests out.
**Alternative:** let admins download hidden tests, which authoring tools often allow.
**Cost:** admins must keep their own copy. Sizes and SHA-256 let them check what is stored.

### D28. Responses are validated against strict contracts
**Why:** a query that selects too much then causes a 500, not a leak.
**Cost:** a small amount of work per response, and contracts must change with the views.

### D29. Sessions and password hashing without a framework
**Why:** a 256-bit random token stored as SHA-256 is small enough to own. Passwords use argon2id at 19 MiB, 2 iterations (the OWASP minimum) through `@node-rs/argon2`, which ships prebuilt binaries.
**Cost:** sessions expire after a fixed time and are not extended by use.

### D30. `rate-limiter-flexible` with an in-memory fallback
**Why:** submissions must keep working when Redis is down (the API contract).
**Cost:** without Redis each process counts separately, so the limit is halved.

### D31. Integration tests use the Docker CLI, not Testcontainers
**Why:** the runner already drives Docker this way, and it adds no dependency. Each test file gets a database cloned from a migrated template.
**Cost:** about a hundred lines of helper code.

## M3 implementation choices

### D32. The publisher and reaper are one process, without Docker access
**Why:** both only move work between PostgreSQL and Redis. Any number can run, because every step uses `SKIP LOCKED` or a guarded write.
**Cost:** containers of dead workers can only be removed by other workers (D33).

### D33. Orphans are recognised by lease token
**Why:** containers and job directories carry their run ID and lease token. Any worker can compare them with PostgreSQL, so cleanup does not wait for the dead worker to return.
**Alternative:** cleaning up by `WORKER_ID` only, which never finishes if that worker does not come back. It is still done at startup, because it is faster.
**Cost:** a program can read its run ID and token from its mount paths. Neither is secret or usable from a sandbox.

### D34. Shutting down gives the attempt back
**Why:** otherwise three deployments during one long run would give IE.
**Cost:** a run could be passed on without limit if workers restarted constantly.

### D35. Heartbeats and queue counts travel through Redis
**Why:** they are rebuildable, and the API stays free of BullMQ and of any path to the worker.
**Cost:** `GET /admin/status` cannot show them during a Redis outage, and queue counts are up to one heartbeat (5 s) old.

### D36. A submission view is read in one `REPEATABLE READ` transaction
**Why:** with separate queries, a rejudge finishing between them could show the old verdict as final, and the event stream would end on it. Found by reasoning; not reproduced.
**Cost:** two more round trips per view.

### D37. `judge()` reports progress to an observer
**Why:** the worker must store each transition and result as it happens. The runner keeps the only judging loop and still knows nothing about the database.
**Alternative:** a second loop in the worker, built from `compileProgram` and `runProgram`.
**Cost:** judging waits for each database write.

### D38. BullMQ 6.9.0 without its native addon
**Why:** it is the version checked for D4. `msgpackr-extract` would run an install script, and is an optional speed-up.
**Cost:** slower encoding, which does not matter for jobs of three IDs.

## M4 implementation choices

### D39. A route handler proxies `/api/v1`, not a Next.js rewrite
**Why:** measured on 2026-12-24 with Next 16.5.3 under `next start`, a rewrite passed every stream check: events arrived one at a time, headers were unchanged, an idle stream lasted 35 s and closed tabs freed their API slots. It failed one other: the destination is fixed by `next build`, so a build could not be pointed at another API. The handler passed the same checks and reads `API_URL` at run time.
**Cost:** about a hundred lines, with a header allowlist that must grow when the API gains a header. Next compresses the handler's JSON replies; event streams are left alone because of `no-transform`.

### D40. The web proxy does not forward `X-Forwarded-For`
**Why:** a client can send that header itself, and rate limits would then trust it.
**Cost:** behind the web app's proxy every visitor has the web server's address, so the per-address login limits are shared. This suits local use. In production the reverse proxy sends `/api/v1` straight to the API (`architecture.md`), and M6 must set it up that way.

### D41. The web app listens on the loopback address only
**Why:** `next dev` and `next start` listen on every interface by default, which would offer a `runc`-only judge to the local network before the launch gate (D3).
**Cost:** other devices cannot reach it.

### D42. Monaco is used directly, without `@monaco-editor/react`
**Why:** that wrapper is documented to load Monaco from a CDN by default (not checked here). Importing the editor core, its features and C++ highlighting keeps everything on our origin, which was checked.
**Cost:** a small component of our own. The editor reads its text with `\n` line endings on every system (`debugging-log.md`).

### D43. `@next/eslint-plugin-next` and `eslint-plugin-react-hooks` without `eslint-config-next`
**Why:** the config also brings `eslint-plugin-react` 7, which was not expected to work with ESLint 10 (not tried).
**Cost:** the React and accessibility rules of that config do not run.

### D44. Statements show no images and no raw HTML
**Why:** an image on another site would tell it who reads a problem, and raw HTML could run scripts.
**Cost:** problems cannot include diagrams.

### D45. Drafts are kept in `localStorage`, keyed by problem and language
**Why:** as specified, and code survives a reload and a lost session.
**Cost:** people sharing a browser profile see each other's drafts, and logging out keeps them.

### D46. The end-to-end stack is started by a program in `apps/judge-worker/test`
**Why:** `apps/web` may not import the database or runner packages, even in tests. Playwright runs the launcher as a process and reads where the servers are.
**Cost:** the web tests depend on another package's test support, and ESLint lets `apps/web/e2e` alone use `child_process`.

## M5 implementation choices

Numbers behind these are in `debugging-log.md` (2026-12-24).

### D47. Under gVisor the supervisor enforces memory by sampling
**Why:** gVisor has no `memory.peak` or OOM events inside the sandbox, and reaching the host's limit kills the supervisor with the program. The host's limit is 64 MiB higher, as a backstop.
**Alternative:** the peak resident size from `wait4`. It is exact for touched memory, but gVisor counted 272 MiB for a program that touched 1 MiB spread over 256.
**Cost:** a short spike of less than 64 MiB over the limit can go unnoticed.

### D48. A seccomp filter protects PID 1, under both runtimes
**Why:** gVisor lets a program kill or freeze PID 1. The filter needs no host setting and cannot be forgotten in a deployment.
**Alternative:** gVisor's `--signal-unkillable-policy=linux`, as a second layer. Not tested.
**Cost:** a list of signal routes that must be complete. A route we missed gives IE, not a forged verdict.

### D49. Process limits under gVisor use `RLIMIT_NPROC`
**Why:** gVisor's own threads count towards `--pids-limit`, and a fork bomb that reaches it crashes the sandbox. Under `runc` the same limit would count all containers of the user together, so `--pids-limit` stays there.
**Cost:** two mechanisms, kept together in `runtime.ts`.

### D50. The Java heap gets the whole memory limit
**Why:** chosen by the project owner. A problem's limit then means the same data size as in C++.
**Cost:** the container gets 160 MiB more, and reported memory can exceed the problem's limit.

### D51. Fixed start-up allowances, no multipliers
**Why:** chosen by the project owner. Start-up is a fixed cost that can be measured. A multiplier would be a guess about each program.
**Cost:** problem authors must allow for slower languages. The allowances come from one laptop and should be measured again on the production host.

### D52. The Java stack is 16 MiB
**Why:** a 64 MiB stack gave recursion of 2 million frames, but an uncaught overflow then needed up to 493 MiB and 2.4 s of CPU time under gVisor, which turned RE into MLE. 16 MiB allows about 450,000 small frames.
**Cost:** deeper recursion needs a thread with a larger stack.

### D53. The compile limit is 30 s of CPU time, up from 10 s
**Why:** a valid C++ program using many standard headers needed 7 s under `runc` and 14 s under gVisor.
**Cost:** a compile bomb holds a worker slot for longer.

### D54. A probe runs in every image before the worker takes work
**Why:** a wrong runtime or broken image would otherwise turn submissions into IE one at a time.
**Cost:** a few containers at every start.

### D55. The supervisor's own CPU time is not charged to the program
**Why:** its polling counted towards the program. Under gVisor an idle program reached a 200 ms limit on CPU time.
**Cost:** one more clock read per check.

## M6 implementation choices

### D56. Two time limits on database queries in the API
**Why:** PostgreSQL's `statement_timeout` (15 s) stops slow statements. It does nothing when the server itself hangs: with the server frozen, a query with a 2 s limit was still waiting after 12 s. The driver therefore also stops waiting after 20 s. Both give 503.
**Alternative:** only `statement_timeout`, as first planned.
**Cost:** a large rejudge must fit into 15 s as well. Workers and the publisher have no limits, because they move large tests and rely on leases.

### D57. No `flush_interval` for event streams in Caddy
**Why:** Caddy already passes `text/event-stream` on at once. Its documentation says that `flush_interval -1` also keeps the request to the API open after the browser leaves, so closed tabs would use up a user's streams. The smoke test checks both.
**Cost:** none known.

### D58. Metrics have ports of their own
**Why:** a mistake in the proxy configuration cannot publish them. They listen on loopback by default, and on an internal Docker network in production.
**Alternative:** `/metrics` on the API's port, blocked in the proxy.
**Cost:** one more port for each process.

### D59. `@prometheus-io/client` instead of `prom-client`
**Why:** npm marks `prom-client` as deprecated and names this package, published by the Prometheus project, as its replacement (checked 2026-12-25).
**Cost:** it is at version 0.16, so updates may change its API.

### D60. Verdict counters are kept in each process
**Why:** cheap, and enough for rates. They are incremented only after the verdict is stored.
**Alternative:** counting in PostgreSQL at every scrape, which is exact but slows down as history grows.
**Cost:** a process killed between the two loses a count.

### D61. One `Dockerfile` with four targets
**Why:** the images share most stages. Node does not run TypeScript below `node_modules`, so `pnpm deploy`, which copies workspace packages there, cannot be used with D20.
**Cost:** the server images delete the Prisma CLI's packages by name. A new one would make them larger, not broken.

### D62. The proxy listens on IPv4 only
**Why:** Docker can hide IPv6 clients behind one address of its own, and they would share one rate limit.
**Cost:** no IPv6 visitors. Supporting them also needs limits by network, since one client can use many addresses.

### D63. A backup is restored into a new database only
**Why:** a restore under pressure must not be able to destroy what is left.
**Cost:** switching over means changing `POSTGRES_DB`, and removing the old database by hand.

### D64. Problem status is computed, and only for the person asking
**Why:** `SOLVED` and `ATTEMPTED` follow from submissions and their current runs, so a rejudge changes them without anything to keep in step. The two problem routes gained an `optional` access level: public, but aware of a session.
**Alternative:** a table of solved problems kept by the worker, which needs a migration, worker changes and repair after rejudges.
**Cost:** two more queries for a signed-in visitor, over the problems on the page.

### D65. Drafts stay in the browser, and templates are never stored
**Why:** "Open in editor" only has to write a draft, so it needs no endpoint and source never goes in an address. A template that is not stored as a draft can be improved later for everyone who has written nothing.
**Alternative:** drafts on the server, which would follow the user between devices.
**Cost:** drafts are per browser, and clearing it loses them.

### D66. List pages show skeletons from inside the page, not from `loading.tsx`
**Why:** a route-level loading file starts the response before the page runs, which fixes the status at 200. Missing pages and other users' submissions must answer 404.
**Cost:** each list page wraps its own table in `Suspense`.

### D67. Lists and selects are the browser's own
**Why:** a native `<select>` works with a keyboard, a screen reader and a phone without more code or another package.
**Cost:** the open list is drawn by the browser and cannot be styled to match.

## Not yet verified

| Assumption | Checked in |
|---|---|
| Why a busy judge measures up to twice the CPU time (`benchmarks.md`). Timings are **not** stable on a busy host | Open |
| Timings stay stable for memory-heavy programs | Open |
| Language allowances fit the production host (measured on one laptop) | First server |
| Certificates, firewall rules and off-host backups work as documented | First server |
| A program cannot hide CPU time by sleeping around gVisor's 10 ms ticks | Open |
| gVisor's `--signal-unkillable-policy=linux` works as a second layer | Open |
| The CI workflow passes on GitHub (its commands pass locally) | First push |
