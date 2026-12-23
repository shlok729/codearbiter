# Execution and sandbox security

**Status (M1, 2026-12-23):** the controls below are implemented for C++20 and tested under `runc` by `pnpm --filter @codearbiter/runner test:security`. Everything about Java, Python and gVisor is still a plan. A passing test shows that one attack fails, not that the sandbox is unbreakable.

## Threat model

Every submission is assumed to be hostile.

| Threat | Main controls |
|---|---|
| Escape to the host | Non-root user, no capabilities, `no-new-privileges`, seccomp, read-only root; gVisor from M5 |
| Exhausting CPU, memory, processes or disk | CPU quota, memory limit without swap, PID limit, bounded tmpfs, output caps |
| Network access | `--network=none` |
| Reading secrets or hidden answers | No secrets in images or environment; expected output never enters a container |
| Forging time, memory or verdicts | Trusted supervisor as PID 1 with a private report channel |
| Attacking through the compiler | Separate, limited compile container |
| Affecting later tests or users | A fresh container for every test |

**Residual risk.** With `runc`, submitted code shares the host kernel, so a kernel vulnerability can defeat these controls. This is a development baseline, not a complete security boundary. gVisor reduces the risk but does not remove it.

**Docker socket.** The worker's access is equivalent to root on the host. The socket is never mounted into a sandbox, the API or the web app.

## Supervisor

A small static C program in every sandbox image. It exists because the sandbox runs as one non-root user with no capabilities. Under those conditions, any file or tool used for measurement by that user could be altered by the submitted program.

### How it protects itself

1. It runs as PID 1. The kernel ignores `SIGKILL` sent to PID 1 from inside its own PID namespace. Docker's `--init` must not be used, since it would take PID 1.
2. It calls `prctl(PR_SET_DUMPABLE, 0)` before starting the program. This blocks ptrace and access to `/proc/1/fd` and `/proc/1/mem` for the same user.
3. All its descriptors are close-on-exec, and the child also closes them before `execve`. The program receives only stdin and two pipes.
4. It opens the cgroup files before the program starts, so nothing the program does can stop it from measuring.
5. The seccomp profile stops the program from changing the supervisor's scheduling or resource limits, which Linux otherwise allows for the same user. Without this, a program could overrun its time limit.
6. It refuses to run unless it is PID 1.

### What it does

1. Records the starting `cpu.stat` values.
2. Forks. The child restores its dumpable flag, raises its `oom_score_adj` so that the kernel prefers to kill it over the supervisor, disables core dumps, and executes the program. Docker sets the other resource limits.
3. Reads both pipes, forwards stdout up to its cap, and keeps a capped amount of stderr.
4. Enforces CPU and wall-clock limits.
5. When the program exits, kills every remaining process in the container and reaps them.
6. Reads `memory.peak`, `memory.events` and `cpu.stat` from `/sys/fs/cgroup`.
7. Writes one JSON report.

| Container stream | Content |
|---|---|
| stdout | Program stdout (run) or the compiled artifact (compile) |
| stderr | Exactly one JSON report from the supervisor |

The worker parses the report strictly and treats a missing or malformed one as described in the verdict rules.

## Container settings

| Setting | Purpose |
|---|---|
| `--network=none` | No network |
| `--user 10001:10001` | Non-root |
| `--cap-drop=ALL`, `--security-opt=no-new-privileges` | No privileges to gain |
| `--security-opt seccomp=<profile>` | Pinned copy of Docker's default profile, with limits on calls that could affect the supervisor |
| `--read-only` | Immutable root filesystem |
| `--tmpfs /tmp:rw,noexec,nosuid,nodev,size=...` | Bounded scratch space |
| `--memory=X --memory-swap=X` | Equal values, so no swap |
| `--cpus=1`, `--cpuset-cpus=$JUDGE_CPUSET` | CPU quota and consistent core type |
| `--pids-limit` | Stops fork bombs |
| `--ulimit` for core, open files, file size and stack | Stack matches the memory limit, so deep recursion is governed by one limit |
| `--ipc=none` | No shared memory mount |
| `--log-driver=none` | Without it, Docker writes program output to the host disk |
| `--runtime=runsc` | From M5 |

AppArmor's default Docker profile stays enabled. Containers get no environment secrets. They are labelled with the runner instance, judge run, lease token and stage so that orphans can be found and removed.

**Mounts.** Only read-only files from a per-run directory with a random name: the source for compiling, and the artifact and one input for running. No writable host path is ever mounted.

**Seccomp.** Custom allowlists for each language break easily when a compiler or runtime is updated. Start from Docker's default and remove extra system calls only with tests that show nothing breaks. The current differences are explained in the profile itself and in D24.

## Compile stage

One container per attempt. The source is mounted read-only, output goes to a size-limited tmpfs, and the supervisor streams the artifact to the worker, which enforces a size cap.

