# Benchmarks

Every number here comes from a command in this repository. They describe one laptop, not a server, and are not a promise.

## Throughput and latency with 1, 2 and 4 workers

```
scripts/build-images.sh
pnpm test:load                         # run 1, about 45 minutes
node benchmarks/run.mjs --repeat       # run 2, the phases that needed confirming
```

2026-12-25, Intel i7-13620H (laptop), 15 GiB, mains power, governor `powersave` with preference `balance_performance`, Linux 6.17.0-23, Docker 29.10.2, gVisor `release-20261224.0`, k6 2.4.0. The CPU reported no thermal throttling. The machine was otherwise idle, but a browser was open.

In both runs together, 1443 submissions were sent and judged. None was lost, none ended in IE, none was retried. k6 checked each verdict in the saturated and steady phases, and all were right.

### Saturated: how many verdicts per minute?

| Workers | Run | Verdicts per minute | Time to verdict p50 / p95 / p99, s |
|---|---|---|---|
| 1 | 1 | 29.3 | 32.7 / 34.9 / 36.1 |
| 1 | 2 | 29.2 | 32.1 / 35.3 / 38.2 |
| 2 | 1 | 63.2 | 15.1 / 17.0 / 17.2 |
| 2 | 2 | 61.8 | 15.5 / 17.1 / 17.6 |
| 4 | 1 | 87.6 | 10.9 / 12.8 / 13.1 |
| 4 | 2 | 80.5 | 11.5 / 15.3 / 15.6 |
| 1, with `runc` | 1 | 39.9 | 24.0 / 25.4 / 25.9 |

- Four workers did 2.8 to 3.0 times the work of one.
- **Two workers did slightly more than twice the work of one, in both runs.** The cause is unknown, so do not read it as a gain from adding workers.
- gVisor cost about a quarter of the throughput: 29.3 against 39.9 with one worker. The `runc` phase was run once.
- Users wait long here because 16 of them always have a submission open. That is the queue, not the judge.

### Steady: how long does a user wait at 10 submissions a minute?

| Workers | Run | Queue wait p50 / p95 / p99, s | Time to verdict p50 / p95 / p99, s |
|---|---|---|---|
| 1 | 1 | 0.1 / 0.3 / 0.3 | 2.1 / 3.4 / 4.5 |
| 2 | 1 | 0.2 / 0.3 / 6.9 | 2.6 / 4.4 / 19.5 |
| 2 | 2 | 0.1 / 0.3 / 0.3 | 2.0 / 3.3 / 3.5 |
| 4 | 1 | 0.2 / 0.3 / 0.3 | 2.0 / 3.3 / 3.4 |

- Most verdicts take 2 to 3.5 seconds. At this rate one worker is enough, and more do not make a single submission faster.
- **One stall is unexplained.** In run 1 with two workers, at least two submissions took 19 to 22 s, and at least two waited 7 s or longer in the queue. That suggests that both workers were held up at once, by the machine or by Docker, but this was not confirmed. It did not happen again in run 2. The laptop's Wi-Fi driver was crashing every five minutes, but it did so in run 2 as well.

### Burst: is every accepted submission judged?

200 submissions arrived within a second, for 4 workers. All 200 were accepted, and all 200 were judged, at 84.7 a minute. The last verdict came after 141.7 s.

### A busy judge measures more CPU time

The same correct program (`count-primes`), saturated. Median CPU time, with the range:

| Workers | Run | Java, ms | Python, ms |
|---|---|---|---|
| 1 | 1 | 110 (100 to 170) | 20 (20 to 30) |
| 1 | 2 | 90 (70 to 150) | 30 (20 to 30) |
| 2 | 1 | 120 (100 to 140) | 20 (20 to 30) |
| 2 | 2 | 135 (90 to 160) | 20 (20 to 30) |
| 4 | 1 | 190 (170 to 310) | 40 (40 to 50) |
| 4 | 2 | 165 (130 to 170) | 40 (40 to 50) |

