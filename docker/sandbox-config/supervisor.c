// CodeArbiter sandbox supervisor.
//
// Runs as PID 1 in every sandbox container, starts one untrusted program,
// enforces its limits and writes one JSON report. See
// docs/execution-security.md for the threat model.
//
//   supervisor run     --cpu-ms N --wall-ms N --stdout-bytes N --stderr-bytes N
//                      --stdin PATH -- PROGRAM [ARGS...]
//   supervisor compile --cpu-ms N --wall-ms N --stderr-bytes N
//                      --artifact PATH --artifact-bytes N -- COMPILER [ARGS...]
//
// Both modes accept --memory-bytes N, for runtimes whose kernel neither enforces
// the memory limit inside the sandbox nor reports the peak (gVisor). The
// supervisor then samples memory use and stops the program itself.
//
// Container stdout: program stdout (run) or the artifact (compile).
// Container stderr: exactly one JSON report line.
//
// The untrusted program runs with the same uid, so everything it could use
// against this process matters:
//  - Linux ignores signals sent to PID 1 from inside its own PID namespace, as
//    long as it installs no handlers. Do not add signal handlers here. gVisor
//    delivers them by default, even SIGKILL, so the program also starts in its own
//    session, under a seccomp filter that denies every way to signal PID 1.
//  - PR_SET_DUMPABLE=0 blocks ptrace, pidfd_getfd, /proc/1/fd and /proc/1/mem.
//  - Every private descriptor is close-on-exec, and the child also closes them
//    all before execve.
//  - The cgroup files are opened before the program starts, so later changes to
//    this process's descriptor limit cannot stop measurement.

#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <linux/audit.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <poll.h>
#include <sched.h>
#include <signal.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/mman.h>
#include <sys/pidfd.h>
#include <sys/prctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/utsname.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#define MAX_STDERR_BYTES (256 * 1024)
#define BUFFER_BYTES (64 * 1024)
#define MAX_POLL_MS 10
#define MEMORY_SAMPLE_US 5000

struct config {
  bool compile;
  int64_t cpu_us, wall_us;
  int64_t stdout_cap, stderr_cap, artifact_cap;
  int64_t memory_cap;  // 0 when the kernel enforces the limit.
  const char *stdin_path, *artifact_path;
  char **program;
};

struct result {
  int status;  // wait status of the main program
  int64_t cpu_us, wall_us, memory_peak, oom_kills;
  int64_t stdout_bytes, artifact_bytes;
  bool cpu_exceeded, wall_exceeded, memory_exceeded, output_exceeded, artifact_exceeded;
  bool stderr_truncated;
};

// Private descriptors. All are >= 3 and close-on-exec.
static int report_fd = -1, output_fd = -1;
static int memory_fd = -1, events_fd = -1, cpu_fd = -1;

static char stderr_data[MAX_STDERR_BYTES];
static size_t stderr_len;

// ---------------------------------------------------------------- reporting

static void write_all(int fd, const char *data, size_t len) {
  while (len > 0) {
    ssize_t n = write(fd, data, len);
    if (n > 0) {
      data += n;
      len -= (size_t)n;
    } else if (n < 0 && errno == EAGAIN) {
      struct pollfd p = {.fd = fd, .events = POLLOUT};
      poll(&p, 1, -1);
    } else if (n < 0 && errno == EINTR) {
      continue;
    } else {
      return;  // The reader is gone. The host sees a short stream and rejects it.
    }
  }
}

// Reports a fault in the sandbox itself. The host treats it as an
// infrastructure error, never as a user verdict. `what` must be a plain literal.
static _Noreturn void fail(const char *what, int error) {
  char line[256];
  int n = snprintf(line, sizeof line, "{\"v\":1,\"error\":\"%s (errno %d)\"}\n", what, error);
  write_all(report_fd >= 0 ? report_fd : 2, line, (size_t)n);
  // Ends the container, and with it every process in the PID namespace.
  _exit(0);
}

