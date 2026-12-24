# Execution and sandbox security

**Status (M5, 2026-12-24):** the controls below are implemented for C++20, Java and Python and tested under `runc` and gVisor (`runsc`) by `pnpm --filter @codearbiter/runner test:security`. A passing test shows that one attack fails, not that the sandbox is unbreakable.

## Threat model

Every submission is assumed to be hostile.

| Threat | Main controls |
|---|---|
| Escape to the host | Non-root user, no capabilities, `no-new-privileges`, seccomp, read-only root; gVisor, required in production |
| Exhausting CPU, memory, processes or disk | CPU quota, memory limit without swap, PID limit, bounded tmpfs, output caps |
| Network access | `--network=none` |
| Reading secrets or hidden answers | No secrets in images or environment; expected output never enters a container |
| Forging time, memory or verdicts | Trusted supervisor as PID 1 with a private report channel |
| Attacking through the compiler | Separate, limited compile container |
| Affecting later tests or users | A fresh container for every test |

**Residual risk.** With `runc`, submitted code shares the host kernel, so a kernel vulnerability can defeat these controls. This is a development baseline, not a complete security boundary. gVisor reduces the risk but does not remove it. No test here tries to exploit gVisor or the kernel.

**Docker socket.** The worker's access is equivalent to root on the host. The socket is never mounted into a sandbox, the API or the web app.

## Supervisor

A small static C program in every sandbox image. It exists because the sandbox runs as one non-root user with no capabilities. Under those conditions, any file or tool used for measurement by that user could be altered by the submitted program.

### How it protects itself

1. It runs as PID 1. Linux ignores `SIGKILL` sent to PID 1 from inside its own PID namespace. gVisor does not (see below), so rule 7 is what protects it there. Docker's `--init` must not be used, since it would take PID 1.
2. It calls `prctl(PR_SET_DUMPABLE, 0)` before starting the program. This blocks ptrace and access to `/proc/1/fd` and `/proc/1/mem` for the same user.
3. All its descriptors are close-on-exec, and the child also closes them before `execve`. The program receives only stdin and two pipes.
4. It opens the cgroup files before the program starts, so nothing the program does can stop it from measuring.
5. The seccomp profile stops the program from changing the supervisor's scheduling or resource limits, which Linux otherwise allows for the same user. Without this, a program could overrun its time limit.
6. It refuses to run unless it is PID 1.
7. Before starting the program, the child moves to its own session and installs a seccomp filter that the program and its descendants inherit. It denies every way we found to signal PID 1: `kill`, `tkill`, `tgkill` and the `sigqueue` calls aimed at 1 or -1, `pidfd_send_signal`, signals through file ownership (`F_SETOWN`, `FIOASYNC` and similar), and `clone` with `CLONE_PARENT` or an unusual exit signal. It refuses 32-bit and x32 system calls, which would otherwise bypass it.

### What it does

1. Records the starting `cpu.stat` values.
2. Forks. The child restores its dumpable flag, raises its `oom_score_adj` so that the kernel prefers to kill it over the supervisor, disables core dumps, and executes the program. Docker sets the other resource limits.
3. Reads both pipes, forwards stdout up to its cap, and keeps a capped amount of stderr.
4. Enforces CPU and wall-clock limits.
5. When the program exits, kills every remaining process in the container and reaps them.
6. Reads `memory.peak`, `memory.events` and `cpu.stat` from `/sys/fs/cgroup`. Under gVisor it instead samples `memory.current` every 5 ms and stops the program at the memory limit.
7. Writes one JSON report.

| Container stream | Content |
|---|---|
| stdout | Program stdout (run) or the compiled artifact (compile) |
| stderr | Exactly one JSON report from the supervisor |

