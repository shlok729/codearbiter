// Real PostgreSQL in a throwaway container, for integration tests only.
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const PACKAGE_DIR = fileURLToPath(new URL('../..', import.meta.url));
const TEMPLATE = 'codearbiter_template';

export interface Container {
  id: string;
  /** Host port bound on 127.0.0.1. */
  port: number;
  stop(): Promise<void>;
}

export async function startContainer(options: {
  image: string;
  containerPort: number;
  dockerArgs?: string[];
  command?: string[];
  ready: string[];
}): Promise<Container> {
  const hostPort = await freePort();
  const { stdout } = await run('docker', [
    'run',
    '--detach',
    '--label=codearbiter.test',
    // A fixed port, so that it is the same after a stop and start.
    `--publish=127.0.0.1:${hostPort}:${options.containerPort}`,
    ...(options.dockerArgs ?? []),
    options.image,
    ...(options.command ?? []),
  ]);
  const id = stdout.trim();
  const container: Container = {
    id,
    port: hostPort,
    stop: async () => {
      await run('docker', ['rm', '--force', '--volumes', id]);
    },
  };
  try {
    await waitUntilReady(id, options.ready);
  } catch (error) {
    await container.stop();
    throw error;
  }
  return container;
}

export async function waitUntilReady(id: string, command: string[]): Promise<void> {
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      await run('docker', ['exec', id, ...command]);
      return;
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await sleep(200);
    }
  }
}

export function freePort(): Promise<number> {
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

export interface TestRedis extends Container {
  url: string;
}

export async function startRedis(): Promise<TestRedis> {
  const password = randomBytes(12).toString('hex');
  const container = await startContainer({
    image: 'redis:8.12-alpine',
    containerPort: 6379,
    command: ['redis-server', '--requirepass', password, '--maxmemory-policy', 'noeviction'],
    ready: ['sh', '-c', `REDISCLI_AUTH=${password} redis-cli ping | grep -q PONG`],
  });
  return { ...container, url: `redis://:${password}@127.0.0.1:${container.port}` };
}

export interface TestPostgres extends Container {
  password: string;
  url(database: string): string;
  /** A new, migrated, empty database. Returns its URL. */
  createDatabase(): string;
}

export const PG_READY = ['pg_isready', '-h', '127.0.0.1', '-U', 'postgres'];

/** Starts PostgreSQL with a template database that has every migration applied. */
export async function startPostgres(): Promise<TestPostgres> {
  const password = randomBytes(16).toString('hex');
  const container = await startContainer({
    image: 'postgres:18-alpine',
    containerPort: 5432,
    dockerArgs: [
      `--env=POSTGRES_PASSWORD=${password}`,
      '--tmpfs=/var/lib/postgresql',
    ],
    // Durability is not under test, and this makes the suites much faster.
    command: ['-c', 'fsync=off'],
    // TCP, because the temporary server used during initialisation has only a socket.
    ready: PG_READY,
  });
  const postgres = describePostgres(container, password);
  try {
    psql(container.id, `CREATE DATABASE ${TEMPLATE}`);
    migrate(postgres.url(TEMPLATE));
  } catch (error) {
    await container.stop();
    throw error;
  }
  return postgres;
}

function describePostgres(container: Container, password: string): TestPostgres {
  const postgres: TestPostgres = {
    ...container,
    password,
    url: (database) =>
      `postgresql://postgres:${password}@127.0.0.1:${container.port}/${database}`,
    createDatabase: () => {
      const name = `test_${randomBytes(8).toString('hex')}`;
      psql(container.id, `CREATE DATABASE ${name} TEMPLATE ${TEMPLATE}`);
      return postgres.url(name);
    },
  };
  return postgres;
}

export function psql(containerId: string, sql: string): string {
  return execFileSync(
    'docker',
    ['exec', containerId, 'psql', '-U', 'postgres', '-v', 'ON_ERROR_STOP=1', '-Atc', sql],
    { encoding: 'utf8' },
  );
}

export function migrate(url: string): string {
  return execFileSync('pnpm', ['--silent', 'exec', 'prisma', 'migrate', 'deploy'], {
    cwd: PACKAGE_DIR,
    env: { ...process.env, DATABASE_URL: url },
    encoding: 'utf8',
  });
}

const SHARED = 'CODEARBITER_TEST_POSTGRES';

/** Vitest global setup: one server for the whole run. */
export async function setup(): Promise<() => Promise<void>> {
  const postgres = await startPostgres();
  process.env[SHARED] = JSON.stringify([postgres.id, postgres.port, postgres.password]);
  return () => postgres.stop();
}

/** Like `createDatabase`, on the server that the global setup started. */
export function createTestDatabase(): string {
  const shared = process.env[SHARED];
  if (!shared) throw new Error('the global setup did not run');
  const [id, port, password] = JSON.parse(shared) as [string, number, string];
  const stop = () => Promise.reject(new Error('only the global setup may stop this server'));
  return describePostgres({ id, port, stop }, password).createDatabase();
}
