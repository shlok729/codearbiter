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

## 2026-12-25: the dashboard could not see the first event of any kind

Milestone: M6
Component: metrics of every process

Symptom: after several submissions, the "Verdicts per minute" panel showed 0 and the latency panels were empty. The smoke test passed, because it asked Prometheus for the counters themselves.
Reproduction: start the stack, submit a few programs and open the dashboard.
Evidence: `codearbiter_verdicts_total{language="JAVA",verdict="AC"}` over 4 minutes: `1, 1, 1, 1, 1, 1`. There is no 0 before the first 1.
Root cause: confirmed. The client library creates a labelled series at its first event, so it is born as 1. `rate()` and `increase()` need a change between two samples and see none. For rare events, such as a run that fails for good, the panel would nearly always have stayed empty.
Fix: every process creates all series with known labels at 0 when it starts. The routes and statuses of HTTP requests are not known in advance, so the first request of each kind is still missing from the request rate.
Alternatives considered: `created` timestamps, which need another exposition format and an experimental Prometheus feature.
Regression test: "start at zero, so that Prometheus sees the first event" in `apps/judge-worker`, and the dashboard's own query in `pnpm test:smoke`.
Lesson: look at the dashboard, not only at the metrics behind it.

## 2026-12-24: gVisor measurement experiment

Milestone: M5
Component: measurement, supervisor

Hardware: Intel Core i7-13620H laptop **on battery**, `powersave` governor, 15 GiB RAM, Linux 6.17.0-23-generic, Docker 29.10.2, `runsc release-20261224.0` with `--in-sandbox-cgroup=v2`, `JUDGE_CPUSET=0-11`. All in `experiments/m5-gvisor/`.

**Runtime:** `node run.mjs timing` (medians; n=10 for the lifecycle, n=6 otherwise).

| | runc | runsc |
|---|---|---|
| create / start / rm, ms | 79.4 / 243.4 / 50.1 | 81.3 / 200.0 / 50.2 |
| create + start + rm, ms | 376.2 | 324.7 |
| 300M xorshift rounds, CPU ms / wall ms | 834.1 / 834.7 | 850.0 / 872.5 |
| 100k `getppid`, CPU ms / wall ms | 23.0 / 22.7 | 990 / 1219 |
| 3 ms of work reads as | 3.2 to 3.4 ms | 0 ms |
| 55 ms of work reads as | 54.7 to 55.5 ms | 50 to 90 ms |
| one `memory.current` read, 0 / 200 MiB in use, µs | 5.3 / 4.1 | 23.9 / 62.7 |

**Behaviour:** `node run.mjs behaviour`.
- Going over the host's memory limit kills the whole gVisor sandbox: exit 137, `OOMKilled=true`, no report. Under `runc` the supervisor survives.
- gVisor's own memory on the host is about 11 to 12 MiB, and about 50 MiB more than the limit with 64 processes. It uses about 25 host tasks when idle and up to 309 in a fork bomb.
- With a guest limit of 64 MiB the supervisor stopped the program at a peak of 64.9 to 65.9 MiB.
- With 62 busy threads the longest gap between two samples was 709 ms.

**Languages:** `node languages.mjs 8 JAVA` and `node languages.mjs 8 PYTHON`, problem limit 256 MiB unless stated.

| | runc | runsc |
|---|---|---|
| Java sum, CPU ms min / median / max | 96 / 99 / 104 | 220 / 240 / 270 |
| Java sum, peak MiB | 19 | 81 |
| Java filling a 16 / 64 / 256 MiB heap, peak MiB | 34 / 63 / 192 | 97 / 125 / 255 |
| Java compile, CPU ms | 1504 to 1989 | 2690 to 3390 |
| Python sum, CPU ms min / median / max | 19 / 19 / 21 | 30 / 40 / 40 |
| Python with common imports, CPU ms min / median / max | 31 / 33 / 36 | 50 / 60 / 60 |
| Python sum, peak MiB | 6 | 13 |

