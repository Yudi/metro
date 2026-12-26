import { hostname } from 'node:os';
import { chmod, copyFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { atomicJson, loadRefreshConfig, optionalJson, readJson, removeAbandonedImports, repositoryRoot, run, type RefreshConfig } from './refresh-runtime';
import { findComposeService, inspectContainer, mismatchedRouterDeployment, reconcileNamedRouter, type DockerContainer } from './compose-runtime';
import { demandPaths, prepareDemandDirectories, publishDemandStatus } from './refresh-demand';
import { recoverDeployment, removeAbandonedReleases } from './refresh-motis';
import { validateCoverageMapping } from './prepare-gtfs';
import { officialImportVersion } from '../../docker/motis/input-version';
import { preferredImportFingerprint, preferredRailEnabled, readPreferredMapping, readPrivateImageMapping } from './compose-preferred';

export const paths = {
  state: '/routing/state', data: '/routing/data', rules: '/routing/rules',
  status: '/routing/status', requests: '/routing/requests',
  config: '/routing/state/refresh.config.json', health: '/routing/state/worker-health.json',
};
export const defaultOsmUrl = 'https://download.geofabrik.de/south-america/brazil/sudeste-latest.osm.pbf';

/** Discover actual Compose names; no host paths, project-name settings or checkout. */
export function discoverRuntime(container: DockerContainer) {
  const project = container.Config.Labels['com.docker.compose.project'];
  const dataVolume = container.Mounts.find((mount) => mount.Type === 'volume' && mount.Destination === paths.data)?.Name;
  const networks = Object.keys(container.NetworkSettings.Networks);
  if (!project || !dataVolume || networks.length !== 1) throw new Error('Run the routing worker through its Compose service with its data volume and one network');
  return { project, dataVolume, network: networks[0], rulesDirectory: paths.rules };
}

export async function initializeVolumes(): Promise<void> {
  for (const directory of [paths.state, paths.data, paths.rules, paths.status, paths.requests, join(paths.data, 'assets')]) {
    await mkdir(directory, { recursive: true });
  }
  await chmod(paths.state, 0o700);
  await chmod(paths.data, 0o755);
  await chmod(paths.rules, 0o755);
  await copyFile(resolve(repositoryRoot, 'docker/motis/serve.sh'), join(paths.data, 'assets/serve.sh'));
  await prepareDemandDirectories({ stateDirectory: paths.state, statusDirectory: paths.status, requestDirectory: paths.requests });
}

export function makeWorkerConfig(environment: NodeJS.ProcessEnv, runtime: ReturnType<typeof discoverRuntime>, example: RefreshConfig, fingerprint: string): RefreshConfig {
  const config: RefreshConfig = {
    ...example,
    stateDirectory: paths.state, releaseDirectory: join(paths.data, 'releases'),
    statusDirectory: paths.status, requestDirectory: paths.requests,
    osmSource: join(paths.state, 'source/original.osm.pbf'),
    osmDownloadUrl: environment['MOTIS_OSM_URL'] || defaultOsmUrl,
    osmMaxAgeHours: Number(environment['MOTIS_OSM_MAX_AGE_HOURS'] || 168),
    expectedImportFingerprint: fingerprint, composeRuntime: runtime,
    importMemory: environment['MOTIS_IMPORT_MEMORY'] || '8g', candidateMemory: environment['MOTIS_CANDIDATE_MEMORY'] || '4g',
    retainReleases: Number(environment['MOTIS_RETAIN_RELEASES'] || 3),
    refreshAfterHours: Number(environment['MOTIS_REFRESH_AFTER_HOURS'] || 24),
    refreshBeforeExpiryHours: Number(environment['MOTIS_REFRESH_BEFORE_EXPIRY_HOURS'] || 24),
    retryAfterMinutes: Number(environment['MOTIS_REFRESH_RETRY_MINUTES'] || 60),
  };
  delete config.preferredExporter;
  delete config.preferredImage;
  delete config.mappingFile;
  delete config.motisEntrypoint;
  // These fields only apply to the source-checkout CLI. The Compose runtime
  // manages existing containers directly and never renders a second stack.
  config.environmentFile = '/dev/null';
  config.composeFile = resolve(repositoryRoot, 'docker/docker-compose.yml');
  if (preferredRailEnabled(environment)) {
    config.mappingFile = join(paths.state, 'rail-mapping.json');
  } else {
    if (environment['MOTIS_RAIL_MAPPING_JSON'] || environment['MOTIS_RAIL_MAPPING_FILE']) throw new Error('Rail mapping overrides require preferred rail to be enabled');
    config.smokeTests = example.smokeTests.filter((test) => test.modes.includes('BUS'));
  }
  if (environment['MOTIS_SMOKE_TESTS_JSON']) config.smokeTests = JSON.parse(environment['MOTIS_SMOKE_TESTS_JSON']) as RefreshConfig['smokeTests'];
  return config;
}

async function configureWorker(): Promise<void> {
  await initializeVolumes();
  const runtime = discoverRuntime(await inspectContainer(hostname()));
  const { fingerprint } = await officialImportVersion();
  const config = makeWorkerConfig(process.env, runtime,
    await readJson<RefreshConfig>(resolve(repositoryRoot, 'docker/motis/refresh.config.example.json')), fingerprint);
  // Clear crashed imports under the same deployment lock before launching an
  // image-local mapping reader. Only this project's temporary containers match.
  await removeAbandonedImports(config);
  // Recover an interrupted activation even if a newly deployed private image
  // turns out to contain an invalid mapping. Recovery uses the recorded graph.
  await recoverDeployment(config);
  await reconcileNamedRouter(config);
  await removeAbandonedReleases(config);
  if (config.mappingFile) {
    const service = await findComposeService(runtime, 'metro-core-private');
    if (!service) throw new Error('The private Compose service must be deployed before loading preferred rail');
    const mapping = await readPreferredMapping(process.env, () => readPrivateImageMapping(config, service.Image));
    await atomicJson(config.mappingFile, mapping);
    config.preferredImage = service.Image;
    config.expectedImportFingerprint = preferredImportFingerprint(fingerprint, service.Image, mapping);
  }
  if (config.mappingFile) validateCoverageMapping(await readJson(config.mappingFile));
  if (process.env['MOTIS_HOLIDAYS']) {
    const dates = process.env['MOTIS_HOLIDAYS'].split(',').map((date) => date.trim());
    if (dates.some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(date))) throw new Error('MOTIS_HOLIDAYS must contain comma-separated YYYY-MM-DD dates');
    process.env['MOTIS_HOLIDAYS_FILE'] = join(paths.state, 'holidays.txt');
    await writeFile(process.env['MOTIS_HOLIDAYS_FILE'], `${dates.join('\n')}\n`, { mode: 0o600 });
  }
  await atomicJson(paths.config, config);
  await loadRefreshConfig(paths.config);
  const attempt = await optionalJson<{ outcome: string; nextAttemptAt: string }>(join(paths.state, 'demand-attempt.json'));
  if (attempt?.outcome === 'running') {
    // We hold the lock and have removed abandoned containers. A previous worker
    // cannot still own this import, so replace its crash lease with normal backoff.
    await atomicJson(join(paths.state, 'demand-attempt.json'), { ...attempt, outcome: 'failed',
      nextAttemptAt: new Date(Date.now() + config.retryAfterMinutes * 60_000).toISOString() });
  }
  await publishDemandStatus(config);
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false; throw error; }
}

