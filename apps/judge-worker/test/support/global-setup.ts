import { execFileSync } from 'node:child_process';
import { readdirSync, rmdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setup as startDatabase } from '@codearbiter/database/testing';

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

/** One PostgreSQL server for the run, and the real sandbox image. */
export async function setup(): Promise<() => Promise<void>> {
  execFileSync('pnpm', ['--silent', 'sandbox:build', '--quiet'], { cwd: ROOT, stdio: 'inherit' });
  const stopDatabase = await startDatabase();
  return async () => {
    await stopDatabase();
    checkLeftovers();
  };
}

/** Fails the run if any worker left a container or a job directory behind. */
function checkLeftovers(): void {
  const suite = process.env['TEST_SUITE'] ?? '';
  const jobRoot = process.env['JUDGE_JOB_ROOT'] ?? '';
  const containers = execFileSync(
    'docker',
    [
      'ps',
      '--all',
      '--filter=label=codearbiter.managed=true',
      '--format={{.Label "codearbiter.instance"}} {{.Names}}',
    ],
    { encoding: 'utf8' },
  )
    .split('\n')
    .filter((line) => line.startsWith(suite));
  const directories = readdirSync(jobRoot);
  console.log(
    `Leftovers of ${suite}: ${containers.length} containers, ${directories.length} job directories`,
  );
  if (containers.length > 0 || directories.length > 0) {
    throw new Error(`Leftovers: ${[...containers, ...directories].join(', ')}`);
  }
  rmdirSync(jobRoot);
}