| Threat | Control | Result |
|---|---|---|
| `#include </dev/zero>` or `/dev/random` | Memory and time limits | CE, `COMPILE_LIMIT` |
| Template, `constexpr` or macro bombs | Memory and time limits | CE, `COMPILE_LIMIT` |
| Huge initialised arrays producing giant binaries | Tmpfs, file-size and artifact caps | CE, `COMPILE_LIMIT` |
| Endless diagnostics | Diagnostic cap | CE, output truncated |
| Including container files such as `/etc/passwd` | Images contain nothing sensitive | Harmless |
| Exploiting the compiler | Same sandbox as submitted programs | Contained to the sandbox's strength |

Compile limits are separate from problem limits: 10 s of CPU, 768 MiB of memory, a 32 MiB artifact and 64 KiB of diagnostics. When a file limit stops the compiler, `COMPILE_LIMIT` is recognised from its error message, since its exit code looks like an ordinary failure. Python has a syntax-check step, so syntax errors are CE. Java output is packed into one JAR.

## Run stage

- A fresh container per test, stopping at the first failure.
- Input is a read-only file opened as stdin, so slow delivery cannot affect timing.
- Output is compared in the worker. The comparator ignores trailing whitespace on lines and at the end of the output, and otherwise compares exactly.

## Measurement

| Value | Source |
|---|---|
| CPU time | Change in `cpu.stat` `usage_usec`, summed over all threads |
| Wall time | Monotonic clock in the supervisor, from program start to exit |
| Peak memory | `memory.peak` |
| Memory limit hit | `oom_kill` in `memory.events` |

`docker stats` and container start time are never used for results.

**Limits.** The time limit applies to CPU time. The wall limit is larger, proposed as twice the CPU limit plus one second, to catch sleeping programs without punishing a busy host. The worker also has an outer deadline in case the supervisor fails.

**Known inaccuracies**
- `memory.peak` covers the whole container, including start-up, page cache and tmpfs. Reported memory is therefore an upper bound. M1 measured a floor of about 5 MiB, and about 2 MiB of overhead for larger programs.
- Timings vary with core type, frequency and load. Pinning reduces this.
- `memory.peak` may not be available inside gVisor, and host accounting there includes gVisor's own memory. Both are **unverified**. Measurement sits behind an interface so M5 can replace it.

## Verdict rules

Checked in this order for each test:

| # | Condition | Outcome |
|---|---|---|
| 1 | No valid report, and Docker does not report an OOM kill | Infrastructure error, retried, then IE |
| 2 | Output cap exceeded | RE, reason `OUTPUT_LIMIT` |
| 3 | OOM kill recorded by the supervisor or Docker | MLE |
| 4 | CPU or wall limit exceeded | TLE |
| 5 | Signal or non-zero exit | RE |
| 6 | Output differs | WA |
| 7 | Output matches | AC |

**Output overflow is RE.** The program is stopped at the cap. Comparing truncated output could report WA for the wrong reason, and a new verdict type is not in the agreed set. The stdout cap (proposed 16 MiB) is above the largest allowed expected output (8 MiB), so a correct solution cannot reach it.

**Memory edge cases.** Exceeding the limit normally causes an OOM kill, giving MLE. A single huge request that fails immediately throws `bad_alloc` in C++, giving RE. Java's own heap limit needs separate handling in M5, so that `OutOfMemoryError` is reported as MLE.

## Required attack tests

| Test | Expected |
|---|---|
| Fork bomb | Contained, no host impact |
| Endless stdout and stderr | RE with `OUTPUT_LIMIT` for stdout; bounded host disk and worker memory |
| Allocation beyond the limit | MLE, no swap used |
| Infinite loop; sleeping forever | TLE for both |
| Background child holding stdout open | Run still ends on time |
| `kill(1, SIGKILL)` and `kill(-1, SIGKILL)` | Supervisor survives and reports |
| Writing to `/proc/1/fd/*`, ptrace of PID 1 | Denied |
| Printing a fake JSON report | Treated as ordinary output |
| Opening a socket to any address | Fails |
| Writing outside `/tmp`; filling `/tmp` | Fails; bounded |
| Looking for expected output or the Docker socket | Not present |
| Compile threats listed above | CE within limits |

M1 adds tests for starving the supervisor, changing its limits, orphaned processes, inherited descriptors and the settings Docker actually applied.

After each suite, no labelled container may remain. The suite's teardown checks this and fails the run otherwise. From M5 every test runs under both `runc` and `runsc`.

## gVisor (M5)

Questions to answer before relying on it:

1. Do the PID 1 and non-dumpable protections behave the same?
2. Which cgroup files exist inside the sandbox, and are they accurate?
3. When the host kills the sandbox for memory, is MLE still detected?
4. How much start-up time and overhead does it add?

In production the worker refuses to start unless `SANDBOX_RUNTIME=runsc` is set and working.
