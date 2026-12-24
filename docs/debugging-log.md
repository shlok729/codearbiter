# Debugging log

Real bugs, surprises and trade-offs found while building CodeArbiter. Newest first.

- Record only what happened. Include the actual commands and output.
- Mark guesses as guesses until they are confirmed.
- Remove secrets, session tokens and hidden test data.
- Link to `engineering-decisions.md` when a finding changes the design.

## Template

```
## YYYY-MM-DD: short title

Milestone:
Component:

Symptom:
Reproduction:
Evidence:          (raw output, trimmed)
Root cause:        (confirmed or suspected)
Fix:
Alternatives considered:
Regression test:
Lesson:
```

## Entries

## 2026-12-24: the health test required an idle worker while runs were queued

Milestone: M4 (found while rerunning the M3 suites)
Component: `apps/judge-worker/test/integration/lifecycle.test.ts`

Symptom: "is served on the configured port" failed with `activeRuns: 1`, expected 0.
Reproduction: `vitest run --config vitest.docker.config.ts test/integration/lifecycle.test.ts`, five times in a row, with `JUDGE_CPUSET=0-11`. It failed 3 times of 5 with the M3 test support, and 5 of 5 with the M4 changes to it.
Root cause: suspected. The test before it leaves most of 40 rejudge runs queued, and the new worker claims one before the request arrives.
Fix: the test still checks the status and ID, and no longer the number of active runs.
Lesson: a test must not assume an empty queue that an earlier test in its file filled. One passing run does not show that a test is stable.

## 2026-12-24: the editor used CRLF line endings on Windows

Milestone: M4
Component: `apps/web/src/components/monaco-view.tsx`

Symptom: four end-to-end tests failed because the saved draft was not the pasted code. The same paste had come back unchanged in the toolchain gate.
Evidence:

```
Expected value: "int main() { return undefined_name; }
"
Received array: ["int main() { return undefined_name; }·
"]
```

Root cause: confirmed by the fix. The gate used Chromium's own user agent (Linux). Playwright's `Desktop Chrome` profile reports Windows, where Monaco ends lines with `\r\n`. Drafts and submitted source would then depend on the user's computer. The editor's "has the value changed?" comparison would also differ after a `\n` draft was loaded (found by reading the code, not reproduced).
Fix: the editor's text is read with `\n` line endings.
Regression test: the end-to-end suite, which runs with the Windows profile and compares drafts and stored source exactly.
Lesson: a browser check is only as general as the browser profile it used.

## 2026-12-23: a stopping worker hung for 15 s when Redis was down

Milestone: M3
Component: `apps/judge-worker/src/worker.ts`

Symptom: `SIGTERM` during a Redis outage released the run and removed its container, but the process then stayed until its forced exit.
Evidence:

```
exit codes 1, 0 after 15130 ms
```

Root cause: confirmed by the fix. `Worker.close()` waits until BullMQ has told Redis about its last job, which cannot happen during an outage.
Fix: once no run is active and Redis is disconnected, the worker stops waiting for BullMQ.
Regression test: `shutdown-outage.test.ts`.
Lesson: test shutdown during an outage as well as normal shutdown.

## 2026-12-23: processes took work before their health port was open

Milestone: M3
Component: `apps/judge-worker/src/health.ts`

Symptom: the health test passed in one run and failed in the next.
Evidence:

```
Caused by: Error: connect ECONNREFUSED 127.0.0.1:37569
```

Root cause: confirmed. `listen()` was not awaited, so "started" was logged first. If the port had been taken, a worker could also have crashed after claiming runs.
Fix: the port is opened before the queue is connected, and a taken port stops the process from starting.
Regression test: `lifecycle.test.ts`, "stops a process from starting when its port is taken".
Lesson: a flaky test can point at a real ordering problem.

## 2026-12-23: an error message could quote a program's stderr

Milestone: M3
Component: `packages/runner/src/report.ts`

Symptom: found while deciding what a worker may log. A supervisor report that was cut short is quoted in the error, up to 300 characters.
Evidence: with the smallest possible measurements, the program's stderr starts at character 292, so the excerpt ended with `"stderrBase64":"c2VjcmV`. With typical values it starts at 304 and is not reached.
Root cause: confirmed. A program can print its hidden input to stderr, and the worker logs such errors and stores them in `outbox_events.last_error`.
Fix: the excerpt stops before `stderrBase64`.
Regression test: `report.test.ts`, "does not quote program output from a report that was cut short".
Lesson: a length limit is not a privacy control.