static size_t base64(const char *in, size_t len, char *out) {
  static const char digits[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const unsigned char *s = (const unsigned char *)in;
  size_t o = 0;
  for (size_t i = 0; i < len; i += 3) {
    size_t left = len - i;
    uint32_t v = (uint32_t)s[i] << 16;
    if (left > 1) v |= (uint32_t)s[i + 1] << 8;
    if (left > 2) v |= s[i + 2];
    out[o++] = digits[v >> 18];
    out[o++] = digits[(v >> 12) & 63];
    out[o++] = left > 1 ? digits[(v >> 6) & 63] : '=';
    out[o++] = left > 2 ? digits[v & 63] : '=';
  }
  return o;
}

static const char *json_bool(bool value) { return value ? "true" : "false"; }

static void write_report(const struct result *r) {
  static char line[MAX_STDERR_BYTES / 3 * 4 + 2048];
  char exit_code[16] = "null", signal_number[16] = "null";
  if (WIFEXITED(r->status))
    snprintf(exit_code, sizeof exit_code, "%d", WEXITSTATUS(r->status));
  else if (WIFSIGNALED(r->status))
    snprintf(signal_number, sizeof signal_number, "%d", WTERMSIG(r->status));

  // Lets the host check that it got the kernel it asked for.
  struct utsname kernel;
  bool gvisor = uname(&kernel) == 0 && strstr(kernel.release, "gvisor");

  int head = snprintf(
      line, 1024,
      "{\"v\":1,\"error\":null,\"gvisor\":%s,\"exitCode\":%s,\"signal\":%s,"
      "\"cpuTimeUs\":%lld,\"wallTimeUs\":%lld,\"memoryPeakBytes\":%lld,\"oomKills\":%lld,"
      "\"cpuLimitExceeded\":%s,\"wallLimitExceeded\":%s,\"memoryLimitExceeded\":%s,"
      "\"outputLimitExceeded\":%s,\"artifactLimitExceeded\":%s,"
      "\"stdoutBytes\":%lld,\"artifactBytes\":%lld,"
      "\"stderrTruncated\":%s,\"stderrBase64\":\"",
      json_bool(gvisor), exit_code, signal_number, (long long)r->cpu_us, (long long)r->wall_us,
      (long long)r->memory_peak, (long long)r->oom_kills, json_bool(r->cpu_exceeded),
      json_bool(r->wall_exceeded), json_bool(r->memory_exceeded), json_bool(r->output_exceeded),
      json_bool(r->artifact_exceeded), (long long)r->stdout_bytes,
      (long long)r->artifact_bytes, json_bool(r->stderr_truncated));
  size_t len = (size_t)head;
  len += base64(stderr_data, stderr_len, line + len);
  memcpy(line + len, "\"}\n", 3);
  write_all(report_fd, line, len + 3);
}

// -------------------------------------------------------------- measurement

static int64_t now_us(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (int64_t)t.tv_sec * 1000000 + t.tv_nsec / 1000;
}

// Reads a number from an already open cgroup file: the whole file when `key` is
// NULL, otherwise the "key value" line.
static int64_t read_cgroup(int fd, const char *key) {
  char text[4096];
  ssize_t n = pread(fd, text, sizeof text - 1, 0);
  if (n <= 0) fail("cannot read cgroup file", errno);
  text[n] = '\0';
  if (!key) return strtoll(text, NULL, 10);
  size_t key_len = strlen(key);
  for (char *line = text; line; line = strchr(line, '\n')) {
    if (*line == '\n') line++;
    if (strncmp(line, key, key_len) == 0 && line[key_len] == ' ')
      return strtoll(line + key_len + 1, NULL, 10);
  }
  fail("cgroup key missing", 0);
}

// CPU time of everything in the container except this process, whose polling
// would otherwise be charged to the program. It matters under gVisor, where each
// check is slower and CPU time is counted in ticks of 10 ms.
static int64_t program_cpu_us(void) {
  struct timespec own;
  clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &own);
  return read_cgroup(cpu_fd, "usage_usec") - ((int64_t)own.tv_sec * 1000000 + own.tv_nsec / 1000);
}

static int open_cgroup(const char *path) {
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) fail("cannot open cgroup file", errno);
  return fd;
}

// Memory has two sources. The kernel's own peak and OOM count are exact, and only
// read at the end. Without them (`memory_cap` is set) memory use is sampled while
// the program runs, so a peak between two samples can be missed.
static void open_memory(const struct config *c) {
  if (c->memory_cap) {
    memory_fd = open_cgroup("/sys/fs/cgroup/memory.current");
  } else {
    memory_fd = open_cgroup("/sys/fs/cgroup/memory.peak");
    events_fd = open_cgroup("/sys/fs/cgroup/memory.events");
  }
}

