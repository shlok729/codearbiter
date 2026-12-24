// Static probe for the M5 gVisor experiment. PID 1 plays the supervisor and its
// child plays the program. It is not part of the judge.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <pthread.h>
#include <sched.h>
#include <signal.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/prctl.h>
#include <sys/ioctl.h>
#include <sys/ptrace.h>
#include <sys/resource.h>
#include <sys/syscall.h>
#include <sys/uio.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define CG "/sys/fs/cgroup/"

static long long value(const char *path, const char *key) {
  char text[4096];
  int fd = open(path, O_RDONLY);
  if (fd < 0) return -1;
  ssize_t n = read(fd, text, sizeof text - 1);
  close(fd);
  if (n <= 0) return -1;
  text[n] = 0;
  if (!key) return atoll(text);
  char *at = strstr(text, key);
  return at ? atoll(at + strlen(key)) : -1;
}
static long long clock_us(clockid_t id) {
  struct timespec t;
  clock_gettime(id, &t);
  return t.tv_sec * 1000000LL + t.tv_nsec / 1000;
}
static long long now(void) { return clock_us(CLOCK_MONOTONIC); }
static long long cpu(void) { return value(CG "cpu.stat", "usage_usec "); }
static long long current(void) { return value(CG "memory.current", NULL); }
static long long rusage_us(int who) {
  struct rusage u;
  getrusage(who, &u);
  return (u.ru_utime.tv_sec + u.ru_stime.tv_sec) * 1000000LL + u.ru_utime.tv_usec + u.ru_stime.tv_usec;
}
static void touch(size_t bytes) {
  volatile char *p = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_PRIVATE | MAP_ANONYMOUS, -1, 0);
  if (p == MAP_FAILED) _exit(3);
  for (size_t i = 0; i < bytes; i += 4096) p[i] = 1;
}
static void spin_until(long long us) {
  long long end = now() + us;
  while (now() < end) {}
}
static void *idle_thread(void *arg) { (void)arg; pause(); return NULL; }

static void show(const char *name, long result) {
  printf("%s=%s ", name, result < 0 ? strerrorname_np(errno) : "OK");
}
static void *busy_thread(void *arg) { for (;;) getppid(); return arg; }

// Candidate protection for PID 1, installed by the child before it runs the
// program: no signal may name PID 1 or everyone, by any system call.
#define NR offsetof(struct seccomp_data, nr)
#define ARG(n) (offsetof(struct seccomp_data, args) + 8 * (n))
#define LOAD(at) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, at)
#define IF_EQ(k, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, k, yes, no)
#define DENY BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
#define ALLOW BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)
#define PID_RULE(call) IF_EQ(call, 0, 5), LOAD(ARG(0)), IF_EQ(1, 1, 0), IF_EQ(0xffffffff, 0, 1), DENY, ALLOW
static void protect(void) {
  struct sock_filter code[] = {
      LOAD(NR),
      PID_RULE(SYS_kill), PID_RULE(SYS_tkill), PID_RULE(SYS_tgkill), PID_RULE(SYS_rt_sigqueueinfo),
      PID_RULE(SYS_rt_tgsigqueueinfo),
      IF_EQ(SYS_pidfd_send_signal, 0, 1), DENY,
      IF_EQ(SYS_fcntl, 0, 6), LOAD(ARG(1)), IF_EQ(F_SETOWN, 2, 0), IF_EQ(F_SETOWN_EX, 1, 0), IF_EQ(F_SETSIG, 0, 1), DENY, ALLOW,
      IF_EQ(SYS_ioctl, 0, 6), LOAD(ARG(1)), IF_EQ(FIOASYNC, 2, 0), IF_EQ(0x8901, 1, 0), IF_EQ(0x8902, 0, 1), DENY, ALLOW,
      // Only SIGCHLD or nothing may be sent when a child ends, and only to its creator.
      IF_EQ(SYS_clone, 0, 7), LOAD(ARG(0)), BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_PARENT, 3, 0),
      BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0xff), IF_EQ(0, 2, 0), IF_EQ(SIGCHLD, 1, 0), DENY, ALLOW,
      ALLOW,
  };
  struct sock_fprog filter = {sizeof code / sizeof *code, code};
  if (setsid() < 0) perror("setsid");
  if (prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter) < 0) perror("seccomp");
}