**With four workers, the same program is charged up to twice the CPU time.** It happened in both runs, and in the burst. The sandboxes had 8 logical CPUs, which are only 4 physical cores, and gVisor's own processes also need CPU. Which of these is the cause was not tested. C++ took 10 ms, the smallest step under gVisor, so nothing can be said about it.

The consequence: a program close to its time limit may pass on an idle judge and get TLE on a busy one. Set time limits well above the model solution, and use fewer workers than physical cores in `JUDGE_CPUSET`.

### Raw k6 output

Shortened. The full output and all measurements are in `benchmarks/results/`.

```
# run 1: runsc, 1 worker(s), saturated
checks_succeeded...: 100.00% 240 out of 240
checks_failed......: 0.00%   0 out of 240
submit_to_verdict_seconds......: min=2.845  med=32.687 p(95)=34.9652 p(99)=36.15948 max=37.287
wrong_or_missing_verdict.......: 0.00%  0 out of 120
http_req_failed................: 0.00%  0 out of 240
iterations.....................: 120    0.487606/s

# run 1: runsc, 1 worker(s), steady
checks_succeeded...: 100.00% 202 out of 202
checks_failed......: 0.00%   0 out of 202
submit_to_verdict_seconds......: min=0.622    med=2.142   p(95)=3.42  p(99)=4.509 max=5.202
wrong_or_missing_verdict.......: 0.00%  0 out of 101
http_req_failed................: 0.00%  0 out of 202
iterations.....................: 101    0.167566/s

# run 1: runsc, 2 worker(s), saturated
checks_succeeded...: 100.00% 240 out of 240
checks_failed......: 0.00%   0 out of 240
submit_to_verdict_seconds......: min=1.421  med=15.082   p(95)=16.9989 p(99)=17.2337 max=17.296
wrong_or_missing_verdict.......: 0.00%  0 out of 120
http_req_failed................: 0.00%  0 out of 240
iterations.....................: 120    1.052724/s

# run 1: runsc, 2 worker(s), steady
checks_succeeded...: 100.00% 202 out of 202
checks_failed......: 0.00%   0 out of 202
submit_to_verdict_seconds......: min=0.62     med=2.658    p(95)=4.461 p(99)=19.735 max=22.345
wrong_or_missing_verdict.......: 0.00%  0 out of 101
http_req_failed................: 0.00%  0 out of 202
iterations.....................: 101    0.167557/s

# run 1: runsc, 4 worker(s), saturated
checks_succeeded...: 100.00% 240 out of 240
checks_failed......: 0.00%   0 out of 240
submit_to_verdict_seconds......: min=0.836    med=10.9535  p(95)=12.81745 p(99)=13.13747 max=13.44
wrong_or_missing_verdict.......: 0.00%  0 out of 120
http_req_failed................: 0.00%  0 out of 240
iterations.....................: 120    1.45875/s

# run 1: runsc, 4 worker(s), steady
checks_succeeded...: 100.00% 202 out of 202
checks_failed......: 0.00%   0 out of 202
submit_to_verdict_seconds......: min=0.652    med=2.028    p(95)=3.333 p(99)=3.449 max=3.608
wrong_or_missing_verdict.......: 0.00%  0 out of 101
http_req_failed................: 0.00%  0 out of 202
iterations.....................: 101    0.1675/s

# run 1: runsc, 4 worker(s), burst
checks_succeeded...: 100.00% 200 out of 200
checks_failed......: 0.00%   0 out of 200
http_req_failed................: 0.00%  0 out of 200
iterations.....................: 200    301.730879/s

# run 1: runc, 1 worker(s), saturated
checks_succeeded...: 100.00% 240 out of 240
checks_failed......: 0.00%   0 out of 240
submit_to_verdict_seconds......: min=1.767  med=24.0535  p(95)=25.46215 p(99)=25.95936 max=26.545
wrong_or_missing_verdict.......: 0.00%  0 out of 120
http_req_failed................: 0.00%  0 out of 240
iterations.....................: 120    0.664701/s

# run 2: runsc, 4 worker(s), saturated
checks_succeeded...: 100.00% 240 out of 240
checks_failed......: 0.00%   0 out of 240
submit_to_verdict_seconds......: min=1.643  med=11.489   p(95)=15.3042 p(99)=15.62136 max=15.943
wrong_or_missing_verdict.......: 0.00%  0 out of 120
http_req_failed................: 0.00%  0 out of 240
iterations.....................: 120    1.341502/s

# run 2: runsc, 2 worker(s), saturated
checks_succeeded...: 100.00% 240 out of 240
checks_failed......: 0.00%   0 out of 240
submit_to_verdict_seconds......: min=0.665    med=15.5425  p(95)=17.0808 p(99)=17.56759 max=17.728
wrong_or_missing_verdict.......: 0.00%  0 out of 120
http_req_failed................: 0.00%  0 out of 240
iterations.....................: 120    1.029663/s

# run 2: runsc, 2 worker(s), steady
checks_succeeded...: 100.00% 200 out of 200
checks_failed......: 0.00%   0 out of 200
submit_to_verdict_seconds......: min=0.572    med=2.0455   p(95)=3.37085 p(99)=3.51929 max=3.548
wrong_or_missing_verdict.......: 0.00%  0 out of 100
http_req_failed................: 0.00%  0 out of 200
iterations.....................: 100    0.166667/s

# run 2: runsc, 1 worker(s), saturated
checks_succeeded...: 100.00% 240 out of 240
checks_failed......: 0.00%   0 out of 240
submit_to_verdict_seconds......: min=3.15   med=32.0795 p(95)=35.3421 p(99)=38.22376 max=39.307
wrong_or_missing_verdict.......: 0.00%  0 out of 120
http_req_failed................: 0.00%  0 out of 240
iterations.....................: 120    0.486877/s
```