static void sample_memory(const struct config *c, struct result *r) {
  static int64_t next;
  if (!c->memory_cap || now_us() < next) return;
  int64_t used = read_cgroup(memory_fd, NULL);
  if (used > r->memory_peak) r->memory_peak = used;
  if (used > c->memory_cap) r->memory_exceeded = true;
  next = now_us() + MEMORY_SAMPLE_US;
}

static void finish_memory(const struct config *c, struct result *r) {
  if (c->memory_cap) return;
  r->memory_peak = read_cgroup(memory_fd, NULL);
  r->oom_kills = read_cgroup(events_fd, "oom_kill");
}

// ------------------------------------------------------------------ program

#define LOAD(offset) BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offset)
#define NUMBER offsetof(struct seccomp_data, nr)
#define ARGUMENT(n) (offsetof(struct seccomp_data, args) + 8 * (n))  // Low half.
#define IF_EQUAL(value, yes, no) BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, value, yes, no)
#define DENY BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | EPERM)
#define ALLOW BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW)
// Denies a call whose first argument is PID 1 or -1 (everyone).
#define NOT_TO_INIT(call) \
  IF_EQUAL(call, 0, 5), LOAD(ARGUMENT(0)), IF_EQUAL(1, 1, 0), IF_EQUAL(~0U, 0, 1), DENY, ALLOW

// Denies every way to send PID 1 a signal. The container's own seccomp profile
// cannot do this, because it also applies to this process, which needs kill(-1).
// 32-bit and x32 calls have other numbers and Docker's profile allows them, so they
// are refused here. Docker's profile already refuses clone3.
static bool protect_supervisor(void) {
  struct sock_filter code[] = {
      LOAD(offsetof(struct seccomp_data, arch)),
      IF_EQUAL(AUDIT_ARCH_X86_64, 1, 0),
      DENY,
      LOAD(NUMBER),
      BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, 0x40000000, 0, 1),
      DENY,
      NOT_TO_INIT(SYS_kill),
      NOT_TO_INIT(SYS_tkill),
      NOT_TO_INIT(SYS_tgkill),
      NOT_TO_INIT(SYS_rt_sigqueueinfo),
      NOT_TO_INIT(SYS_rt_tgsigqueueinfo),
      IF_EQUAL(SYS_pidfd_send_signal, 0, 1),
      DENY,
      // A file can be told to signal any process when it becomes ready.
      IF_EQUAL(SYS_fcntl, 0, 6),
      LOAD(ARGUMENT(1)),
      IF_EQUAL(F_SETOWN, 2, 0),
      IF_EQUAL(F_SETOWN_EX, 1, 0),
      IF_EQUAL(F_SETSIG, 0, 1),
      DENY,
      ALLOW,
      IF_EQUAL(SYS_ioctl, 0, 6),
      LOAD(ARGUMENT(1)),
      IF_EQUAL(FIOASYNC, 2, 0),
      IF_EQUAL(0x8901, 1, 0),  // FIOSETOWN
      IF_EQUAL(0x8902, 0, 1),  // SIOCSPGRP
      DENY,
      ALLOW,
      // A new process can name the signal its parent gets when it ends. Orphans
      // become children of PID 1, and CLONE_PARENT makes them so at once.
      IF_EQUAL(SYS_clone, 0, 7),
      LOAD(ARGUMENT(0)),
      BPF_JUMP(BPF_JMP | BPF_JSET | BPF_K, CLONE_PARENT, 3, 0),
      BPF_STMT(BPF_ALU | BPF_AND | BPF_K, 0xff),
      IF_EQUAL(0, 2, 0),
      IF_EQUAL(SIGCHLD, 1, 0),
      DENY,
      ALLOW,
      ALLOW,
  };
  struct sock_fprog filter = {.len = sizeof code / sizeof *code, .filter = code};
  // Its own session, so that kill(0) does not reach PID 1's process group.
  return setsid() >= 0 && prctl(PR_SET_SECCOMP, SECCOMP_MODE_FILTER, &filter) == 0;
}