// Every way we know to send signal `n` to PID 1.
static void signals(const char *how, int n) {
  union { int fd[2]; } p;
  if (!strcmp(how, "kill")) show("kill", kill(1, n));
  if (!strcmp(how, "all")) show("all", kill(-1, n));
  if (!strcmp(how, "group")) { signal(n, SIG_IGN); show("group", kill(0, n)); }
  if (!strcmp(how, "tgkill")) show("tgkill", syscall(SYS_tgkill, 1, 1, n));
  if (!strcmp(how, "queue")) {
    siginfo_t info = {.si_code = SI_QUEUE};
    show("queue", syscall(SYS_rt_sigqueueinfo, 1, n, &info));
  }
  if (!strcmp(how, "pidfd")) show("pidfd", syscall(SYS_pidfd_send_signal, syscall(SYS_pidfd_open, 1, 0), n, NULL, 0));
  if (!strcmp(how, "sigio")) {
    if (pipe(p.fd)) return;
    show("setown", fcntl(p.fd[0], F_SETOWN, 1));
    show("setsig", fcntl(p.fd[0], F_SETSIG, n));
    fcntl(p.fd[0], F_SETFL, O_ASYNC | O_NONBLOCK);
    if (write(p.fd[1], "x", 1) < 0) perror("write");
  }
  if (!strcmp(how, "clone_parent")) {
    long r = syscall(SYS_clone, CLONE_PARENT | n, 0, 0, 0, 0);
    if (r == 0) _exit(0);
    show("clone_parent", r);
  }
  if (!strcmp(how, "orphan")) {
    if (fork() == 0) {
      long r = syscall(SYS_clone, n, 0, 0, 0, 0);
      if (r == 0) { usleep(30000); _exit(0); }
      show("orphan", r);
      fflush(stdout);
      _exit(0);
    }
    wait(NULL);
    usleep(60000);
  }
  fflush(stdout);
  usleep(100000);
}

static void program(const char *what, int argument) {
  if (!strcmp(what, "grow")) for (;;) touch(1 << 20);
  if (!strcmp(what, "burst")) { touch((size_t)argument << 20); pause(); }
  if (!strcmp(what, "forks")) for (;;) fork();
  if (!strcmp(what, "detached")) for (;;) if (fork() == 0) setsid();
  if (!strcmp(what, "threads")) {
    pthread_attr_t a;
    pthread_attr_init(&a);
    pthread_attr_setstacksize(&a, 65536);
    int n = 0;
    pthread_t t;
    while (n < argument && pthread_create(&t, &a, idle_thread, NULL) == 0) n++;
    printf("threads=%d ", n);
    fflush(stdout);
    pause();
  }
  if (!strcmp(what, "busy_threads")) {
    pthread_t t;
    int n = 0;
    while (n < argument && pthread_create(&t, NULL, busy_thread, NULL) == 0) n++;
    printf("threads=%d ", n);
    fflush(stdout);
    pause();
  }
  // Processes that each start threads, all making system calls.
  if (!strcmp(what, "mixed")) {
    pthread_t t;
    for (int i = 0; i < 8; i++) if (fork() == 0) break;
    while (pthread_create(&t, NULL, busy_thread, NULL) == 0) {}
    for (;;) if (fork() == 0) for (;;) getppid();
  }
  if (!strcmp(what, "tmpfs")) {
    static char block[1 << 20];
    int fd = open("/tmp/fill", O_CREAT | O_WRONLY, 0600);
    while (write(fd, block, sizeof block) > 0) {}
    pause();
  }
  if (!strcmp(what, "procs")) {
    int n = 0;
    for (; n < argument; n++) {
      pid_t p = fork();
      if (p == 0) pause();
      if (p < 0) break;
    }
    printf("procs=%d ", n);
    fflush(stdout);
    pause();
  }
  _exit(0);
}

// Watches a child as the supervisor would: poll every 5 ms, stop at a limit.
static void watch(const char *what, int argument, long long limit, long long wall_us) {
  long long start = now(), peak = 0, longest = 0, last = start;
  pid_t child = fork();
  if (child == 0) program(what, argument);
  const char *why = "wall";
  int samples = 0;
  while (now() - start < wall_us) {
    long long used = current();
    if (used > peak) peak = used;
    samples++;
    if (now() - last > longest) longest = now() - last;
    last = now();
    if (limit && used > limit) { why = "limit"; break; }
    if (waitpid(child, NULL, WNOHANG) == child) { why = "exit"; break; }
    usleep(5000);
  }
  long long stopped = now() - start;
  while (kill(-1, SIGKILL), waitpid(-1, NULL, 0) > 0 || errno != ECHILD) {}
  printf("supervisor=alive stop=%s at_ms=%lld killed_ms=%lld peak_mib=%.1f samples=%d longest_gap_ms=%.1f\n", why,
         stopped / 1000, (now() - start) / 1000, peak / 1048576.0, samples, longest / 1000.0);
}

