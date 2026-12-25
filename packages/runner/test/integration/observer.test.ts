import { Language } from '@codearbiter/shared';
import { describe, expect, it } from 'vitest';
import {
  findImageId,
  judge,
  listJobDirectories,
  listJudgeContainers,
  probeSandbox,
  requireRuntime,
  loadConfig,
} from '../../src/index.ts';
import { submission } from '../support/sandbox.ts';

const config = loadConfig();
const ECHO = '#include <cstdio>\nint main(){int n; scanf("%d",&n); printf("%d\\n",n);}';

describe('following a run', () => {
  it('reports each step in order, with output, before going on', async () => {
    const steps: string[] = [];
    const containers: string[] = [];
    const request = submission(ECHO, [['1', '1'], ['2', 'no'], ['3', '3']]);
    const result = await judge(request, config, undefined, {
      compiled: () => Promise.resolve(void steps.push('compiled')),
      tested: async ({ ordinal, outcome }, stdout) => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        steps.push(`${ordinal} ${outcome} ${stdout.toString().trim()}`);
      },
      container: ({ stage, startMs, executeMs }) => {
        containers.push(stage);
        expect(startMs).toBeGreaterThan(0);
        // Compiling takes hundreds of milliseconds, and echoing a number far less.
        if (stage === 'compile') expect(executeMs).toBeGreaterThan(50);
        else expect(executeMs).toBeLessThan(startMs);
      },
    });
    expect(steps).toEqual(['compiled', '1 AC 1', '2 WA 2']);
    expect(containers).toEqual(['compile', 'run', 'run']);
    expect(result.tests.map((test) => test.outcome)).toEqual(['AC', 'WA', 'SKIPPED']);
  });

  it('stops when the observer throws', async () => {
    let tested = 0;
    const stop = new Error('lease lost');
    await expect(
      judge(submission(ECHO, [['1', '1'], ['2', '2']]), config, undefined, {
        tested: () => {
          tested++;
          return Promise.reject(stop);
        },
      }),
    ).rejects.toBe(stop);
    expect(tested).toBe(1);
  });
});

describe('finding what a run left', () => {
  it('names the run and lease of containers and job directories', async () => {
    const request = submission('int main(){for(volatile int i=0;;)i=i+1;}', [['', '']], {
      timeLimitMs: 3000,
    });
    const abort = new AbortController();
    const running = judge(request, config, abort.signal);
    running.catch(() => undefined);
    const mine = <T extends { judgeRunId: string }>(all: T[]) =>
      all.filter((one) => one.judgeRunId === request.judgeRunId);
    await expect.poll(async () => mine(await listJudgeContainers()), { timeout: 10_000 }).toMatchObject([
      { leaseToken: request.leaseToken },
    ]);
    expect(mine(await listJobDirectories(config.jobRoot))).toMatchObject([
      { leaseToken: request.leaseToken },
    ]);
    abort.abort();
    await expect(running).rejects.toThrow();
    expect(mine(await listJudgeContainers())).toEqual([]);
    expect(mine(await listJobDirectories(config.jobRoot))).toEqual([]);
  });
});

describe('sandbox details', () => {
  it('are checked before judging', async () => {
    await requireRuntime(config.runtime);
    await expect(requireRuntime('nope' as 'runc')).rejects.toThrow('no runtime named nope');
    await Promise.all(Language.options.map((language) => probeSandbox(language, config)));
    const broken = { ...config, images: { CPP20: 'codearbiter/does-not-exist:none' } };
    await expect(probeSandbox('CPP20', broken)).rejects.toThrow('cannot create container');
  });

  it('give an image ID that can be used to judge', async () => {
    const id = await findImageId(config.images.CPP20 ?? '');
    expect(id).toMatch(/^sha256:/);
    expect(await findImageId('codearbiter/does-not-exist:none')).toBeNull();
    const pinned = { ...config, images: { CPP20: id ?? '' } };
    expect((await judge(submission(ECHO, [['1', '1']]), pinned)).verdict).toBe('AC');
  });
});