export async function refreshRequested(config: RefreshConfig, now = Date.now()): Promise<boolean> {
  if (await exists(join(config.stateDirectory, 'pending.json')) || await exists(demandPaths(config).request)) return true;
  const active = await optionalJson<{ enabled?: boolean; importFingerprint?: string }>(join(config.stateDirectory, 'active.json'));
  if (active && active.enabled !== false && active.importFingerprint === config.expectedImportFingerprint) return false;
  const status = await optionalJson<{ nextRefreshAt: string }>(demandPaths(config).status);
  return !status || Date.parse(status.nextRefreshAt) <= now;
}

export function workerHealthy(value: { checkedAt?: string; failed?: boolean } | undefined, now = Date.now()): boolean {
  const age = now - Date.parse(value?.checkedAt ?? '');
  return Number.isFinite(age) && age >= 0 && age < 120_000 && value?.failed !== true;
}

async function watch(): Promise<void> {
  let config = await loadRefreshConfig(paths.config);
  let checkedServicesAt = 0;
  let failed = false;
  let writing = Promise.resolve();
  const heartbeat = () => {
    const value = { checkedAt: new Date().toISOString(), failed };
    writing = writing.then(() => atomicJson(paths.health, value)).catch(() => { console.error('Could not write routing worker health'); });
  };
  heartbeat();
  const interval = setInterval(heartbeat, 30_000);
  try {
    console.log('Watching routing requests; the first graph is prepared automatically.');
    for (;;) {
      if (Date.now() - checkedServicesAt >= 60_000) {
        checkedServicesAt = Date.now();
        const service = config.mappingFile && config.composeRuntime
          ? await findComposeService(config.composeRuntime, 'metro-core-private') : undefined;
        if ((service && service.Image !== config.preferredImage) || await mismatchedRouterDeployment(config)) {
          console.log('Routing containers changed; checking the active graph and import recipe.');
          await configureUnderLock();
          config = await loadRefreshConfig(paths.config);
        }
      }
      if (await refreshRequested(config)) {
        try {
          await run(process.execPath, [resolve(repositoryRoot, 'tools/routing/motis.ts'), '--config', paths.config, 'demand-refresh'], { timeoutMs: 13 * 3_600_000 });
          const attempt = await optionalJson<{ outcome?: string }>(join(paths.state, 'demand-attempt.json'));
          failed = attempt?.outcome === 'failed';
        } catch {
          failed = true;
          console.error('Routing refresh failed; the current graph is retained. Retrying after backoff when requested.');
        }
        heartbeat();
      }
      const latest = await optionalJson<{ outcome?: string }>(join(paths.state, 'demand-attempt.json'));
      if (latest) failed = latest.outcome === 'failed';
      await new Promise((resolveWait) => setTimeout(resolveWait, 15_000));
    }
  } finally { clearInterval(interval); await writing; }
}

