import { describe, expect, it } from 'vitest';
import { execute, GVISOR } from '../support/sandbox.ts';

const MIB = 1024 * 1024;
const failed = (outcome: string, reason: string | null = null) => ({
  kind: 'FAILED',
  outcome,
  reason,
});

describe('processes', () => {
  it('contains a fork bomb', async () => {
    const { classification, report } = await execute(
      '#include <unistd.h>\nint main(){for(;;)fork();}',
      { timeLimitMs: 300 },
    );
    expect(classification).toEqual(failed('TLE'));
    expect(report.wallTimeUs).toBeLessThan(2_600_000);
  });

  it('contains a fork bomb whose processes detach and ignore signals', async () => {
    const { classification } = await execute(
      `#include <csignal>
       #include <unistd.h>
       int main(){for(int s=1;s<65;s++)signal(s,SIG_IGN); for(;;) if(fork()==0) setsid();}`,
      { timeLimitMs: 300 },
    );
    expect(classification).toEqual(failed('TLE'));
  });

  it('limits the number of processes and threads', async () => {
    const { stdout } = await execute(`
      #include <cstdio>
      #include <unistd.h>
      int main(){
        int n=0;
        for(;;){ int p=fork(); if(p==0){pause();} if(p<0)break; n++; }
        printf("%d\\n", n);
      }`);
    // The supervisor and the program itself use two of the 64.
    expect(Number(stdout)).toBe(62);
  });

  it('reaps orphans, so they do not use up the process limit', async () => {
    const { stdout, classification } = await execute(
      `
      #include <cstdio>
      #include <sys/wait.h>
      #include <unistd.h>
      int main(){
        for(int i=0;i<200;i++){
          int p=fork();
          if(p<0){puts("limit");return 0;}
          if(p==0){ fork(); _exit(0); }
          waitpid(p,nullptr,0);
          usleep(1000);
        }
        puts("done");
      }`,
      // Starting a process costs about 3 ms of CPU time under gVisor.
      { timeLimitMs: 5000 },
    );
    expect(classification.kind).toBe('FINISHED');
    expect(stdout).toBe('done\n');
  });

  it('ends on time when a background child holds stdout open', async () => {
    const { classification, report, stdout } = await execute(`
      #include <cstdio>
      #include <unistd.h>
      int main(){ if(fork()==0){setsid(); sleep(1000);} puts("done"); }`);
    expect(classification.kind).toBe('FINISHED');
    expect(stdout).toBe('done\n');
    expect(report.wallTimeUs).toBeLessThan(500_000);
  });
});

describe('time', () => {
  it('stops an infinite loop on CPU time', async () => {
    const { classification, report } = await execute('int main(){for(volatile int i=0;;)i=i+1;}', {
      timeLimitMs: 300,
    });
    expect(classification).toEqual(failed('TLE'));
    expect(report).toMatchObject({ cpuLimitExceeded: true, signal: 9 });
    expect(report.cpuTimeUs).toBeLessThan(400_000);
  });

  it.each(['pause();', 'raise(SIGSTOP);'])('stops a program that waits: %s', async (statement) => {
    const { classification, report } = await execute(
      `#include <csignal>\n#include <unistd.h>\nint main(){${statement}}`,
      { timeLimitMs: 200 },
    );
    expect(classification).toEqual(failed('TLE'));
    expect(report).toMatchObject({ cpuLimitExceeded: false, wallLimitExceeded: true });
    expect(report.wallTimeUs).toBeLessThan(1_600_000);
  });

  it('counts CPU time used by child processes', async () => {
    const { classification } = await execute(
      `#include <sys/wait.h>
       #include <unistd.h>
       int main(){ if(fork()==0) for(volatile int i=0;;)i=i+1; wait(nullptr); }`,
      { timeLimitMs: 300 },
    );
    expect(classification).toEqual(failed('TLE'));
  });
});

describe('memory', () => {
  it('kills allocation beyond the limit without using swap', async () => {
    const { classification, report } = await execute(
      '#include <cstdlib>\n#include <cstring>\nint main(){for(;;)memset(malloc(1<<20),1,1<<20);}',
      { memoryLimitMb: 64 },
    );
    expect(classification).toEqual(failed('MLE'));
    // gVisor's supervisor stops the program after the limit is crossed, not at it, and
    // the host's limit bounds how far. The container settings test covers swap there.
    expect(report.memoryPeakBytes).toBeLessThanOrEqual((GVISOR ? 128 : 64) * MIB);
    if (GVISOR) return;

    const { stdout } = await execute(`
      #include <fstream>
      #include <iostream>
      int main(){ std::cout << std::ifstream("/sys/fs/cgroup/memory.swap.max").rdbuf(); }`);
    expect(stdout).toBe('0\n');
  });

  it('reports MLE when many small processes exceed the limit together', async () => {
    const { classification } = await execute(
      `#include <cstdlib>
       #include <unistd.h>
       int main(){ for(int i=0;i<40;i++) if(fork()==0) break;
         auto p=(volatile char*)malloc(8<<20); for(int i=0;i<8<<20;i++) p[i]=1; pause(); }`,
      { memoryLimitMb: 64 },
    );
    expect(classification).toEqual(failed('MLE'));
  });
});

describe('output', () => {
  it('stops endless stdout at the cap', async () => {
    const { classification, report, stdout } = await execute(
      '#include <cstdio>\nint main(){for(;;)puts("spam spam spam spam");}',
    );
    expect(classification).toEqual(failed('RE', 'OUTPUT_LIMIT'));
    expect(stdout.length).toBe(16 * MIB);
    expect(report.stdoutBytes).toBe(16 * MIB);
  });

  it('keeps a bounded part of endless stderr', async () => {
    const { classification, report, stderr } = await execute(
      '#include <cstdio>\nint main(){for(;;)fputs("spam spam spam spam\\n",stderr);}',
      { timeLimitMs: 300 },
    );
    expect(classification).toEqual(failed('TLE'));
    expect(report.stderrTruncated).toBe(true);
    expect(stderr.length).toBe(64 * 1024);
  });

  it('gives the program the default SIGPIPE behaviour', async () => {
    const { report } = await execute(
      '#include <unistd.h>\nint main(){int p[2]; pipe(p); close(p[0]); write(p[1],"x",1);}',
    );
    expect(report.signal).toBe(13);
  });
});

describe('disk', () => {
  it('bounds /tmp', async () => {
    const { stdout } = await execute(
      `#include <csignal>
       #include <cstdio>
       #include <fcntl.h>
       #include <string>
       #include <unistd.h>
       int main(){
         signal(SIGXFSZ, SIG_IGN);
         static char block[1<<20];
         long total=0;
         for(int f=0;f<4;f++){
           int fd=open(("/tmp/"+std::to_string(f)).c_str(),O_CREAT|O_WRONLY,0600);
           for(ssize_t n; (n=write(fd,block,sizeof block))>0;) total+=n;
         }
         printf("%ld\\n", total);
       }`,
      { memoryLimitMb: 256 },
    );
    expect(Number(stdout)).toBe(64 * MIB);
  });
});
