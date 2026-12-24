// The whole system, for real: a production build of the web app in front of the
// API, publisher, judge workers, PostgreSQL, Redis and Docker sandboxes.
import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const NEXT = fileURLToPath(new URL('../node_modules/next/dist/bin/next', import.meta.url));
// Run as a program, not imported: this package has no access to the database.
const STACK = fileURLToPath(
  new URL('../../judge-worker/test/support/serve-stack.ts', import.meta.url),
);

export interface Admin {
  email: string;
  password: string;
}

interface Ready {
  apiUrl: string;
  closedApiUrl: string;
  admin: Admin;
}

export default async function setup(): Promise<() => Promise<void>> {
  const [webPort, closedPort] = [await freePort(), await freePort()];
  const origin = `http://localhost:${webPort}`;
  const closedOrigin = `http://localhost:${closedPort}`;
  const env = { ...process.env, NEXT_TELEMETRY_DISABLED: '1' };

  const stack = spawn(process.execPath, [STACK], {
    env: { ...env, APP_ORIGIN: origin, CLOSED_APP_ORIGIN: closedOrigin },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const stackExited = exit(stack);
  const webs: ChildProcess[] = [];

  async function teardown(): Promise<void> {
    for (const web of webs) web.kill('SIGTERM');
    // It stops every process, then fails if a container or job directory is left.
    stack.stdin.end();
    const code = await stackExited;
    if (code !== 0) throw new Error(`the test stack exited with ${code}`);
  }

  try {
    const [ready] = await Promise.all([
      readyLine(stack, stackExited),
      run(spawn(process.execPath, [NEXT, 'build'], { cwd: WEB, env, stdio: 'inherit' })),
    ]);
    const start = (port: number, apiUrl: string) =>
      spawn(process.execPath, [NEXT, 'start', '-H', '127.0.0.1', '-p', String(port)], {
        cwd: WEB,
        env: { ...env, API_URL: apiUrl },
        stdio: ['ignore', 'ignore', 'inherit'],
      });
    webs.push(start(webPort, ready.apiUrl), start(closedPort, ready.closedApiUrl));
    await Promise.all([responding(`${origin}/login`), responding(`${closedOrigin}/login`)]);

    process.env['E2E_BASE_URL'] = origin;
    process.env['E2E_CLOSED_URL'] = closedOrigin;
    process.env['E2E_ADMIN'] = JSON.stringify(ready.admin);
  } catch (error) {
    await teardown().catch(console.error);
    throw error;
  }
  return teardown;
}

function readyLine(stack: ChildProcess, exited: Promise<number | null>): Promise<Ready> {
  return new Promise((resolve, reject) => {
    if (!stack.stdout) throw new Error('no output from the test stack');
    createInterface({ input: stack.stdout }).on('line', (line) => {
      if (line.startsWith('{"ready":true')) resolve(JSON.parse(line) as Ready);
      else console.log(line);
    });
    void exited.then((code) => {
      reject(new Error(`the test stack exited with ${code} before it was ready`));
    });
  });
}

const exit = (child: ChildProcess) =>
  new Promise<number | null>((resolve) => child.once('exit', resolve));

async function run(child: ChildProcess): Promise<void> {
  const code = await exit(child);
  if (code !== 0) throw new Error(`${child.spawnargs.join(' ')} exited with ${code}`);
}

async function responding(url: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) throw new Error(`${url} did not respond`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === 'string') reject(new Error('no port'));
        else resolve(address.port);
      });
    });
  });
}