async function configureUnderLock(): Promise<void> {
  await mkdir(paths.state, { recursive: true });
  await run('flock', ['--timeout', '21600', join(paths.state, 'refresh.lock'), process.execPath,
    resolve(repositoryRoot, 'tools/routing/compose-worker.ts'), 'configure-locked'], { timeoutMs: 7 * 3_600_000 });
}

async function main(): Promise<void> {
  const command = process.argv[2] ?? 'watch';
  if (command === '--help') {
    console.log('Usage: compose-worker.ts init|watch|health|refresh|demand-refresh|status|rollback\nRun through Docker Compose. Volumes, initial import and demand refresh are automatic.');
    return;
  }
  if (command === 'init') { await initializeVolumes(); return; }
  if (command === 'health') {
    if (!workerHealthy(await optionalJson(paths.health))) process.exitCode = 1;
    return;
  }
  if (command === 'configure-locked') { await configureWorker(); return; }
  if (!['watch', 'refresh', 'demand-refresh', 'status', 'rollback'].includes(command)) throw new Error('Unknown worker command');
  if (command === 'watch' || !await exists(paths.config)) {
    await configureUnderLock();
  }
  // The exporter child inherits this variable; it points at an internally
  // generated file, rather than requiring an extra host-mounted holiday file.
  if (process.env['MOTIS_HOLIDAYS']) process.env['MOTIS_HOLIDAYS_FILE'] = join(paths.state, 'holidays.txt');
  if (command === 'watch') await watch();
  else await run(process.execPath, [resolve(repositoryRoot, 'tools/routing/motis.ts'), '--config', paths.config, command], { timeoutMs: 13 * 3_600_000 });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  void main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : 'Routing worker failed');
    process.exitCode = 1;
  });
}
