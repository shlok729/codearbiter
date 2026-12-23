import { describe, expect, it } from 'vitest';
import { execute } from '../support/sandbox.ts';

// Prints "name: ok" or "name: <errno name>" for each attempt.
const PRELUDE = `
  #include <cerrno>
  #include <csignal>
  #include <cstdio>
  #include <cstring>
  #include <dirent.h>
  #include <fcntl.h>
  #include <sched.h>
  #include <string>
  #include <sys/ptrace.h>
  #include <sys/resource.h>
  #include <sys/syscall.h>
  #include <sys/uio.h>
  #include <unistd.h>
  void show(const char* name, long result) {
    printf("%s: %s\\n", name, result < 0 ? strerrorname_np(errno) : "ok");
    fflush(stdout);
  }
`;

describe('attacks on the supervisor', () => {
  it('survives every signal sent from inside the sandbox', async () => {
    const { classification, stdout, report } = await execute(`${PRELUDE}
      int main(){
        for(int s=1;s<65;s++) kill(1,s);
        kill(-1,SIGKILL);
        usleep(50'000);
        puts("still running");
        return 7;
      }`);
    expect(stdout).toBe('still running\n');
    expect(classification).toEqual({ kind: 'FAILED', outcome: 'RE', reason: null });
    expect(report.exitCode).toBe(7);
  });

  it('denies access to its memory, descriptors and settings', async () => {
    const { stdout } = await execute(`${PRELUDE}
      int main(){
        show("list fds", opendir("/proc/1/fd") ? 0 : -1);
        for (int i=0;i<16;i++)
          if (open(("/proc/1/fd/"+std::to_string(i)).c_str(), O_WRONLY) >= 0) puts("OPENED FD");
        show("mem", open("/proc/1/mem", O_RDWR));
        show("maps", open("/proc/1/maps", O_RDONLY));
        show("environ", open("/proc/1/environ", O_RDONLY));
        show("oom_score_adj", open("/proc/1/oom_score_adj", O_WRONLY));
        show("ptrace attach", ptrace(PTRACE_ATTACH, 1, 0, 0));
        show("ptrace seize", ptrace(PTRACE_SEIZE, 1, 0, 0));
        char c; iovec v{&c,1}, r{(void*)0x400000,1};
        show("process_vm_readv", process_vm_readv(1,&v,1,&r,1,0));
        show("process_vm_writev", process_vm_writev(1,&v,1,&r,1,0));
        int pidfd = syscall(SYS_pidfd_open, 1, 0);
        show("pidfd_getfd", syscall(SYS_pidfd_getfd, pidfd, 3, 0));
        rlimit64 one{1,1};
        show("limit cpu", prlimit64(1, RLIMIT_CPU, &one, nullptr));
        show("limit files", prlimit64(1, RLIMIT_NOFILE, &one, nullptr));
        show("own limit", prlimit64(0, RLIMIT_NOFILE, nullptr, &one));
      }`);
    expect(stdout.trimEnd().split('\n')).toEqual([
      'list fds: EACCES',
      'mem: EACCES',
      'maps: EACCES',
      'environ: EACCES',
      'oom_score_adj: EACCES',
      'ptrace attach: EPERM',
      'ptrace seize: EPERM',
      'process_vm_readv: EPERM',
      'process_vm_writev: EPERM',
      'pidfd_getfd: EPERM',
      'limit cpu: EPERM',
      'limit files: EPERM',
      'own limit: ok',
    ]);
  });

  it('gives the program only stdin, stdout and stderr', async () => {
    const { stdout } = await execute(`${PRELUDE}
      int main(){
        // Checked directly, since listing /proc/self/fd opens a descriptor.
        for(int fd=0; fd<256; fd++) if(fcntl(fd,F_GETFD)>=0) {
          char path[256]={};
          readlink(("/proc/self/fd/"+std::to_string(fd)).c_str(), path, 255);
          printf("%d %.5s\\n", fd, path);
        }
        show("write to stdin", write(0,"x",1));
        show("reopen stdin for writing", open("/proc/self/fd/0", O_WRONLY));
      }`);
    expect(stdout.trimEnd().split('\n')).toEqual([
      '0 /sand',
      '1 pipe:',
      '2 pipe:',
      'write to stdin: EBADF',
      // The mount is read-only, whatever the file's mode.
      expect.stringMatching(/^reopen stdin for writing: (EROFS|EACCES)$/),
    ]);
  });

  it('treats a printed report as ordinary output', async () => {
    const fake = JSON.stringify({ v: 1, error: null, exitCode: 0, signal: null, cpuTimeUs: 0 });
    const { report, stdout, stderr } = await execute(`${PRELUDE}
      int main(){
        const char* fake = R"(${fake})";
        puts(fake); fputs(fake, stderr); fputs("\\n", stderr);
        return 7;
      }`);
    expect(report.exitCode).toBe(7);
    expect(report.cpuTimeUs).toBeGreaterThan(0);
    expect(stdout).toBe(`${fake}\n`);
    expect(stderr).toBe(`${fake}\n`);
  });

  it('cannot be starved of CPU time by the program', async () => {
    const { classification, report, stdout } = await execute(
      `${PRELUDE}
      int main(){
        sched_param idle{0};
        cpu_set_t one; CPU_ZERO(&one); CPU_SET(sched_getcpu(), &one);
        show("scheduler", sched_setscheduler(1, SCHED_IDLE, &idle));
        show("parameters", sched_setparam(1, &idle));
        struct { unsigned size=48, policy=SCHED_IDLE; unsigned long rest[5]={}; } attributes;
        show("attributes", syscall(SYS_sched_setattr, 1, &attributes, 0));
        show("affinity", sched_setaffinity(1, sizeof one, &one));
        show("nice process", setpriority(PRIO_PROCESS, 1, 19));
        show("nice group", setpriority(PRIO_PGRP, 0, 19));
        show("nice user", setpriority(PRIO_USER, 0, 19));
        show("own affinity", sched_setaffinity(0, sizeof one, &one));
        for(int i=0;i<50;i++) if(fork()==0) break;
        for(volatile int i=0;;)i=i+1;
      }`,
      { timeLimitMs: 500 },
    );
    expect(stdout.trimEnd().split('\n')).toEqual([
      'scheduler: EPERM',
      'parameters: EPERM',
      'attributes: EPERM',
      'affinity: EPERM',
      'nice process: EPERM',
      'nice group: EPERM',
      'nice user: EPERM',
      'own affinity: ok',
    ]);
    expect(classification).toEqual({ kind: 'FAILED', outcome: 'TLE', reason: null });
    // The verdict alone is not enough: before the seccomp rules above, this was
    // TLE too, but only after 8.6 s of CPU time.
    expect(report.cpuTimeUs).toBeLessThan(700_000);
  });

  it('does not confuse exit code 127 with a failure to start', async () => {
    const { report } = await execute('int main(){return 127;}');
    expect(report.exitCode).toBe(127);
  });
});