The report also says whether the supervisor saw gVisor's kernel. A report that does not match the configured runtime is rejected, so a sandbox on the wrong runtime cannot give a verdict.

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
| `--memory=X --memory-swap=X` | Equal values, so no swap. Under gVisor X is the limit plus 64 MiB |
| `--cpus=1`, `--cpuset-cpus=$JUDGE_CPUSET` | CPU quota and consistent core type |
| `--pids-limit` | Stops fork bombs: 64 under `runc`. Under gVisor 512, as a backstop |
| `--ulimit nproc=64` | gVisor only: the real process and thread limit |
| `--ulimit` for core, open files, file size and stack | Stack matches the memory limit (the host's, under gVisor), so deep recursion is governed by one limit |
| `--ipc=none` | No shared memory mount |
| `--log-driver=none` | Without it, Docker writes program output to the host disk |
| `--runtime` | `SANDBOX_RUNTIME`, always passed explicitly |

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

Compile limits are separate from problem limits: 30 s of CPU (D53), 768 MiB of memory, a 32 MiB artifact and 64 KiB of diagnostics. When a file limit stops the compiler, `COMPILE_LIMIT` is recognised from its error message, since its exit code looks like an ordinary failure. Python has a syntax-check step, so syntax errors are CE. Java runs `javac` without annotation processors and packs the classes into one JAR; a program without a class `Main` is CE.

## Run stage

- A fresh container per test, stopping at the first failure.
- Input is a read-only file opened as stdin, so slow delivery cannot affect timing.
- Output is compared in the worker. The comparator ignores trailing whitespace on lines and at the end of the output, and otherwise compares exactly.

## Measurement

| Value | Source |
|---|---|
| CPU time | Change in `cpu.stat` `usage_usec`, summed over all threads, without the supervisor's own time |
| Wall time | Monotonic clock in the supervisor, from program start to exit |
| Peak memory | `runc`: `memory.peak`. gVisor: highest sample of `memory.current` |
| Memory limit hit | `runc`: `oom_kill` in `memory.events`. gVisor: a sample above the limit, or Docker's OOM flag |

`docker stats` and container start time are never used for results.

**Limits.** The time limit applies to CPU time. The wall limit is larger, proposed as twice the CPU limit plus one second, to catch sleeping programs without punishing a busy host. The worker also has an outer deadline in case the supervisor fails.

**Known inaccuracies**
- `memory.peak` covers the whole container, including start-up, page cache and tmpfs. Reported memory is therefore an upper bound. M1 measured a floor of about 5 MiB, and about 2 MiB of overhead for larger programs.
- Timings vary with core type, frequency and load. Pinning reduces this.
- **Memory under gVisor is sampled.** A program that goes over its limit by less than 64 MiB and gives the memory back between two samples (5 ms, longer when the sandbox is busy) can go unnoticed, and its peak is reported too low. The host's limit, 64 MiB higher, always applies.
- **CPU time under gVisor moves in steps of 10 ms.** Short programs read as 0 ms. It counts ticks, so a program that sleeps around them might be charged too little. That was not tested; the wall limit bounds it.
- **System calls cost more under gVisor**, about 12 µs against 0.23 µs for the cheapest one. Programs that flush output on every line are hit hardest.
- Java's reported memory includes the JVM, so it can exceed the problem's limit in an accepted run.

## Verdict rules

Checked in this order for each test:

| # | Condition | Outcome |
|---|---|---|
| 1 | No valid report, and Docker does not report an OOM kill | Infrastructure error, retried, then IE |
| 2 | Output cap exceeded | RE, reason `OUTPUT_LIMIT` |
| 3 | OOM kill recorded by the supervisor or Docker, memory limit crossed (gVisor), or Java heap exhausted | MLE |
| 4 | CPU or wall limit exceeded | TLE |
| 5 | Signal or non-zero exit | RE |
| 6 | Output differs | WA |
| 7 | Output matches | AC |

**Output overflow is RE.** The program is stopped at the cap. Comparing truncated output could report WA for the wrong reason, and a new verdict type is not in the agreed set. The stdout cap (proposed 16 MiB) is above the largest allowed expected output (8 MiB), so a correct solution cannot reach it.

**Memory edge cases.** Exceeding the limit normally causes an OOM kill, giving MLE. A single huge request that fails immediately throws `bad_alloc` in C++, giving RE. Python follows the same rules: a list that grows past the limit is MLE (tested), and one huge request that raises an uncaught `MemoryError` should be RE (not tested).

**Java.** The heap may use the problem's whole memory limit (`-Xmx`), and the container gets 160 MiB more for the JVM itself.

| Event | Outcome |
|---|---|
| The heap is full (`OutOfMemoryError`) | The JVM exits with code 3 and says so on stdout (`-XX:+ExitOnOutOfMemoryError`): MLE, even if the program would have caught it. Other causes of that error, such as full metaspace, are meant to end the same way but were not tested |
| The container goes over its limit | MLE, as for any language |
| `StackOverflowError` | An ordinary exception: RE if uncaught. The stack is 16 MiB, about 450,000 small frames |

A Java program can print that message and exit with code 3 itself. It then gets MLE instead of RE, which gains it nothing.

**A crash of gVisor itself** leaves no report, so it counts as an infrastructure error and ends in IE after the retries. The fork bombs that did this in the experiment no longer do. Another program might.

## Language allowances

Fixed amounts on top of the problem's limits, based on start-up measured under gVisor and the same for both runtimes. They are stored with each run in `effective_time_limit_ms` and `effective_memory_limit_mb`.

| Language | Time | Memory |
|---|---|---|
| C++20 | 0 ms | 0 MiB |
| Java | 300 ms | 160 MiB |
| Python | 50 ms | 0 MiB |

They cover start-up, not slower execution. A Java or Python solution can still need a higher problem limit than a C++ one.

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

M5 adds the same attacks for Java and Python, thread bombs, and every signal route to PID 1 listed above. M1 adds tests for starving the supervisor, changing its limits, orphaned processes, inherited descriptors and the settings Docker actually applied.

After each suite, no labelled container may remain. The suite's teardown checks this and fails the run otherwise. Every test runs under both `runc` and `runsc`, chosen by `SANDBOX_RUNTIME`.

## gVisor

Tested with `runsc release-20261224.0`, registered in Docker as `runsc` with `--in-sandbox-cgroup=v2`. Other versions are untested. Numbers are in `debugging-log.md` (2026-12-24).

| Question | Answer |
|---|---|
| Do the PID 1 and non-dumpable protections behave the same? | Not PID 1. Without the filter, 6 signal routes could kill or freeze the supervisor. With it, none of 54 attempts did. Ptrace and `/proc/1` access are denied as under `runc` |
| Which cgroup files exist, and are they accurate? | `memory.current` and `cpu.stat` work. `memory.peak` is missing, `memory.events` always reads zero, and `memory.max` and `pids.max` read `max` |
| Is MLE detected when the host kills the sandbox? | Yes, through Docker's OOM flag. The supervisor dies too, so time and memory are lost. It therefore stops the program first |
| What does it cost? | Container start is no slower. Pure computation costs about 2% more, process creation and system calls far more |

**Optional second layer, not applied or tested:** gVisor's own flag `--signal-unkillable-policy=linux` is meant to protect PID 1 as Linux does. It is a change to the host's Docker configuration.

`SANDBOX_RUNTIME` is `runc` (default) or `runsc`; anything else is refused. With `NODE_ENV=production` only `runsc` is accepted. Before taking work, the worker checks that Docker has the runtime and runs a probe in each language's image, and does not start if one fails. A missing image stops it in production and is only logged otherwise.
