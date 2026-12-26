import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { atomicJson, optionalJson, run, type Deployment, type RefreshConfig } from './refresh-runtime';

interface Attempt {
  startedAt: string;
  nextAttemptAt: string;
  outcome: 'running' | 'succeeded' | 'failed';
}

export function demandPaths(config: Pick<RefreshConfig, 'stateDirectory' | 'statusDirectory' | 'requestDirectory'>) {
  return {
    statusDirectory: config.statusDirectory ?? join(config.stateDirectory, 'demand/status'),
    requestDirectory: config.requestDirectory ?? join(config.stateDirectory, 'demand/requests'),
    request: join(config.requestDirectory ?? join(config.stateDirectory, 'demand/requests'), 'refresh'),
    status: join(config.statusDirectory ?? join(config.stateDirectory, 'demand/status'), 'status.json'),
    attempt: join(config.stateDirectory, 'demand-attempt.json'),
  };
}

/** The backend can only read status and create a fixed, content-free signal. */
export async function prepareDemandDirectories(config: Pick<RefreshConfig, 'stateDirectory' | 'statusDirectory' | 'requestDirectory'>): Promise<void> {
  const paths = demandPaths(config);
  await mkdir(paths.statusDirectory, { recursive: true });
  await mkdir(paths.requestDirectory, { recursive: true });
  await chmod(paths.statusDirectory, 0o755);
  // The container's unprivileged UID varies between images. This directory holds
  // no trusted data; the host never reads signal contents or accepts commands.
  // Bun 1.3.14's fs.chmod masks out the sticky bit; use the host utility.
  await run('chmod', ['1777', paths.requestDirectory]);
}

export function refreshDueAt(config: RefreshConfig, deployment?: Deployment): number {
  // A manual rollback stays in place until a forced refresh or a new import recipe.
  if (config.expectedImportFingerprint && deployment?.rollbackHoldFingerprint === config.expectedImportFingerprint) {
    return Date.parse('9999-12-31T23:59:59Z');
  }
  if (config.expectedImportFingerprint && deployment?.importFingerprint !== config.expectedImportFingerprint) return 0;
  if (!deployment?.schedule) return 0; // Bootstrap older deployments once.
  const preparedAt = Date.parse(deployment.schedule.preparedAt);
  const expiresAt = deployment.schedule.preferredExpiresAt
    ? Date.parse(deployment.schedule.preferredExpiresAt) : Infinity;
  if (!Number.isFinite(preparedAt) || Number.isNaN(expiresAt)) throw new Error('Invalid active schedule freshness');
  return Math.min(
    preparedAt + config.refreshAfterHours * 3_600_000,
    expiresAt - config.refreshBeforeExpiryHours * 3_600_000,
  );
}

export async function publishDemandStatus(config: RefreshConfig): Promise<number> {
  const paths = demandPaths(config);
  const active = await optionalJson<Deployment>(join(config.stateDirectory, 'active.json'));
  const attempt = await optionalJson<Attempt>(paths.attempt);
  const cooldown = attempt ? Date.parse(attempt.nextAttemptAt) : 0;
  if (!Number.isFinite(cooldown)) throw new Error('Invalid refresh attempt timestamp');
  const nextRefreshAt = Math.max(refreshDueAt(config, active), cooldown);
  // Publish a separate directory, never the private deployment snapshots. Mount
  // the directory read-only so atomic renames are visible inside the container.
  const temporary = `${paths.status}.tmp`;
  await writeFile(temporary, `${JSON.stringify({ version: 1, nextRefreshAt: new Date(nextRefreshAt).toISOString() })}\n`, { mode: 0o644 });
  await rename(temporary, paths.status);
  return nextRefreshAt;
}

/** Must run under refresh.lock. Recheck after waiting for any manual operation. */
export async function refreshOnDemand(
  config: RefreshConfig, refresh: () => Promise<void>,
  options: { force?: boolean; now?: () => number; recover?: () => Promise<void> } = {},
): Promise<boolean> {
  const now = options.now ?? Date.now;
  const paths = demandPaths(config);
  await prepareDemandDirectories(config);
  let attempt: Attempt | undefined;
  try {
    // Restore an interrupted activation even during the import retry lease.
    // Keep the signal until exit so a crash/reboot wakes the host again.
    await options.recover?.();
    const dueAt = await publishDemandStatus(config);
    if (!options.force && now() < dueAt) return false;
    attempt = {
      startedAt: new Date(now()).toISOString(),
      // The six-hour work deadline expires before this crash lease. Ordinary
      // failures publish a shorter cooldown below.
      nextAttemptAt: new Date(now() + 7 * 3_600_000).toISOString(),
      outcome: 'running',
    };
    await atomicJson(paths.attempt, attempt);
    await publishDemandStatus(config);
    await refresh();
    attempt.outcome = 'succeeded';
    return true;
  } catch (error) {
    attempt = {
      startedAt: attempt?.startedAt ?? new Date(now()).toISOString(),
      nextAttemptAt: new Date(now()).toISOString(), outcome: 'failed',
    };
    throw error;
  } finally {
    // Also limit successful imports whose source still publishes the same
    // expiring week; future-dated searches must not cause an import storm.
    try {
      if (attempt) {
        attempt.nextAttemptAt = new Date(now() + config.retryAfterMinutes * 60_000).toISOString();
        await atomicJson(paths.attempt, attempt);
        await publishDemandStatus(config);
      }
    } finally {
      // Consume even obsolete requests, otherwise PathExists would loop.
      await unlink(paths.request).catch((error: NodeJS.ErrnoException) => { if (error.code !== 'ENOENT') throw error; });
    }
  }
}