## 2026-12-23: API log lines had no request ID

Milestone: M2
Component: `apps/api/src/app.ts`

Symptom: an end-to-end run with `curl` showed log lines with a method, path and status but no `requestId`, which `architecture.md` requires. All tests passed.
Evidence:

```
{"level":30,...,"req":{"method":"GET","path":"/healthz"},"res":{"status":200},"responseTime":6,"msg":"request completed"}
```

Root cause: confirmed. The custom `req` serializer replaced pino-http's default one, which carried the ID. `customAttributeKeys.reqId` names the field but does not add it by itself.
Fix: `quietReqLogger: true`, which binds `requestId` to the request's logger.
Regression test: `submissions.test.ts`, "returns 202 and stores the submission, run and outbox event".
Lesson: a test for what logs must not contain says nothing about what they must contain.

## 2026-12-23: database errors quote whole rows

Milestone: M2
Component: logging

Symptom: found while checking how Prisma 7 reports a failed constraint, before any logging code existed.
Evidence (values from a throwaway database):

```
"originalCode":"23514", ... "detail":"Failing row contains (80664bd3-..., b, B@x.io, h, USER, 2026-12-23 15:18:21.722+00)."
```

Root cause: confirmed. PostgreSQL puts the rejected row in the error detail, and Prisma keeps it in `meta`. For other tables that row would hold a password hash, source code or test data. pino's default error serializer copies such properties into the log.
Fix: `describeError` logs only the class, codes and stack frames of database errors.
Regression test: `auth.test.ts`, "omit the row that a database error quotes".
Lesson: an error object from the database is as sensitive as the data it rejected.

## 2026-12-23: `prisma migrate diff` wrote nothing and exited 0

Milestone: M2
Component: `packages/database`

Symptom: the first migration file held only the hand-written SQL, with no `CREATE TABLE`.
Reproduction: `prisma migrate diff --from-empty --to-schema prisma/schema.prisma --script > migration.sql` with no `DATABASE_URL` set.
Evidence: exit status 0 and empty standard output. The same command with `DATABASE_URL` pointing at an unreachable server printed 247 lines.
Root cause: suspected. `prisma.config.ts` defines no datasource when the variable is unset. Why the command then stays silent was not investigated.
Fix: run it with `DATABASE_URL` set. The database tests check that the migrations and the schema do not differ.
Lesson: check generated files, not just the exit status.

## 2026-12-23: a program could starve the supervisor and overrun its time limit

Milestone: M1
Component: `docker/sandbox-config/seccomp.json`

Symptom: a security test passed, but took 12.1 s for a program with a 500 ms CPU limit.
Reproduction: the program calls `sched_setscheduler(1, SCHED_IDLE, ...)`, pins PID 1 and itself to one CPU with `sched_setaffinity`, then forks 8 busy children. Limit 500 ms, `JUDGE_CPUSET=0-11`.
Evidence:

```
                              before                      after
no attack                     cpu ms 505   wall ms 466    cpu ms 507 wall ms 499
setpriority(1, 19) + pin      cpu ms 1640  wall ms 1639   cpu ms 502 wall ms 503
SCHED_IDLE + pin              cpu ms 8585  wall ms 8596   cpu ms 501 wall ms 502
```

Root cause: confirmed. Linux lets a process change the scheduling of any process with the same uid, and the supervisor shares the program's uid. A starved supervisor checks limits late. An unprivileged process cannot undo `SCHED_IDLE` or a higher nice value. The verdict stayed TLE. A longer stall could have reached the host deadline and become an infrastructure error, which is retried (not observed).
Fix: the seccomp profile allows `sched_setscheduler`, `sched_setparam`, `sched_setattr`, `sched_setaffinity`, `setpriority` and `prlimit64` only on the calling process. Docker's stock profile also let a program call `prlimit64` on PID 1. See D24.
Alternatives considered: running the supervisor as another uid, which needs privileges that `--cap-drop=ALL` removes.
Regression test: `supervisor.test.ts`, "cannot be starved of CPU time by the program". It checks each call's error and the CPU time used.
Lesson: the first version of this test checked only the verdict. A limit test must also check how late the limit was enforced.

