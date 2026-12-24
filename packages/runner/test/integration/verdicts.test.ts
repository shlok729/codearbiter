import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { InfrastructureError, judge, loadConfig } from '../../src/index.ts';
import { FIXTURES } from '../support/fixtures.ts';
import { execute, GVISOR, submission } from '../support/sandbox.ts';

const config = loadConfig();

/** Container creations for one judge run, as recorded by the Docker daemon. */
function createdContainers(judgeRunId: string, since: number): { id: string; stage: string }[] {
  const output = execFileSync('docker', [
    'events',
    `--since=${since}`,
    `--until=${Math.ceil(Date.now() / 1000)}`,
    `--filter=label=codearbiter.judge-run=${judgeRunId}`,
    '--filter=event=create',
    '--format={{.Actor.ID}} {{index .Actor.Attributes "codearbiter.stage"}}',
  ]).toString();
  return output
    .split('\n')
    .filter(Boolean)
    .map((line) => {
      const [id = '', stage = ''] = line.split(' ');
      return { id, stage };
    });
}

describe('verdicts', () => {
  it.each(FIXTURES)('$name gives $verdict', async ({ request, verdict, reason }) => {
    const result = await judge(request(), config);
    expect(result).toMatchObject({ verdict, verdictReason: reason ?? null });
  });

  it('gives an infrastructure error, not a verdict, when the image is missing', async () => {
    const broken = { ...config, images: { CPP20: 'codearbiter/does-not-exist:none' } };
    await expect(judge(submission('int main(){}', [['', '']]), broken)).rejects.toThrow(
      InfrastructureError,
    );
  });
});

describe('judging', () => {
  it('compiles once, uses a new container per test and stops at the first failure', async () => {
    const request = submission(
      '#include <iostream>\nint main(){int n; std::cin>>n; std::cout<<n*2<<"\\n";}',
      [
        ['1', '2\n'],
        ['2', '4\n'],
        ['3', 'wrong\n'],
        ['4', '8\n'],
        ['5', '10\n'],
      ],
    );
    const since = Math.floor(Date.now() / 1000);
    const result = await judge(request, config);

    expect(result.verdict).toBe('WA');
    expect(result.tests.map((test) => test.outcome)).toEqual(['AC', 'AC', 'WA', 'SKIPPED', 'SKIPPED']);
    expect(result.tests[4]).toEqual({ ordinal: 5, outcome: 'SKIPPED', timeMs: null, memoryKb: null });

    const created = createdContainers(request.judgeRunId, since);
    expect(created.map((container) => container.stage)).toEqual(['compile', 'run', 'run', 'run']);
    expect(new Set(created.map((container) => container.id)).size).toBe(4);
  });

  it('keeps no state between tests', async () => {
    const source = `
      #include <fstream>
      #include <iostream>
      int main() {
        std::cout << (std::ifstream("/tmp/state") ? "seen" : "fresh") << "\\n";
        std::ofstream("/tmp/state") << "x";
      }`;
    const result = await judge(submission(source, [['', 'fresh'], ['', 'fresh']]), config);
    expect(result.verdict).toBe('AC');
  });

  it('returns compiler diagnostics for CE', async () => {
    const result = await judge(submission('int main() { return x; }', [['', '']]), config);
    expect(result.verdict).toBe('CE');
    expect(result.compileOutput).toContain("main.cpp:1:21: error: 'x' was not declared");
    expect(result.tests).toEqual([{ ordinal: 1, outcome: 'SKIPPED', timeMs: null, memoryKb: null }]);
  });

  it('transfers large input and output without loss', async () => {
    const lines = Array.from({ length: 800_000 }, (_, i) => String(i * 7)).join('\n') + '\n';
    const source = '#include <iostream>\nint main(){std::cout<<std::cin.rdbuf();}';
    const result = await judge(submission(source, [[lines, lines]], { timeLimitMs: 2000 }), config);
    expect(result.verdict).toBe('AC');
  });
});

describe('measurement', () => {
  it('reports the memory a program touches, plus bounded overhead', async () => {
    const { report } = await execute(
      // Volatile, or GCC removes the writes.
      `#include <cstdlib>
       #include <unistd.h>
       int main(){auto p=(volatile char*)malloc(64<<20);for(int i=0;i<64<<20;i++)p[i]=1; ${
         // Memory is sampled every 5 ms there, so a peak must last to be seen.
         GVISOR ? 'usleep(50000);' : ''
       }}`,
    );
    const mib = report.memoryPeakBytes / 1024 / 1024;
    expect(mib).toBeGreaterThanOrEqual(64);
    expect(mib).toBeLessThan(72);
  });

  it('sums CPU time over threads and does not count sleep', async () => {
    const spin = `
      #include <chrono>
      #include <ctime>
      #include <thread>
      void spin() {
        timespec t;
        do clock_gettime(CLOCK_THREAD_CPUTIME_ID, &t); while (t.tv_nsec < 150'000'000);
      }`;
    const threads = await execute(`${spin} int main(){std::thread a(spin), b(spin); a.join(); b.join();}`);
    expect(threads.report.cpuTimeUs).toBeGreaterThanOrEqual(300_000);
    expect(threads.report.cpuTimeUs).toBeLessThan(400_000);

    const sleeping = await execute(
      `${spin} int main(){std::this_thread::sleep_for(std::chrono::milliseconds(500));}`,
    );
    expect(sleeping.report.wallTimeUs).toBeGreaterThanOrEqual(500_000);
    expect(sleeping.report.cpuTimeUs).toBeLessThan(50_000);
  });
});
