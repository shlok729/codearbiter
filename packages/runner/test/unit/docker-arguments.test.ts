import { describe, expect, it } from 'vitest';
import { buildCreateArguments, type ContainerSpec } from '../../src/docker.ts';
import { COMPILE_LIMITS, runLimits } from '../../src/limits.ts';

const spec: ContainerSpec = {
  runtime: 'runc',
  image: 'image:tag',
  labels: { 'codearbiter.managed': 'true' },
  files: [{ hostPath: '/jobs/a/input', containerPath: '/sandbox/input' }],
  limits: runLimits({ timeLimitMs: 1000, memoryLimitMb: 256 }),
  cpuset: '0-11',
  seccompProfile: '/profiles/seccomp.json',
  mode: 'run',
  options: ['--cpu-ms', '1000'],
  program: ['/sandbox/program'],
};

describe('buildCreateArguments', () => {
  const args = buildCreateArguments('name', spec);

  it.each([
    '--runtime=runc',
    '--pull=never',
    '--network=none',
    '--user=10001:10001',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    '--security-opt=seccomp=/profiles/seccomp.json',
    '--read-only',
    '--ipc=none',
    '--log-driver=none',
    '--cpus=1',
    '--cpuset-cpus=0-11',
    '--pids-limit=64',
    '--memory=268435456',
    '--memory-swap=268435456',
    '--ulimit=stack=268435456',
    '--ulimit=core=0',
    '--mount=type=bind,src=/jobs/a/input,dst=/sandbox/input,readonly',
  ])('passes %s', (argument) => {
    expect(args).toContain(argument);
  });

  it('never weakens the sandbox', () => {
    const text = args.join(' ');
    for (const forbidden of ['--init', '--privileged', '--cap-add', 'docker.sock', '--env', '-v ']) {
      expect(text).not.toContain(forbidden);
    }
    const mounts = args.filter((argument) => argument.startsWith('--mount'));
    expect(mounts.every((mount) => mount.endsWith(',readonly'))).toBe(true);
  });

  it('puts the image and command last', () => {
    expect(args.slice(-6)).toEqual([
      ...['image:tag', 'run', '--cpu-ms', '1000', '--', '/sandbox/program'],
    ]);
  });

  it('leaves process limits per user out under runc, where they count the whole host', () => {
    expect(args.join(' ')).not.toMatch(/nproc|--memory-bytes/);
  });

  it('moves the limits into the sandbox under runsc and keeps a backstop on the host', () => {
    const gvisor = buildCreateArguments('name', { ...spec, runtime: 'runsc' });
    expect(gvisor).toEqual(
      expect.arrayContaining(['--runtime=runsc', '--ulimit=nproc=64', '--pids-limit=512']),
    );
    expect(gvisor).toEqual(
      expect.arrayContaining(['--memory=335544320', '--memory-swap=335544320', '--ulimit=stack=335544320']),
    );
    expect(gvisor.slice(gvisor.indexOf('image:tag') + 1).slice(0, 3)).toEqual([
      ...['run', '--memory-bytes', '268435456'],
    ]);
    // Nothing else may differ.
    const same = (list: string[]) =>
      list.filter((argument) => !/runtime|memory|pids|nproc|stack|^\d+$/.test(argument));
    expect(same(gvisor)).toEqual(same(args));
  });

  it('omits optional settings that are not configured', () => {
    const text = buildCreateArguments('name', {
      ...spec,
      cpuset: undefined,
      limits: COMPILE_LIMITS,
    }).join(' ');
    expect(text).not.toContain('--cpuset-cpus');
    expect(text).not.toContain('--ulimit=stack');
  });
});
