import { spawn, type ChildProcess } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export interface LogLine {
  msg?: string;
  judgeRunId?: string;
  [key: string]: unknown;
}

/** One of our programs, running as a separate process, as in production. */
export class Process {
  readonly id: string;
  readonly logs: LogLine[] = [];
  /** Everything it printed, for leak checks and crash reports. */
  output = '';
  readonly exited: Promise<number | null>;
  readonly #child: ChildProcess;

  constructor(id: string, entrypoint: string, env: Record<string, string>) {
    this.id = id;
    const path = fileURLToPath(new URL(`../../../${entrypoint}`, import.meta.url));
    this.#child = spawn(process.execPath, [path], {
      env: { PATH: process.env['PATH'] ?? '', HOME: process.env['HOME'] ?? '', ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let line = '';
    const read = (chunk: Buffer) => {
      this.output += chunk.toString();
      line += chunk.toString();
      const lines = line.split('\n');
      line = lines.pop() ?? '';
      for (const text of lines) {
        try {
          this.logs.push(JSON.parse(text) as LogLine);
        } catch {
          // Not a log line, such as a crash. It stays in `output`.
        }
      }
    };
    this.#child.stdout?.on('data', read);
    this.#child.stderr?.on('data', read);
    this.exited = new Promise((resolve) => {
      this.#child.once('exit', resolve);
    });
  }

  get running(): boolean {
    return this.#child.exitCode === null && this.#child.signalCode === null;
  }

  signal(signal: NodeJS.Signals): void {
    this.#child.kill(signal);
  }

  logged(message: string, judgeRunId?: string): LogLine[] {
    return this.logs.filter(
      (line) => line.msg === message && (!judgeRunId || line.judgeRunId === judgeRunId),
    );
  }

  async started(message: string): Promise<this> {
    await until(`${this.id} to start`, () => {
      if (!this.running) throw new Error(`${this.id} exited:\n${this.output}`);
      return this.logged(message).length > 0;
    });
    return this;
  }

  /** Asks it to stop, and returns its exit code. */
  async stop(): Promise<number | null> {
    if (this.running) {
      this.signal('SIGCONT');
      this.signal('SIGTERM');
    }
    return this.exited;
  }

  async kill(): Promise<void> {
    if (this.running) this.signal('SIGKILL');
    await this.exited;
  }
}

/** The value of each series on a metrics page, by its full name with labels. */
export async function scrape(port: string): Promise<Map<string, number>> {
  const reply = await fetch(`http://127.0.0.1:${port}/metrics`);
  if (!reply.ok) throw new Error(`metrics answered ${reply.status}`);
  const lines = (await reply.text()).split('\n').filter((line) => line && !line.startsWith('#'));
  return new Map(
    lines.map((line) => {
      const end = line.lastIndexOf(' ');
      return [line.slice(0, end), Number(line.slice(end + 1))];
    }),
  );
}

/** Polls until `check` gives something truthy, and returns it. */
export async function until<T>(
  what: string,
  check: () => T | Promise<T>,
  timeoutMs = 60_000,
): Promise<NonNullable<T>> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