// Runs in the forked child. Never returns.
static _Noreturn void start_program(const struct config *c, int in, int out, int err,
                                    volatile int *exec_errno) {
  // The program sees exactly descriptors 0, 1 and 2. Everything else, including
  // the report channel, is closed here and is close-on-exec as well.
  if (dup2(in, 0) < 0 || dup2(out, 1) < 0 || dup2(err, 2) < 0 || close_range(3, ~0U, 0) < 0)
    goto failed;

  // /proc/self is owned by root while the process is not dumpable.
  if (prctl(PR_SET_DUMPABLE, 1) < 0) goto failed;
  int fd = open("/proc/self/oom_score_adj", O_WRONLY | O_CLOEXEC);
  if (fd < 0 || write(fd, "1000", 4) != 4) goto failed;
  close(fd);

  struct rlimit no_core = {0, 0};
  if (setrlimit(RLIMIT_CORE, &no_core) < 0) goto failed;

  if (!protect_supervisor()) goto failed;

  signal(SIGPIPE, SIG_DFL);  // An ignored signal would stay ignored across execve.
  static char *env[] = {"PATH=/usr/bin", "HOME=/tmp", "TMPDIR=/tmp", "LC_ALL=C", NULL};
  execve(c->program[0], c->program, env);

failed:
  *exec_errno = errno ? errno : EINVAL;
  _exit(127);
}

// Reaps any finished processes. Returns true once `main_pid` has been reaped.
static bool reap_finished(pid_t main_pid, int *status) {
  bool main_done = false;
  int s;
  pid_t pid;
  while ((pid = waitpid(-1, &s, WNOHANG)) > 0) {
    if (pid == main_pid) {
      *status = s;
      main_done = true;
    }
  }
  return main_done;
}

// Kills and reaps every other process in the namespace. Orphans are reparented
// to PID 1, so ECHILD means that nothing is left.
static void kill_everything(pid_t main_pid, int *status) {
  for (;;) {
    kill(-1, SIGKILL);
    int s;
    pid_t pid = waitpid(-1, &s, 0);
    if (pid == main_pid) *status = s;
    if (pid < 0 && errno == ECHILD) return;
  }
}

// Forwards program stdout to the host without ever blocking the limit checks.
struct forwarder {
  char data[BUFFER_BYTES];
  size_t start, end;
  bool open;
};

static void read_stdout(struct forwarder *f, int fd, const struct config *c, struct result *r) {
  ssize_t n = read(fd, f->data, sizeof f->data);
  if (n == 0) f->open = false;
  if (n <= 0) return;
  int64_t room = c->stdout_cap - r->stdout_bytes;
  if (n > room) {
    n = (ssize_t)room;
    r->output_exceeded = true;
  }
  f->start = 0;
  f->end = (size_t)n;
  r->stdout_bytes += n;
}

static void flush_stdout(struct forwarder *f) {
  ssize_t n = write(output_fd, f->data + f->start, f->end - f->start);
  if (n > 0) f->start += (size_t)n;
  else if (n < 0 && errno != EAGAIN && errno != EINTR) f->start = f->end;
}

// Returns false at end of file or when nothing is available.
static bool read_stderr(int fd, const struct config *c, struct result *r, bool *open) {
  char chunk[16 * 1024];
  ssize_t n = read(fd, chunk, sizeof chunk);
  if (n == 0) *open = false;
  if (n <= 0) return false;
  size_t room = (size_t)c->stderr_cap - stderr_len;
  size_t keep = (size_t)n < room ? (size_t)n : room;
  memcpy(stderr_data + stderr_len, chunk, keep);
  stderr_len += keep;
  if (keep < (size_t)n) r->stderr_truncated = true;
  return true;
}

