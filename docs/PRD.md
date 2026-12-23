# Product requirements

CodeArbiter is an online judge. Users submit programs, and the platform compiles and runs them against tests in isolated containers and reports a verdict. The engineering focus is safe execution, reliable asynchronous processing and honest measurement.

## Roles

| Role | Can do |
|---|---|
| Visitor | Browse published problems, register, log in |
| User | Submit code, watch live status, view their own submissions and source |
| Admin | Everything a user can, plus manage problems, versions, tests, publishing and rejudging |

The first admin is created by a command-line script. No public endpoint grants the admin role.

## User requirements

| ID | Requirement | Milestone |
|---|---|---|
| U1 | Register, log in and log out | M2 (API), M4 (UI) |
| U2 | Browse and read published problems, including sample tests | M2, M4 |
| U3 | Write solutions in a Monaco editor | M4 |
| U4 | Submit C++20 | M2 (accept), M3 (judge) |
| U5 | Submit Java and Python | M5 |
| U6 | See live status: QUEUED, COMPILING, JUDGING, final verdict | M3, M4 |
| U7 | See verdict, execution time, peak memory and permitted test results | M3, M4 |
| U8 | View previous submissions and their source | M2, M4 |

## Admin requirements

| ID | Requirement | Milestone |
|---|---|---|
| A1 | Create problems and edit draft versions | M2, M4 |
| A2 | Set time and memory limits | M2, M4 |
| A3 | Add sample and hidden tests | M2, M4 |
| A4 | Publish and unpublish problems | M2, M4 |
| A5 | Rejudge submissions against a newer version | M3, M4 |

## Verdicts

| Verdict | Meaning |
|---|---|
| AC | All tests passed |
| WA | Output did not match |
| TLE | CPU or wall-clock limit exceeded |
| MLE | Killed for exceeding the memory limit |
| RE | Crash, non-zero exit, or output limit exceeded |
| CE | Compilation failed or exceeded its limits |
| IE | Judge failure after all retries; not the user's fault |

A verdict may carry a reason, such as `OUTPUT_LIMIT`, to explain it without adding verdict types.

## Behaviour rules

- **Judging stops at the first failing test.** Later tests are shown as skipped. The verdict is that of the first failing test in order.
- **Reported time** is the slowest executed test. **Reported memory** is the highest peak among executed tests.
- **Published versions never change.** Editing a published problem creates a new draft version.
- **A rejudge keeps the old verdict visible** until the new run finishes. A rejudge that ends in IE does not replace a real verdict.
- **Hidden tests** expose only their number, outcome, time and memory.
- **Reported memory is an upper bound** on the program's own use, because it includes some container overhead.

## Quality requirements

| Area | Requirement |
|---|---|
| Durability | An accepted submission always reaches a terminal state, even after a worker crash or a Redis wipe, once services recover |
| Correctness | Redelivered jobs never create duplicate results or overwrite newer ones |
| Security | Submitted code has no network, no secrets and no writable host path |
| Performance | Targets are set from M1 and M6 measurements, not guessed here |

## Launch gate

Public registration stays disabled until the M5 isolation tests pass under gVisor. Before that, the platform runs locally only.

## Out of scope for v1

Social feeds, comments, forums, AI code explanations, friends or following, virtual currency, badges, gamification, full contest management, editorials, mobile apps and recommendation engines.

Also not planned for v1: interactive problems, custom checkers, partial scoring, email verification and password reset by email. An admin script resets passwords.
