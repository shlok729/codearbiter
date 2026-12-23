import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { listManagedContainers, loadConfig } from '../../src/index.ts';

const ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

/** Builds the real image, so the tests always cover the current supervisor. */
export function setup(): void {
  execFileSync('pnpm', ['--silent', 'sandbox:build', '--quiet'], { cwd: ROOT, stdio: 'inherit' });
}

/** Fails the run if any test left a container or a job directory behind. */
export async function teardown(): Promise<void> {
  const { instanceId, jobRoot } = loadConfig();
  const containers = await listManagedContainers(instanceId);
  const directories = readdirSync(jobRoot);
  console.log(
    `Leftovers of ${instanceId}: ${containers.length} containers, ${directories.length} job directories`,
  );
  if (containers.length > 0 || directories.length > 0) {
    throw new Error(`Leftovers: ${[...containers, ...directories].join(', ')}`);
  }
  rmSync(jobRoot, { recursive: true });
}