static void supervise(const struct config *c, struct result *r) {
  int out[2], err[2];
  if (pipe2(out, O_CLOEXEC) < 0 || pipe2(err, O_CLOEXEC) < 0) fail("pipe", errno);
  // Only the read ends become non-blocking. The program's ends are untouched.
  if (fcntl(out[0], F_SETFL, O_NONBLOCK) < 0 || fcntl(err[0], F_SETFL, O_NONBLOCK) < 0)
    fail("fcntl", errno);

  int in = open(c->stdin_path ? c->stdin_path : "/dev/null", O_RDONLY | O_CLOEXEC);
  if (in < 0) fail("cannot open stdin file", errno);
  int null = open("/dev/null", O_WRONLY | O_CLOEXEC);
  if (null < 0) fail("cannot open /dev/null", errno);

  // execve discards this mapping, so the program never sees it. A pipe would
  // have to stay open until execve.
  volatile int *exec_errno =
      mmap(NULL, sizeof *exec_errno, PROT_READ | PROT_WRITE, MAP_SHARED | MAP_ANONYMOUS, -1, 0);
  if (exec_errno == MAP_FAILED) fail("mmap", errno);

  int64_t cpu_start = program_cpu_us();
  int64_t wall_start = now_us();

  pid_t pid = fork();
  if (pid < 0) fail("fork", errno);
  if (pid == 0) start_program(c, in, c->compile ? null : out[1], err[1], exec_errno);

  close(in);
  close(null);
  close(out[1]);
  close(err[1]);
  int pidfd = pidfd_open(pid, 0);  // Always close-on-exec.
  if (pidfd < 0) fail("pidfd_open", errno);

  static struct forwarder f;
  f.open = true;
  bool stderr_open = true;

  for (;;) {
    int64_t cpu_left = c->cpu_us - (program_cpu_us() - cpu_start);
    int64_t wall_left = c->wall_us - (now_us() - wall_start);
    if (cpu_left < 0) r->cpu_exceeded = true;
    if (wall_left < 0) r->wall_exceeded = true;
    sample_memory(c, r);
    if (cpu_left < 0 || wall_left < 0 || r->memory_exceeded || r->output_exceeded) break;
    if (reap_finished(pid, &r->status)) break;

    int64_t sleep_ms = (cpu_left < wall_left ? cpu_left : wall_left) / 1000 + 1;
    if (sleep_ms > MAX_POLL_MS) sleep_ms = MAX_POLL_MS;
    if (c->memory_cap && sleep_ms > MEMORY_SAMPLE_US / 1000) sleep_ms = MEMORY_SAMPLE_US / 1000;

    bool pending = f.start < f.end;
    // poll ignores negative descriptors.
    struct pollfd p[4] = {
        {.fd = pidfd, .events = POLLIN},
        {.fd = f.open && !pending ? out[0] : -1, .events = POLLIN},
        {.fd = stderr_open ? err[0] : -1, .events = POLLIN},
        {.fd = pending ? output_fd : -1, .events = POLLOUT},
    };
    if (poll(p, 4, (int)sleep_ms) < 0 && errno != EINTR) fail("poll", errno);
    if (p[1].revents) read_stdout(&f, out[0], c, r);
    if (p[2].revents) read_stderr(err[0], c, r, &stderr_open);
    if (p[3].revents) flush_stdout(&f);
  }

  r->wall_us = now_us() - wall_start;
  kill_everything(pid, &r->status);
  r->cpu_us = program_cpu_us() - cpu_start;
  if (r->cpu_us < 0) r->cpu_us = 0;  // The two clocks are not read at the same instant.
  // The program may have crossed a limit between the last check and its exit.
  if (r->cpu_us > c->cpu_us) r->cpu_exceeded = true;
  if (r->wall_us > c->wall_us) r->wall_exceeded = true;

  if (*exec_errno) fail("cannot start program", *exec_errno);

  // Nothing can write to the pipes any more, so what remains in them is finite.
  write_all(output_fd, f.data + f.start, f.end - f.start);
  while (f.open && !r->output_exceeded) {
    int64_t before = r->stdout_bytes;
    read_stdout(&f, out[0], c, r);
    if (r->stdout_bytes == before) break;
    write_all(output_fd, f.data, f.end);
  }
  while (stderr_open && read_stderr(err[0], c, r, &stderr_open)) {
  }
}

