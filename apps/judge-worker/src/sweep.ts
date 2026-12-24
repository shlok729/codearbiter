import { rm } from 'node:fs/promises';
import { findRunLeases, type Database } from '@codearbiter/database';
import {
  listJobDirectories,
  listJudgeContainers,
  listManagedContainers,
  removeContainer,
  type RunnerConfig,
} from '@codearbiter/runner';
import type { Logger } from './logger.ts';

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** Removes containers of an earlier process with this worker's ID. Only safe at startup. */
export async function sweepOwn(runner: RunnerConfig, logger: Logger): Promise<void> {
  const containers = await listManagedContainers(runner.instanceId);
  await Promise.all(containers.map(removeContainer));
  if (containers.length > 0) logger.warn({ containers }, 'removed containers of an earlier process');
}

/**
 * Removes what any dead worker left: containers and job directories made for a
 * lease that is no longer the current one. Runs that this database does not
 * know belong to someone else, such as the CLI, and are left alone.
 */
export async function sweepStale(
  db: Database,
  runner: RunnerConfig,
  logger: Logger,
): Promise<void> {
  // Listed before the leases are read, so that a new claim cannot look stale.
  const [containers, directories] = await Promise.all([
    listJudgeContainers(),
    listJobDirectories(runner.jobRoot),
  ]);
  const ids = [...containers, ...directories].map((item) => item.judgeRunId);
  if (ids.length === 0) return;
  const leases = await findRunLeases(db, [...new Set(ids)].filter((id) => UUID.test(id)));
  const isStale = (item: { judgeRunId: string; leaseToken: string }) => {
    const lease = leases.get(item.judgeRunId);
    return lease !== undefined && !(lease.active && String(lease.leaseToken) === item.leaseToken);
  };

  for (const { name, judgeRunId } of containers.filter(isStale)) {
    await removeContainer(name);
    logger.warn({ container: name, judgeRunId }, 'removed a stale container');
  }
  for (const { path, judgeRunId } of directories.filter(isStale)) {
    await rm(path, { recursive: true, force: true });
    logger.warn({ judgeRunId }, 'removed a stale job directory');
  }
}
