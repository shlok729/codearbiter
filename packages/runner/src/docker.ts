import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { InfrastructureError } from './errors.ts';
import { HOST_DEADLINE_MARGIN_MS, type SandboxLimits } from './limits.ts';
import { parseReport, type SupervisorReport } from './report.ts';
import { applyLimits, type SandboxRuntime } from './runtime.ts';

const COMMAND_TIMEOUT_MS = 30_000;
const MAX_REPORT_BYTES = 512 * 1024;

export const LABELS = {
  managed: 'codearbiter.managed',
  instance: 'codearbiter.instance',
  judgeRun: 'codearbiter.judge-run',
  leaseToken: 'codearbiter.lease-token',
  stage: 'codearbiter.stage',
} as const;

export interface ContainerSpec {
  runtime: SandboxRuntime;
  image: string;
  labels: Record<string, string>;
  /** Read-only files. No writable host path is ever mounted. */
  files: { hostPath: string; containerPath: string }[];
  limits: SandboxLimits;
  cpuset: string | undefined;
  seccompProfile: string;
  /** What the supervisor does. It is the image's entrypoint. */
  mode: 'compile' | 'run';
  /** Its other options, except those that depend on the runtime. */
  options: string[];
  program: string[];
}

export interface ContainerResult {
  report: SupervisorReport | null;
  /** Why there is no report. */
  reportError: string | null;
  dockerOomKilled: boolean;
  stdout: Buffer;
}

/** Where the time of one container went. */
export interface ContainerTiming {
  stage: 'compile' | 'run';
  /** Creating and starting it, and collecting its output. Not removing it. */
  startMs: number;
  /** The compiler or program itself, by the supervisor's clock. */
  executeMs: number;
}

export function buildCreateArguments(name: string, spec: ContainerSpec): string[] {
  const { limits } = spec;
  const applied = applyLimits(spec.runtime, limits);
  return [
    'create',
    `--runtime=${spec.runtime}`,
    `--name=${name}`,
    '--pull=never',
    ...Object.entries(spec.labels).map(([key, value]) => `--label=${key}=${value}`),
    '--network=none',
    '--user=10001:10001',
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges',
    `--security-opt=seccomp=${spec.seccompProfile}`,
    '--read-only',
    `--tmpfs=/tmp:rw,noexec,nosuid,nodev,size=${limits.tmpfsBytes}`,
    `--memory=${applied.hostMemoryBytes}`,
    `--memory-swap=${applied.hostMemoryBytes}`,
    '--cpus=1',
    ...(spec.cpuset ? [`--cpuset-cpus=${spec.cpuset}`] : []),
    `--pids-limit=${applied.hostPids}`,
    ...(applied.guestPids === null ? [] : [`--ulimit=nproc=${applied.guestPids}`]),
    '--ulimit=core=0',
    '--ulimit=nofile=256',
    `--ulimit=fsize=${limits.fileBytes}`,
    ...(applied.stackBytes === null ? [] : [`--ulimit=stack=${applied.stackBytes}`]),
    '--ipc=none',
    '--log-driver=none',
    ...spec.files.map(
      (file) => `--mount=type=bind,src=${file.hostPath},dst=${file.containerPath},readonly`,
    ),
    spec.image,
    spec.mode,
    ...(applied.supervisorMemoryBytes === null
      ? []
      : ['--memory-bytes', String(applied.supervisorMemoryBytes)]),
    ...spec.options,
    '--',
    ...spec.program,
  ];
}

interface CommandResult {
  code: number | null;
  stdout: Buffer;
  stdoutBytes: number;
  stderr: Buffer;
}

/**
 * Runs the Docker CLI. It gets its own session, so Ctrl-C in a terminal reaches
 * only this process, which then removes the container itself.
 */
