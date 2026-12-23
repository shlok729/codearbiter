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
**Cost:** start-up time per test, measured in M1. If it dominates, consider pre-created containers before weakening isolation.

### D19. SSE
**The simpler option:** poll the submission every second or two.
**Decision:** keep SSE as specified, but treat Redis messages only as hints. Polling remains an easy fallback.
**Cost:** long-lived connections and proxy configuration.

## Not yet verified

| Assumption | Checked in |
|---|---|
| Container start-up adds little to `memory.peak` | M1 |
| Pinning to one core type gives stable timings | M1 |
| Supervisor protections work as designed | M1 (`runc`), M5 (`runsc`) |
| Memory and MLE can be measured under gVisor | M5 |
| Current major versions of the toolchain work together | M1, M2, M4 |