Earlier runs of the same script gave Java up to 116 ms and 300 ms, and Python imports up to 90 ms under `runsc`.

**Java stack:** `node java-stack.mjs` (n=3, run twice), uncaught recursion, highest value seen.

| `-Xss` | runc CPU ms / peak MiB | runsc CPU ms / peak MiB | Frames caught |
|---|---|---|---|
| 8 MiB | 177 / 66 | 560 / 128 | about 195,000 |
| 16 MiB | 247 / 118 | 880 / 180 | about 460,000 |
| 32 MiB | 423 / 222 | 1270 / 285 | about 985,000 |
| 64 MiB | 717 / 431 | 2400 / 493 | about 2,035,000 |

**C++ compile:** `node cpp-compile.mjs` (n=2 per run, range over all runs), CPU ms. The `<iostream>` row is from `languages.mjs`.

| | runc | runsc |
|---|---|---|
| `<iostream>` | 582 | 2530 |
| `<bits/stdc++.h>` | 2556 to 2786 | 5280 to 7070 |
| many library features | 6776 to 7187 | 11010 to 14150 |

Findings: D47 to D53. gVisor adds little to pure computation and a lot to system calls, page faults and process creation.

## 2026-12-24: a program could kill the supervisor under gVisor

Milestone: M5
Component: supervisor

Symptom: a container ended with no report, or hung until the host's deadline.
Evidence: `run.mjs behaviour` tried 6 routes with 3 signals each. PID 1 was lost in all 18 cases under `runsc` and in none under `runc`.
Root cause: confirmed. gVisor does not by default ignore signals sent to PID 1 from inside the sandbox, as Linux does.
Fix: a seccomp filter in the child, and a session of its own (D48). 0 of 54 attempts succeed.
Regression test: `test/security/supervisor.test.ts`.
Lesson: the first version of the filter assumed that Docker's profile blocks 32-bit and x32 system calls. It does not, and they would have bypassed the filter. Both now have attack tests.

## 2026-12-24: a fork bomb crashed the gVisor sandbox

Milestone: M5
Component: runner

Symptom: exit code 2 and no report, which would be retried and end in IE instead of a verdict.
Root cause: confirmed for the limit, not studied inside gVisor. Its own threads use up `--pids-limit`, at 64 and at 512.
Fix: `RLIMIT_NPROC=64` inside the sandbox, 512 on the host (D49).
Regression test: fork and thread bombs in all three languages, and a detached fork bomb in C++.

## 2026-12-24: an idle program was charged the supervisor's CPU time

Milestone: M5
Component: supervisor

Symptom: under `runsc`, a C++ program that only calls `pause()` hit a 200 ms CPU limit.
Root cause: confirmed by the fix. `cpu.stat` covers the container, including the supervisor's polling, and gVisor charges it in steps of 10 ms.
Fix: the supervisor subtracts its own CPU time (D55). The same program now reads 10 ms after 3 s.

## 2026-12-24: deep recursion gave RE or MLE by chance under gVisor

Milestone: M5
Component: runner

Symptom: "unbounded recursion gives MLE" passed in one full run and gave RE in the next.
Root cause: confirmed by the fix. The stack limit equalled the memory limit, so the program could reach the end of its stack between two memory samples.
Fix: under gVisor the stack limit is the host's memory limit, 64 MiB higher.
Regression test: every fixture 20 times in a row (`repeat.test.ts`) under both runtimes.
Lesson: replacing an exact limit with a sampled one creates races with every limit of the same size.

## 2026-12-24: JVM warnings appeared in the program's output

Milestone: M5
Component: Java adapter

Symptom: a thread bomb that should print a number printed something else first.
Root cause: confirmed by the fix. The JVM logs warnings to stdout by default, so a correct program could have got WA.
Fix: `-Xlog:disable -Xlog:all=warning:stderr`.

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