static void send_artifact(const struct config *c, struct result *r) {
  int fd = open(c->artifact_path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC);
  if (fd < 0) return;  // artifact_bytes stays 0.
  struct stat st;
  if (fstat(fd, &st) < 0 || !S_ISREG(st.st_mode)) fail("artifact is not a file", errno);
  if (st.st_size > c->artifact_cap) {
    r->artifact_exceeded = true;
    return;
  }
  static char chunk[BUFFER_BYTES];
  ssize_t n;
  while ((n = read(fd, chunk, sizeof chunk)) > 0) {
    write_all(output_fd, chunk, (size_t)n);
    r->artifact_bytes += n;
  }
  if (n < 0) fail("cannot read artifact", errno);
}

// ------------------------------------------------------------------- set-up

static int64_t parse_number(const char *text) {
  char *end;
  errno = 0;
  long long value = strtoll(text, &end, 10);
  if (errno || end == text || *end || value <= 0) fail("invalid number in arguments", EINVAL);
  return value;
}

static struct config parse_arguments(int argc, char **argv) {
  struct config c = {0};
  if (argc < 2) fail("missing mode", EINVAL);
  if (strcmp(argv[1], "compile") == 0) c.compile = true;
  else if (strcmp(argv[1], "run") != 0) fail("unknown mode", EINVAL);

  int i = 2;
  for (; i + 1 < argc && strcmp(argv[i], "--") != 0; i += 2) {
    const char *name = argv[i], *value = argv[i + 1];
    if (strcmp(name, "--cpu-ms") == 0) c.cpu_us = parse_number(value) * 1000;
    else if (strcmp(name, "--wall-ms") == 0) c.wall_us = parse_number(value) * 1000;
    else if (strcmp(name, "--stdout-bytes") == 0) c.stdout_cap = parse_number(value);
    else if (strcmp(name, "--stderr-bytes") == 0) c.stderr_cap = parse_number(value);
    else if (strcmp(name, "--artifact-bytes") == 0) c.artifact_cap = parse_number(value);
    else if (strcmp(name, "--memory-bytes") == 0) c.memory_cap = parse_number(value);
    else if (strcmp(name, "--artifact") == 0) c.artifact_path = value;
    else if (strcmp(name, "--stdin") == 0) c.stdin_path = value;
    else fail("unknown argument", EINVAL);
  }
  if (i + 1 >= argc) fail("missing program", EINVAL);
  c.program = &argv[i + 1];

  if (!c.cpu_us || !c.wall_us || !c.stderr_cap || c.stderr_cap > MAX_STDERR_BYTES)
    fail("missing or invalid limits", EINVAL);
  if (c.compile ? (!c.artifact_path || !c.artifact_cap) : (!c.stdin_path || !c.stdout_cap))
    fail("missing mode arguments", EINVAL);
  return c;
}

int main(int argc, char **argv) {
  // kill(-1) is only safe inside a private PID namespace, and the signal
  // protection only applies to PID 1. This also catches `docker run --init`.
  if (getpid() != 1) {
    fputs("supervisor must run as PID 1 in a container\n", stderr);
    return 1;
  }
  if (prctl(PR_SET_DUMPABLE, 0) < 0) fail("prctl", errno);
  signal(SIGPIPE, SIG_IGN);

  // Move the channels away from 0-2 and leave /dev/null in their place.
  close_range(3, ~0U, 0);
  report_fd = fcntl(2, F_DUPFD_CLOEXEC, 3);
  output_fd = fcntl(1, F_DUPFD_CLOEXEC, 3);
  int null = open("/dev/null", O_RDWR | O_CLOEXEC);
  if (report_fd < 0 || output_fd < 0 || null < 0) fail("cannot set up channels", errno);
  if (dup2(null, 0) < 0 || dup2(null, 1) < 0 || dup2(null, 2) < 0) fail("dup2", errno);
  close(null);
  if (fcntl(output_fd, F_SETFL, O_WRONLY | O_NONBLOCK) < 0) fail("fcntl", errno);

  struct config c = parse_arguments(argc, argv);
  cpu_fd = open_cgroup("/sys/fs/cgroup/cpu.stat");
  open_memory(&c);
  struct result r = {0};
  supervise(&c, &r);

  bool stopped = r.cpu_exceeded || r.wall_exceeded || r.memory_exceeded;
  if (c.compile && !stopped && WIFEXITED(r.status) && WEXITSTATUS(r.status) == 0)
    send_artifact(&c, &r);

  finish_memory(&c, &r);
  write_report(&r);
  return 0;
}
