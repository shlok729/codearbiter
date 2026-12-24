import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../../src/index.ts';
import { loadTests } from '../../src/test-files.ts';

describe('loadTests', () => {
  let directory: string;
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'codearbiter-unit-'));
  });
  afterEach(async () => {
    await rm(directory, { recursive: true });
  });
  const write = (files: Record<string, string>) =>
    Promise.all(Object.entries(files).map(([name, text]) => writeFile(join(directory, name), text)));

  it('sorts numbered tests by value', async () => {
    await write({ '10.in': 'ten', '10.out': '', '2.in': 'two', '2.out': '', 'notes.md': '' });
    const tests = await loadTests(directory);
    expect(tests.map((test) => Buffer.from(test.input).toString())).toEqual(['two', 'ten']);
  });

  it('rejects missing halves and empty directories', async () => {
    await expect(loadTests(directory)).rejects.toThrow('No .in files');
    await write({ '1.in': '', '1.out': '', '2.in': '', '3.out': '' });
    await expect(loadTests(directory)).rejects.toThrow('3.out, 2.in');
  });
});

describe('loadConfig', () => {
  it('uses defaults for unset and empty variables', () => {
    const config = loadConfig({ JUDGE_CPUSET: '' });
    expect(config.cpuset).toBeUndefined();
    expect(config.runtime).toBe('runc');
    expect(config.images).toEqual({
      CPP20: 'codearbiter/sandbox-cpp:dev',
      JAVA: 'codearbiter/sandbox-java:dev',
      PYTHON: 'codearbiter/sandbox-python:dev',
    });
  });

  it('accepts only runsc in production', () => {
    const config = loadConfig({ NODE_ENV: 'production', SANDBOX_RUNTIME: 'runsc' });
    expect(config.runtime).toBe('runsc');
  });

  it.each([
    { JUDGE_CPUSET: '0-3 --privileged' },
    { JUDGE_JOB_ROOT: 'relative/path' },
    { SANDBOX_RUNTIME: 'runcc' },
    { SANDBOX_RUNTIME: 'runsc --privileged' },
    { NODE_ENV: 'production' },
    { NODE_ENV: 'production', SANDBOX_RUNTIME: '' },
    { NODE_ENV: 'production', SANDBOX_RUNTIME: 'runc' },
    { JUDGE_JOB_ROOT: '/tmp/a,readonly=false' },
  ])('rejects %j', (env) => {
    expect(() => loadConfig(env)).toThrow('Invalid runner configuration');
  });
});