function docker(
  args: string[],
  options: { timeoutMs?: number | null; maxStdout?: number } = {},
): Promise<CommandResult> {
  const { timeoutMs = COMMAND_TIMEOUT_MS, maxStdout = 1024 * 1024 } = options;
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    const stdout = collect(maxStdout);
    const stderr = collect(MAX_REPORT_BYTES);
    child.stdout.on('data', stdout.add);
    child.stderr.on('data', stderr.add);
    const timer =
      timeoutMs === null
        ? undefined
        : setTimeout(() => {
            child.kill('SIGKILL');
          }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(new InfrastructureError(`cannot run docker: ${error.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({
        code,
        stdout: stdout.data(),
        stdoutBytes: stdout.bytes(),
        stderr: stderr.data(),
      });
    });
  });
}

/** Keeps at most `limit` bytes but counts them all. */
function collect(limit: number) {
  const chunks: Buffer[] = [];
  let kept = 0;
  let total = 0;
  return {
    add: (chunk: Buffer) => {
      total += chunk.length;
      const part = chunk.subarray(0, limit - kept);
      if (part.length > 0) chunks.push(part);
      kept += part.length;
    },
    data: () => Buffer.concat(chunks),
    bytes: () => total,
  };
}

const describeFailure = (result: CommandResult) =>
  result.stderr.toString('utf8').trim().slice(0, 500) || `exit code ${String(result.code)}`;

/** Removes a container, running or not. Succeeds if it is already gone. */
export async function removeContainer(name: string): Promise<void> {
  let failure = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await docker(['rm', '--force', '--volumes', name]);
    failure = describeFailure(result);
    if (result.code === 0 || /No such container/i.test(failure)) return;
    await new Promise((resolve) => setTimeout(resolve, 200 * (attempt + 1)));
  }
  throw new InfrastructureError(`cannot remove container ${name}: ${failure}`);
}

/** Names of managed containers in any state, optionally for one runner instance. */
export async function listManagedContainers(instanceId?: string): Promise<string[]> {
  const filter = instanceId ? `${LABELS.instance}=${instanceId}` : `${LABELS.managed}=true`;
  const result = await docker(['ps', '--all', `--filter=label=${filter}`, '--format={{.Names}}']);
  if (result.code !== 0) throw new InfrastructureError(describeFailure(result));
  return result.stdout.toString('utf8').split('\n').filter(Boolean);
}

/** Managed containers in any state, with the run and lease that each was made for. */
export async function listJudgeContainers(): Promise<
  { name: string; judgeRunId: string; leaseToken: string }[]
> {
  const fields = [`{{.Names}}`, `{{.Label "${LABELS.judgeRun}"}}`, `{{.Label "${LABELS.leaseToken}"}}`];
  const result = await docker([
    'ps',
    '--all',
    `--filter=label=${LABELS.managed}=true`,
    `--format=${fields.join(' ')}`,
  ]);
  if (result.code !== 0) throw new InfrastructureError(describeFailure(result));
  const lines = result.stdout.toString('utf8').split('\n').filter(Boolean);
  return lines.map((line) => {
    const [name = '', judgeRunId = '', leaseToken = ''] = line.split(' ');
    return { name, judgeRunId, leaseToken };
  });
}

/** Fails if Docker cannot be reached or does not know the runtime. */
export async function requireRuntime(runtime: SandboxRuntime): Promise<void> {
  const result = await docker(['info', '--format={{range $name, $_ := .Runtimes}}{{$name}} {{end}}']);
  const known = result.stdout.toString('utf8').trim().split(' ');
  if (result.code !== 0 || known[0] === '') throw new InfrastructureError(describeFailure(result));
  if (!known.includes(runtime)) {
    throw new InfrastructureError(`Docker has no runtime named ${runtime}, only ${known.join(', ')}`);
  }
}

/** The ID of a local image, or null if there is none. */
export async function findImageId(image: string): Promise<string | null> {
  const result = await docker(['image', 'inspect', '--format={{.Id}}', image]);
  return result.code === 0 ? result.stdout.toString('utf8').trim() : null;
}

/**
 * Creates one container, runs it to completion and always removes it.
 *
 * Create and start are separate so that the container's name is known before
 * anything can be interrupted, and so that Docker's own errors cannot be
 * confused with the program's.
 */
export async function runContainer(
  spec: ContainerSpec,
  signal?: AbortSignal,
  onTiming?: (timing: ContainerTiming) => void,
): Promise<ContainerResult> {
  signal?.throwIfAborted();
  const startedAt = performance.now();
  const name = `arbiter-${randomUUID()}`;
  const deadline = { passed: false };
  let removal: Promise<void> | undefined;
  const stop = () => {
    removal ??= removeContainer(name);
    // The `finally` block below awaits it and reports any failure.
    removal.catch(() => undefined);
  };

  try {
    const created = await docker(buildCreateArguments(name, spec));
    if (created.code !== 0) {
      throw new InfrastructureError(`cannot create container: ${describeFailure(created)}`);
    }
    signal?.throwIfAborted();
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(() => {
      deadline.passed = true;
      stop();
    }, spec.limits.wallMs + HOST_DEADLINE_MARGIN_MS);

    let finished: CommandResult;
    try {
      finished = await docker(['start', '--attach', name], {
        timeoutMs: null,
        maxStdout: spec.limits.outputBytes,
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
    signal?.throwIfAborted();
    if (deadline.passed) throw new InfrastructureError('the supervisor missed the host deadline');

    const totalMs = performance.now() - startedAt;
    const result = await interpret(name, spec.runtime, finished);
    if (result.report) {
      const executeMs = result.report.wallTimeUs / 1000;
      onTiming?.({ stage: spec.mode, startMs: Math.max(totalMs - executeMs, 0), executeMs });
    }
    return result;
  } finally {
    stop();
    await removal;
  }
}

async function interpret(
  name: string,
  runtime: SandboxRuntime,
  finished: CommandResult,
): Promise<ContainerResult> {
  const { stdout } = finished;
  const parsed = parseReport(finished.stderr.toString('utf8'));
  if (parsed.ok) {
    const { report } = parsed;
    // A runtime can be registered under any name.
    if (report.gvisor !== (runtime === 'runsc')) {
      return failed(`the sandbox did not run on ${runtime}`, false);
    }
    // The supervisor counts what it sent, so a stream cut short is noticed here
    // instead of being compared and reported as WA.
    if (finished.stdoutBytes !== report.stdoutBytes + report.artifactBytes) {
      return failed('container output was lost', false);
    }
    return { report, reportError: null, dockerOomKilled: false, stdout };
  }

  const inspected = await docker(['inspect', '--format={{.State.OOMKilled}}', name]);
  return failed(parsed.error, inspected.stdout.toString('utf8').trim() === 'true');

  function failed(reportError: string, dockerOomKilled: boolean): ContainerResult {
    return { report: null, reportError, dockerOomKilled, stdout };
  }
}
