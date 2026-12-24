// The whole system for the web app's end-to-end tests: real PostgreSQL, Redis,
// API, publisher, judge workers and sandboxes. Playwright runs this as its own
// process and reads the one line of JSON that says where everything is.
//
// It stops on SIGTERM, SIGINT or the end of its input, so that it does not
// outlive the tests, and then fails if any container or job directory is left.
import { randomBytes } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { seedDatabase } from '@codearbiter/database';
import { setup } from './global-setup.ts';
import { Stack } from './stack.ts';

// The web origins: the main one, and one in front of an API with registration closed.
const origin = process.env['APP_ORIGIN'];
const closedOrigin = process.env['CLOSED_APP_ORIGIN'];
if (!origin || !closedOrigin) throw new Error('APP_ORIGIN and CLOSED_APP_ORIGIN are not set');

// Workers carry the suite's name and use its job directory, so that the
// teardown can tell what they left behind.
process.env['TEST_SUITE'] = `e2e${randomBytes(4).toString('hex')}`;
process.env['JUDGE_JOB_ROOT'] = mkdtempSync(join(tmpdir(), 'codearbiter-e2e-'));

const teardown = await setup();
const stack = await Stack.start(undefined, origin);

let stopping: Promise<void> | undefined;
function stop(): void {
  stopping ??= (async () => {
    try {
      await stack.close();
      await teardown();
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
    process.stdin.destroy();
  })();
}

try {
  // Spare problems come first, so that the starter problems stay on page one.
  const owner = await stack.user('ADMIN');
  for (let count = 0; count < 20; count += 1) {
    await stack.problem(owner, [{ isSample: true, input: '1 1\n', expectedOutput: '2\n' }]);
  }
  const admin = {
    username: 'admin',
    email: 'admin@example.test',
    password: randomBytes(12).toString('hex'),
  };
  await seedDatabase(stack.db, {
    SEED_ADMIN_USERNAME: admin.username,
    SEED_ADMIN_EMAIL: admin.email,
    SEED_ADMIN_PASSWORD: admin.password,
  });

  await Promise.all([
    stack.publisher(),
    stack.worker('one', { LEASE_MS: '15000' }),
    stack.worker('two', { LEASE_MS: '15000' }),
  ]);
  const closedApiUrl = await stack.api('closed-api', {
    APP_ORIGIN: closedOrigin,
    REGISTRATION_ENABLED: 'false',
  });

  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  process.stdin.on('end', stop).resume();
  console.log(JSON.stringify({ ready: true, apiUrl: stack.apiUrl, closedApiUrl, admin }));
} catch (error) {
  console.error(error);
  process.exitCode = 1;
  stop();
}
