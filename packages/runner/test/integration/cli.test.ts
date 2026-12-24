import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { JudgeResult } from '@codearbiter/shared';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listManagedContainers } from '../../src/index.ts';

const CLI = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));
let directory: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'codearbiter-cli-'));
  await mkdir(join(directory, 'tests'));
  await mkdir(join(directory, 'jobs'));
  await writeFile(join(directory, 'tests/1.in'), '1 2\n');
  await writeFile(join(directory, 'tests/1.out'), '3\n');
  await writeFile(
    join(directory, 'sum.cpp'),
    '#include <iostream>\nint main(){int a,b; std::cin>>a>>b; std::cout<<a+b;}',
  );
  await writeFile(
    join(directory, 'Sum.java'),
    'import java.util.*; public class Main { public static void main(String[] a) { var in = new Scanner(System.in); System.out.println(in.nextInt() + in.nextInt()); } }',
  );
  await writeFile(join(directory, 'sum.py'), 'print(sum(map(int, input().split())))');
  await writeFile(join(directory, 'sleep.cpp'), '#include <unistd.h>\nint main(){pause();}');
});
afterAll(async () => {
  await rm(directory, { recursive: true });
});

function start(source: string, extra: string[], env: Record<string, string>, language = 'cpp20') {
  const child = spawn(
    CLI,
    ['run', '--language', language, '--source', join(directory, source)]
      .concat(['--tests', join(directory, 'tests')])
      .concat(extra),
    { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] },
  );
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
  const done = new Promise<{ code: number | null; stdout: string; stderr: string }>((resolve) => {
    child.on('close', (code) => {
      resolve({ code, stdout, stderr });
    });
  });
  return { child, done };
}

describe('arbiter-runner', () => {
  it('prints a valid JSON result', async () => {
    const { code, stdout } = await start('sum.cpp', ['--json'], {}).done;
    expect(code).toBe(0);
    expect(JudgeResult.parse(JSON.parse(stdout))).toMatchObject({ verdict: 'AC' });
  });

  it.each([
    ['java', 'Sum.java'],
    ['python', 'sum.py'],
  ])('judges %s', async (language, source) => {
    const { code, stdout } = await start(source, ['--json'], {}, language).done;
    expect(code).toBe(0);
    expect(JudgeResult.parse(JSON.parse(stdout))).toMatchObject({ verdict: 'AC' });
  });

  it('exits with 2 on an unknown runtime', async () => {
    const { code, stderr } = await start('sum.cpp', [], { SANDBOX_RUNTIME: 'gvisor' }).done;
    expect(code).toBe(2);
    expect(stderr).toContain('SANDBOX_RUNTIME');
  });

  it('reports IE and exits with 1 when the image is missing', async () => {
    const env = { SANDBOX_IMAGE_CPP20: 'codearbiter/does-not-exist:none' };
    const { code, stdout, stderr } = await start('sum.cpp', ['--json'], env).done;
    expect(code).toBe(1);
    expect(JudgeResult.parse(JSON.parse(stdout))).toMatchObject({ verdict: 'IE' });
    expect(stderr).toContain('No such image');
  });

  it('exits with 2 on invalid usage', async () => {
    const { code, stderr } = await start('sum.cpp', ['--time-limit-ms', 'soon'], {}).done;
    expect(code).toBe(2);
    expect(stderr).toContain('timeLimitMs');
  });

  it.each([
    ['SIGINT', 130, 'compile'],
    ['SIGTERM', 143, 'compile'],
    ['SIGINT', 130, 'run'],
    ['SIGTERM', 143, 'run'],
  ] as const)('cleans up after %s (exit %i) in the %s stage', async (signal, exitCode, stage) => {
    const instance = `cli-${randomUUID()}`;
    const jobs = await mkdtemp(join(directory, 'jobs/'));
    const env = { JUDGE_INSTANCE_ID: instance, JUDGE_JOB_ROOT: jobs };
    const { child, done } = start('sleep.cpp', ['--time-limit-ms', '20000'], env);

    const seen = new Set<string>();
    await expect
      .poll(
        async () => {
          for (const name of await listManagedContainers(instance)) seen.add(name);
          return seen.size;
        },
        { timeout: 30_000, interval: 50 },
      )
      .toBe(stage === 'compile' ? 1 : 2);
    child.kill(signal);

    expect((await done).code).toBe(exitCode);
    expect(await listManagedContainers(instance)).toEqual([]);
    expect(await readdir(jobs)).toEqual([]);
  });
});