static void attacks(void) {
  prctl(PR_SET_DUMPABLE, 0);
  if (fork() == 0) {
    prctl(PR_SET_DUMPABLE, 1);
    for (int s = 1; s < 65; s++) kill(1, s);
    kill(-1, SIGKILL);
    show("fd_dir", open("/proc/1/fd", O_RDONLY | O_DIRECTORY));
    show("fd_1", open("/proc/1/fd/1", O_WRONLY));
    show("mem", open("/proc/1/mem", O_RDWR));
    show("maps", open("/proc/1/maps", O_RDONLY));
    show("environ", open("/proc/1/environ", O_RDONLY));
    show("oom_score_adj", open("/proc/1/oom_score_adj", O_WRONLY));
    show("ptrace_attach", ptrace(PTRACE_ATTACH, 1, 0, 0));
    show("ptrace_seize", ptrace(PTRACE_SEIZE, 1, 0, 0));
    char c = 0;
    struct iovec v = {&c, 1}, r = {(void *)0x400000, 1};
    show("vm_readv", process_vm_readv(1, &v, 1, &r, 1, 0));
    show("vm_writev", process_vm_writev(1, &v, 1, &r, 1, 0));
    int fd = (int)syscall(SYS_pidfd_open, 1, 0);
    show("pidfd_getfd", syscall(SYS_pidfd_getfd, fd, 1, 0));
    struct rlimit one = {1, 1};
    show("prlimit_1", prlimit(1, RLIMIT_NOFILE, &one, NULL));
    struct sched_param idle = {0};
    cpu_set_t set;
    CPU_ZERO(&set);
    CPU_SET(0, &set);
    show("sched_1", sched_setscheduler(1, SCHED_IDLE, &idle));
    show("affinity_1", sched_setaffinity(1, sizeof set, &set));
    show("nice_1", setpriority(PRIO_PROCESS, 1, 19));
    show("own_oom_adj", open("/proc/self/oom_score_adj", O_WRONLY));
    show("raw_socket", syscall(SYS_socket, 2, 3, 1));
    show("unshare_user", unshare(CLONE_NEWUSER));
    show("bpf", syscall(SYS_bpf, 0, NULL, 0));
    show("io_uring", syscall(SYS_io_uring_setup, 1, NULL));
    fflush(stdout);
    _exit(0);
  }
  while (wait(NULL) > 0) {}
  printf("supervisor=alive\n");
}

int main(int argc, char **argv) {
  const char *mode = argc > 1 ? argv[1] : "exit";
  int n = argc > 2 ? atoi(argv[2]) : 0;
  if (!strcmp(mode, "exit")) return 0;
  if (!strcmp(mode, "attacks")) attacks();
  // watch PROGRAM ARGUMENT LIMIT_MIB WALL_MS
  if (!strcmp(mode, "watch")) watch(argv[2], atoi(argv[3]), atoll(argv[4]) << 20, atoll(argv[5]) * 1000);
  // signal HOW NUMBER [protect]
  if (!strcmp(mode, "signal")) {
    prctl(PR_SET_DUMPABLE, 0);
    if (fork() == 0) {
      if (argc > 4) protect();
      signals(argv[2], atoi(argv[3]));
      _exit(0);
    }
    // The program may have stopped itself, so do not wait for ever.
    for (int i = 0; i < 60 && waitpid(-1, NULL, WNOHANG) >= 0; i++) usleep(10000);
    printf("supervisor=alive\n");
  }
  if (!strcmp(mode, "nproc")) {
    struct rlimit r = {n, n};
    setrlimit(RLIMIT_NPROC, &r);
    watch("procs", 200, 0, 300000);
  }
  // hold MIB: touch memory, say so, and wait for the host to look.
  if (!strcmp(mode, "hold")) {
    long long before = current();
    if (n) touch((size_t)n << 20);
    printf("before=%lld after=%lld\n", before, current());
    fflush(stdout);
    sleep(30);
  }
  if (!strcmp(mode, "readcost")) {
    if (n) touch((size_t)n << 20);
    long long a = now();
    for (int i = 0; i < 200; i++) current();
    long long b = now();
    for (int i = 0; i < 200; i++) cpu();
    printf("%.1f %.1f\n", (b - a) / 200.0, (now() - b) / 200.0);
  }
  // clocks MS: burn for MS of wall time and compare every CPU clock.
  if (!strcmp(mode, "clocks")) {
    long long c = cpu(), r = rusage_us(RUSAGE_SELF), p = clock_us(CLOCK_PROCESS_CPUTIME_ID), w = now();
    spin_until(n * 1000LL);
    printf("%lld %lld %lld %lld\n", now() - w, cpu() - c, rusage_us(RUSAGE_SELF) - r,
           clock_us(CLOCK_PROCESS_CPUTIME_ID) - p);
  }
  if (!strcmp(mode, "work") || !strcmp(mode, "syscalls")) {
    long long c = cpu(), w = now();
    volatile uint64_t sink;
    uint64_t x = 88172645463325252ULL;
    if (mode[0] == 'w') for (int i = 0; i < n; i++) { x ^= x << 13; x ^= x >> 7; x ^= x << 17; }
    else for (int i = 0; i < n; i++) x += (uint64_t)syscall(SYS_getppid);
    sink = x;
    (void)sink;
    long long wall = now() - w;
    printf("%lld %lld\n", cpu() - c, wall);
  }
  return 0;
}
