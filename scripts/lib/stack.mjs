// Starts the production Compose files as a throwaway project, for the smoke test
// and the benchmarks. Everything it creates carries the project's name, and
// `close` removes nothing else.
import { Buffer } from 'node:buffer';
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { Agent, request as httpsRequest } from 'node:https';
import { createServer } from 'node:net';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import process from 'node:process';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, URL } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const MAX_OUTPUT = 64 * 1024 * 1024;

export const docker = (args, options = {}) =>
  execFileSync('docker', args, { encoding: 'utf8', cwd: ROOT, maxBuffer: MAX_OUTPUT, ...options });

export const managedContainers = () =>
  docker(['ps', '--all', '--filter=label=codearbiter.managed=true', '--format={{.Names}}'])
    .split('\n')
    .filter(Boolean);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

export async function until(what, check, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(200);
  }
}

/** Half of the CPUs for sandboxes and half for the rest, unless the caller knows better. */
function defaultCpus() {
  const half = Math.floor(availableParallelism() / 2);
  return { JUDGE_CPUSET: `0-${half - 1}`, APP_CPUSET: `${half}-${2 * half - 1}` };
}

export async function createStack(name, overrides = {}, extraFiles = []) {
  const project = `codearbiter-${name}-${randomBytes(3).toString('hex')}`;
  // Outside the repository, and private: it holds the passwords.
  const directory = mkdtempSync(join(tmpdir(), `${project}-`));
  const jobRoot = mkdtempSync(join(tmpdir(), `${project}-jobs-`));
  const envFile = join(directory, 'env');
  const [http, https, prometheus, grafana] = [
    await freePort(),
    await freePort(),
    await freePort(),
    await freePort(),
  ];
  const secret = () => randomBytes(24).toString('hex');
  const origin = `https://localhost:${https}`;
  const env = {
    SITE_HOST: 'localhost',
    APP_ORIGIN: origin,
    PUBLIC_ADDRESS: '127.0.0.1',
    HTTP_PORT: http,
    HTTPS_PORT: https,
    PROMETHEUS_PORT: prometheus,
    GRAFANA_PORT: grafana,
    POSTGRES_USER: 'codearbiter',
    POSTGRES_PASSWORD: secret(),
    POSTGRES_DB: 'codearbiter',
    REDIS_PASSWORD: secret(),
    GRAFANA_ADMIN_PASSWORD: secret(),
    DOCKER_GID: statSync('/var/run/docker.sock').gid,
    JUDGE_JOB_ROOT: jobRoot,
    ...defaultCpus(),
    ...overrides,
  };
  const admin = { username: 'admin', email: 'admin@example.test', password: secret() };

  function configure(changes) {
    Object.assign(env, changes);
    const lines = Object.entries(env).map(([key, value]) => `${key}=${value}\n`);
    writeFileSync(envFile, lines.join(''), { mode: 0o600 });
  }
  configure({});

  const compose = (args, options) =>
    docker(
      [
        ...['compose', '--progress', 'quiet', '--project-name', project, '--env-file', envFile],
        ...['-f', 'docker-compose.prod.yml', '-f', 'docker-compose.observability.yml'],
        ...extraFiles.flatMap((file) => ['-f', file]),
        ...args,
      ],
      // Compose prefers variables that are already set over the file.
      { env: { PATH: process.env.PATH, HOME: process.env.HOME }, ...options },
    );

  let agent;
  /** Trusts only the certificate authority that this Caddy made for itself. */
  const trust = () => {
    const ca = compose(['exec', '-T', 'caddy', 'cat', '/data/caddy/pki/authorities/local/root.crt']);
    agent = new Agent({ ca, keepAlive: true });
  };

  /** Sends one request through Caddy. `onResponse` may take over the response stream. */
  const send = (method, path, { body, headers = {}, onResponse } = {}) =>
    new Promise((resolve, reject) => {
      const payload = body === undefined ? undefined : JSON.stringify(body);
      const request = httpsRequest(
        origin + path,
        {
          method,
          agent,
          headers: {
            ...(payload === undefined
              ? {}
              : { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }),
            ...headers,
          },
        },
        (response) => {
          if (onResponse) {
            onResponse(response, request);
            return;
          }
          const chunks = [];
          response.on('data', (chunk) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () => {
            const text = Buffer.concat(chunks).toString();
            const json = response.headers['content-type']?.includes('application/json');
            const { statusCode: status, headers: received } = response;
            resolve({ status, headers: received, text, body: json ? JSON.parse(text) : null });
          });
        },
      );
      request.on('error', reject);
      request.end(payload);
    });

  /** A signed-in browser, more or less. */
  function client(cookie = '') {
    const call = (method, path, body, headers) =>
      send(method, `/api/v1${path}`, { body, headers: { Origin: origin, Cookie: cookie, ...headers } });
    const enter = async (path, body) => {
      const reply = await call('POST', path, body);
      if (reply.status >= 300) throw new Error(`${path}: ${reply.status} ${reply.text}`);
      cookie = reply.headers['set-cookie'][0].split(';')[0];
      return reply;
    };
    return {
      get cookie() {
        return cookie;
      },
      call,
      register: (user) => enter('/auth/register', user),
      login: ({ email, password }) => enter('/auth/login', { email, password }),
      submit: async (problemId, language, sourceCode) => {
        const reply = await call(
          'POST',
          '/submissions',
          { problemId, language, sourceCode },
          { 'Idempotency-Key': randomUUID() },
        );
        if (reply.status !== 202) throw new Error(`submit: ${reply.status} ${reply.text}`);
        return reply.body;
      },
      /** Opens the event stream. Events carry the time at which they arrived. */
      events: (submissionId) =>
        new Promise((resolve, reject) => {
          send('GET', `/api/v1/submissions/${submissionId}/events`, {
            headers: { Cookie: cookie },
            onResponse: (response, request) => {
              const stream = { status: response.statusCode, headers: response.headers, events: [] };
              let text = '';
              stream.close = () => request.destroy();
              stream.ended = new Promise((done) => {
                response.on('close', done);
              });
              response.on('error', () => undefined);
              response.on('data', (chunk) => {
                text += chunk;
                const blocks = text.split('\n\n');
                text = blocks.pop();
                for (const block of blocks) {
                  const event = /^event: (.*)$/m.exec(block)?.[1];
                  const data = /^data: (.*)$/m.exec(block)?.[1];
                  if (event) stream.events.push({ at: performance.now(), event, data: JSON.parse(data) });
                }
              });
              resolve(stream);
            },
          }).catch(reject);
        }),
    };
  }

  return {
    project,
    origin,
    env,
    envFile,
    admin,
    compose,
    configure,
    send,
    client,
    up: (...args) => {
      compose(['up', '--detach', '--wait', '--quiet-pull', ...args], { stdio: ['ignore', 'ignore', 'inherit'] });
      trust();
    },
    seed: () =>
      compose([
        ...['run', '--rm', '-T', '-e', `SEED_ADMIN_USERNAME=${admin.username}`],
        ...['-e', `SEED_ADMIN_EMAIL=${admin.email}`, '-e', `SEED_ADMIN_PASSWORD=${admin.password}`],
        ...['migrate', 'node', 'prisma/seed.ts'],
      ]).trim(),
    sql: (query, database = env.POSTGRES_DB) =>
      compose([
        ...['exec', '-T', 'postgres', 'psql', '-U', env.POSTGRES_USER, '-d', database],
        ...['-v', 'ON_ERROR_STOP=1', '-Atc', query],
      ]).trim(),
    prometheus: async (path) => (await fetchJson(`http://127.0.0.1:${prometheus}${path}`)).data,
    grafana: (path) =>
      fetchJson(`http://127.0.0.1:${grafana}${path}`, {
        Authorization: `Basic ${Buffer.from(`admin:${env.GRAFANA_ADMIN_PASSWORD}`).toString('base64')}`,
      }),
    grafanaPort: grafana,
    /** Stops everything, and says what the judge left behind. */
    close: () => {
      agent?.destroy();
      compose(['stop'], { stdio: 'ignore' });
      const directories = readdirSync(jobRoot);
      const containers = managedContainers();
      compose(['down', '--volumes', '--remove-orphans'], { stdio: 'ignore' });
      rmSync(directory, { recursive: true });
      if (directories.length === 0) rmSync(jobRoot, { recursive: true });
      return { containers, directories };
    },
  };
}

async function fetchJson(url, headers = {}) {
  const reply = await globalThis.fetch(url, { headers });
  if (!reply.ok) throw new Error(`${url}: ${reply.status} ${await reply.text()}`);
  return reply.json();
}

/** One correct program for each language, for the starter problem `sum-of-two`. */
export const SUM = {
  CPP20: '#include <iostream>\nint main(){long long a,b;std::cin>>a>>b;std::cout<<a+b<<"\\n";}\n',
  JAVA: `import java.util.Scanner;
class Main { public static void main(String[] args) {
  Scanner in = new Scanner(System.in);
  System.out.println(in.nextLong() + in.nextLong());
} }\n`,
  PYTHON: 'a, b = map(int, input().split())\nprint(a + b)\n',
};