## 2026-12-23: GCC removed the memory writes in two test programs

Milestone: M1
Component: runner tests

Symptom: a program that should touch 64 MiB reported a `memory.peak` of 5.3 MiB.
Root cause: confirmed. At `-O2` GCC drops `malloc` followed by `memset` when the memory is never read.
Fix: the test programs write through a `volatile` pointer.
Lesson: check that a test program does what it claims before suspecting the measurement.

## 2026-12-23: baseline experiment for start-up cost, memory and CPU pinning

Milestone: M1
Component: measurement

Hardware: Intel Core i7-13620H laptop **on battery**, `powersave` governor, 15 GiB RAM, Linux 6.17.0-23-generic, Docker 29.10.2, `runc`. The absolute times may differ on mains power or a server.

**Part 1:** `experiments/m1-baseline/run.sh 30`, a static probe running as PID 1 (load average 0.39 at the start).

```
== container lifecycle, ms (docker CLI, probe exits at once)
create: n=30 min=65 median=74.5 p95=86 max=87
start: n=30 min=227 median=243.5 p95=263 max=303
rm: n=30 min=39 median=46.5 p95=53 max=58
total: n=30 min=346 median=365.5 p95=384 max=438
== memory at PID 1 entry, KiB
limit 16MiB peak:    n=30 min=4740 median=5306 p95=5636 max=6224
limit 64MiB peak:    n=30 min=4804 median=5158 p95=5768 max=6056
limit 256MiB peak:    n=30 min=4768 median=5094 p95=5564 max=5612
limit 256MiB current: n=30 min=1276 median=1784 p95=2368 max=2384
== final memory.peak minus bytes touched, KiB (limit 256MiB)
touched 1MiB: n=30 min=3752 median=4302 p95=4800 max=4840
touched 4MiB: n=30 min=1544 median=2028 p95=2476 max=2600
touched 16MiB: n=30 min=1248 median=1902 p95=2260 max=2780
touched 128MiB: n=30 min=1468 median=1834 p95=2196 max=2504
== fixed work (300000000 xorshift rounds), cgroup CPU ms
cpuset none: n=30 min=829.7 median=835.75 p95=849.6 max=852.9
cpuset 0: n=30 min=831.3 median=832.6 p95=837.3 max=837.5
cpuset 0-11: n=30 min=829.7 median=839.05 p95=853.9 max=854.4
cpuset 12: n=30 min=940.7 median=958.3 p95=976.0 max=985.5
cpuset 12-15: n=30 min=943.0 median=960.4 p95=973.6 max=986.1
```

**Part 2:** `JUDGE_CPUSET=0-11 node experiments/m1-baseline/runner.mjs 25`, a small C++ program through the real runner and supervisor.

```
== static: compile CPU 2683 ms, peak 272 MiB, artifact 1799368 bytes
runProgram, wall ms: n=25 min=334.9 median=363.4 p95=396.1 max=416.0
program CPU, ms: n=25 min=0.8 median=1.1 p95=1.3 max=1.4
memory.peak, KiB: n=25 min=5068.0 median=5624.0 p95=6112.0 max=6340.0
== dynamic: compile CPU 2740 ms, peak 273 MiB, artifact 14488 bytes
runProgram, wall ms: n=25 min=331.4 median=362.6 p95=397.1 max=402.0
program CPU, ms: n=25 min=2.1 median=2.5 p95=2.8 max=3.1
memory.peak, KiB: n=25 min=5276.0 median=5664.0 p95=6116.0 max=6336.0
```

Findings:
- `memory.peak` starts at about 5 MiB, left by container start-up before the program runs. Programs smaller than that all report about the same value. Larger ones report about 2 MiB more than they touched. It is suitable as an upper bound (D23).
- Slow cores used about 15% more CPU time for the same work. Unpinned runs happened to stay on fast cores here because the machine was idle. That is not guaranteed under load, so pinning still matters.
- With pinning, the slowest run was within about 3% of the fastest for this one CPU-bound loop. Memory-heavy programs and a busy host were not measured.
- Each test costs about 365 ms of container overhead, far more than a typical small program (D18).