### Method

- **What runs:** the production images and Compose files, with gVisor. k6 submits through Caddy over HTTPS and follows the event stream of each submission until the verdict, as the web app does.
- **Mix:** a repeated sequence of 20 submissions. 10 C++, 5 Java, 5 Python; 12 AC, 4 WA, 2 TLE, 2 CE (`benchmarks/programs.mjs`). Each problem has 5 tests. k6 checks every verdict.
- **CPUs:** sandboxes on CPUs 0 to 7, all services on 8 to 11, k6 on 12 to 15, which are the slow cores. The Docker daemon and gVisor's helper processes are not pinned.
- **Workers:** each judges one run at a time.
- **Changed for the test:** the rate limits are raised, because k6 is one address and submits faster than people do. Registration is open. Logs are at level `warn`.

| Load | Shape | Question |
|---|---|---|
| Saturated | 16 users, each submitting again after a verdict, 120 submissions | How many verdicts per minute? |
| Steady | 10 submissions a minute, evenly spaced, 100 or 101 submissions, the same for every number of workers | How long does a user wait? |
| Burst | 200 submissions as fast as the API accepts them, 4 workers | Is every accepted submission judged? |

A single worker with `runc` is measured for comparison. Production refuses `runc`.

- **Queue wait** is from the creation of a run to its first claim, and **time to verdict** from its creation to the stored verdict. Both come from PostgreSQL's timestamps, so they cover every run.
- With about 100 runs, p99 is close to the slowest single run. Read it as such.

## Starting a rejudge

A rejudge creates all its runs in one statement, which must fit into the API's limit of 15 s (D56).

```
node benchmarks/rejudge.mjs 50000
```

```
rejudge of 50000 submissions: 4266 ms
rejudge of 50000 submissions: 3785 ms
rejudge of 50000 submissions: 3682 ms
```

2026-12-25, i7-13620H, 15 GiB, **on battery**, PostgreSQL 18 in Docker with its default settings. Larger rejudges were not measured. One that exceeds the limit changes nothing and gives 503.

## Earlier measurements

Container start-up, memory readings and timing spread, under `runc` and gVisor, are in `debugging-log.md` with their raw output.
