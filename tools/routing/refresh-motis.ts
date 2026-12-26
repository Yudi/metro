import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, link, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { prepareRoutingFeeds, validateCoverageMapping } from './prepare-gtfs';
import { officialImportVersion } from '../../docker/motis/input-version';
import {
  activateDeployment, activateWithRules, atomicJson, compose, optionalJson, readJson, refreshOwner, removeAbandonedImports, repositoryRoot, restoreDeployment, run, selectRoutingBackend,
  type Deployment, type PendingDeployment, type RefreshConfig,
} from './refresh-runtime';
import { applyNamedDeployment, exportComposePreferred, namedDataMount, requireComposeBackend, verifyNamedDeployment } from './compose-runtime';

const inputTool = resolve(repositoryRoot, 'tools/routing/routing-inputs.py');
const incompleteReleaseMarker = '.refresh-in-progress';

export async function removeAbandonedReleases(config: RefreshConfig): Promise<void> {
  const releases = config.releaseDirectory ?? join(config.stateDirectory, 'releases');
  const entries = await readdir(releases, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  const [active, previous, pending] = await Promise.all([
    optionalJson<Deployment>(join(config.stateDirectory, 'active.json')),
    optionalJson<Deployment>(join(config.stateDirectory, 'previous.json')),
    optionalJson<PendingDeployment>(join(config.stateDirectory, 'pending.json')),
  ]);
  const protectedPaths = new Set([active, previous, pending?.previous, pending?.next, pending?.rollbackTarget]
    .flatMap((deployment) => deployment?.dataDirectory ? [dirname(deployment.dataDirectory)] : []));
  for (const entry of entries) {
    const path = join(releases, entry.name);
    if (!entry.isDirectory() || !entry.name.startsWith('run-') || protectedPaths.has(path)) continue;
    const marker = await stat(join(path, incompleteReleaseMarker)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return undefined;
      throw error;
    });
    if (marker?.isFile()) await rm(path, { recursive: true, force: true });
  }
}

async function sha256(path: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

/** Automatic weekly OSM downloads must not grow the preprocessing cache forever. */
export async function pruneOsmCache(directory: string, current: string): Promise<void> {
  const entries = await readdir(directory, { withFileTypes: true });
  const caches = await Promise.all(entries.filter((entry) => entry.isDirectory() && /^[a-f0-9]{64}-[a-f0-9]{64}$/.test(entry.name))
    .map(async (entry) => ({ name: entry.name, modifiedAt: (await stat(join(directory, entry.name))).mtimeMs })));
  const keep = new Set([basename(current)]);
  for (const entry of caches.sort((left, right) => right.modifiedAt - left.modifiedAt)) {
    if (keep.size < 2) keep.add(entry.name);
    if (!keep.has(entry.name)) await rm(join(directory, entry.name), { recursive: true });
  }
}

export async function waitForHealth(url: string, timeoutMs = 600_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${url}/api/v1/health`, { signal: AbortSignal.timeout(5_000) });
      await response.arrayBuffer();
      if (response.ok) return;
    } catch { /* The newly started graph may still be loading. */ }
    await new Promise((resolveWait) => setTimeout(resolveWait, 2_000));
  }
  throw new Error('MOTIS did not become healthy within the readiness deadline');
}

interface ContainerInfo {
  Image: string;
  Config: { Env: string[]; Entrypoint: string[] | null; Cmd: string[] | null };
  Mounts: Array<{ Type: string; Source: string; Destination: string; RW: boolean; Name?: string }>;
  State: { Running: boolean; Health?: { Status: string } };
}

async function inspectService(config: RefreshConfig, deployment: Deployment | undefined, service: string): Promise<ContainerInfo | undefined> {
  const id = await compose(config, deployment, ['ps', '-aq', service]);
  if (!id) return undefined;
  return JSON.parse(await run('docker', ['inspect', id], { capture: true }))[0] as ContainerInfo;
}

export async function snapshotDeployment(config: RefreshConfig): Promise<Deployment> {
  const active = await optionalJson<Deployment>(join(config.stateDirectory, 'active.json'));
  if (active) return active;
  if (config.composeRuntime) return {
    image: (await officialImportVersion()).image, inputDirectory: '', dataDirectory: '', configPath: '',
    entrypoint: [], command: [], enabled: false,
  };
  const resolved = JSON.parse(await compose(config, undefined, ['config', '--format', 'json'])) as {
    name: string; services: Record<string, Record<string, unknown>>;
    volumes?: Record<string, { name?: string; external?: boolean }>;
  };
  const volumes = resolved.volumes ??= {};
  function volumeReference(name: string): string {
    const existing = Object.keys(volumes).find((key) => (volumes[key].name ?? key) === name);
    if (existing) return existing;
    const key = Object.hasOwn(volumes, name) ? `restored-${randomUUID()}` : name;
    volumes[key] = { name, external: true };
    return key;
  }
  const motis = resolved.services['motis']
    ? await inspectService(config, undefined, 'motis')
    : undefined;
  // Rollback must be able to target the new router with "stop" even when
  // the original Compose project had no router. Ordinary up keeps it disabled.
  resolved.services['motis'] ??= {
    image: (await officialImportVersion()).image,
    profiles: ['routing'],
  };
  const backend = await inspectService(config, undefined, 'backend');
  // Preserve the actual initial container mounts/env, even when it predates routing.
  // The snapshot contains environment values and is stored with mode 0600.
  for (const [name, container] of [['motis', motis], ['backend', backend]] as const) {
    if (!container) continue;
    resolved.services[name] = {
      ...resolved.services[name], image: container.Image,
      entrypoint: container.Config.Entrypoint ?? [], command: container.Config.Cmd ?? [],
      environment: Object.fromEntries(container.Config.Env.map((value) => {
        const separator = value.indexOf('='); return [value.slice(0, separator), value.slice(separator + 1)];
      })),
      volumes: container.Mounts.map((mount) => ({
        type: mount.Type,
        ...(mount.Type === 'tmpfs' ? {} : { source: mount.Type === 'volume' && mount.Name ? volumeReference(mount.Name) : mount.Source }),
        target: mount.Destination, read_only: !mount.RW,
      })),
    };
  }
  const snapshot = join(config.stateDirectory, 'initial.compose.json');
  // Compose interpolates dollar signs even in resolved JSON; keep captured values literal.
  await writeFile(snapshot, JSON.stringify(resolved, null, 2).replace(/\$/g, '$$$$'), { mode: 0o600 });
  const source = (target: string) => motis?.Mounts.find((mount) => mount.Destination === target)?.Source;
  return {
    image: motis?.Image ?? (await officialImportVersion()).image,
    inputDirectory: dirname(dirname(backend?.Mounts.find((mount) => mount.Destination === '/app/config/motis-transfer-rules.json')?.Source ?? join(config.stateDirectory, 'initial/input/routing/transfer-rules.json'))),
    dataDirectory: source('/data') ?? join(config.stateDirectory, 'initial/data'),
    configPath: source('/config/config.yml') ?? join(config.stateDirectory, 'initial/config.yml'),
    entrypoint: motis?.Config.Entrypoint ?? [], command: motis?.Config.Cmd ?? [],
    enabled: Boolean(motis?.State.Running), composeSnapshot: snapshot,
  };
}

async function applyDeployment(config: RefreshConfig, deployment: Deployment, backendImage?: string): Promise<void> {
  const startRouter = () => compose(config, deployment, [
    'up', '-d', '--no-deps', '--no-build', '--pull', 'never', '--force-recreate',
    '--wait', '--wait-timeout', '600', 'motis',
  ]);
  if (deployment.composeSnapshot || deployment.enabled === false) {
    // Restore the original installation, including its original mounts and toggle.
    if (deployment.enabled === false) await compose(config, deployment, ['stop', 'motis']);
    else await startRouter();
    await compose(config, deployment, ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'backend']);
    return;
  }

  const backend = await inspectService(config, deployment, 'backend');
  const directory = resolve(config.stateDirectory, 'rules');
  const mounted = backend?.Mounts.some((mount) =>
    mount.Destination === '/app/routing-rules' && mount.Source === directory,
  );
  await activateWithRules(directory, deployment, async () => {
    // Only initial setup or migration from release-specific binds changes the backend.
    if (!mounted || !backend?.State.Running) {
      await compose(config, deployment, ['up', '-d', '--no-deps', '--no-build', '--pull', 'never', 'backend'], backendImage ?? backend?.Image);
    }
    await startRouter();
  });
}

async function verifyDeployment(config: RefreshConfig, deployment: Deployment): Promise<void> {
  for (const service of deployment.enabled === false ? ['backend'] : ['motis', 'backend']) {
    const deadline = Date.now() + 180_000;
    let ready = false;
    while (Date.now() < deadline) {
      const container = await inspectService(config, deployment, service);
      if (container?.State.Running && (!container.State.Health || container.State.Health.Status === 'healthy')) { ready = true; break; }
      await new Promise((resolveWait) => setTimeout(resolveWait, 2_000));
    }
    if (!ready) throw new Error(`Deployment service is not ready: ${service}`);
  }
}

async function deploymentOperations(config: RefreshConfig, backendImage?: string, restartBackend?: boolean) {
  if (!config.composeRuntime) return {
    apply: (deployment: Deployment) => applyDeployment(config, deployment, backendImage),
    verify: (deployment: Deployment) => verifyDeployment(config, deployment),
  };

  const shouldRestart = restartBackend ?? false;
  return {
    restartBackend: shouldRestart,
    apply: (deployment: Deployment) => applyNamedDeployment(config, deployment, shouldRestart),
    verify: (deployment: Deployment) => verifyNamedDeployment(config, deployment, shouldRestart),
  };
}

export async function activateRoutingDeployment(config: RefreshConfig, previous: Deployment, next: Deployment, backendImage?: string): Promise<void> {
  await activateDeployment(config.stateDirectory, previous, next, await deploymentOperations(config, backendImage));
}

export async function recoverDeployment(config: RefreshConfig): Promise<void> {
  const pending = await optionalJson<PendingDeployment>(join(config.stateDirectory, 'pending.json'));
  if (!pending) return;
  console.log('Recovering the previous deployment after an interrupted rollout.');
  const operations = await deploymentOperations(config, undefined, pending.restartBackend);
  await restoreDeployment(config.stateDirectory, pending, operations);
}

export async function refreshMotis(config: RefreshConfig): Promise<void> {
  const entrypoint = config.motisEntrypoint ?? resolve(repositoryRoot, 'docker/motis/entrypoint.sh');
  await recoverDeployment(config);
  const owner = refreshOwner(config);
  await removeAbandonedImports(config);
  await removeAbandonedReleases(config);
  const { image, version, fingerprint } = await officialImportVersion();
  const releases = config.releaseDirectory ?? join(config.stateDirectory, 'releases');
  const release = join(releases, `run-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`);
  const inputDirectory = join(release, 'input');
  const dataDirectory = join(release, 'data');
  await mkdir(release, { recursive: true });
  await writeFile(join(release, incompleteReleaseMarker), '');
  await mkdir(inputDirectory);
  await mkdir(dataDirectory);
  const versionFile = join(inputDirectory, 'import-version');
  await writeFile(versionFile, version, { mode: 0o644 });
  const deployment: Deployment = {
    image, inputDirectory, dataDirectory, versionFile, configPath: join(release, 'config.yml'),
    entrypoint: ['/bin/sh', '/opt/metro/motis-entrypoint.sh'], command: ['server', '--data', '/data'],
    estimatedFeedTags: 'sptrans,preferred,artesp', importFingerprint: config.expectedImportFingerprint ?? fingerprint,
  };
  await copyFile(entrypoint, join(release, 'entrypoint.sh'));
  await atomicJson(join(release, 'release.json'), deployment);
  const containerNames = new Set<string>();
  const removeContainer = async (name: string) => {
    await run('docker', ['rm', '-f', name], { capture: true, quiet: true, timeoutMs: 10_000 }).catch(() => undefined);
    containerNames.delete(name);
  };
  const interrupt = () => {
    void Promise.all([...containerNames].map(removeContainer)).finally(() => process.exit(143));
  };
  process.once('SIGTERM', interrupt);
  process.once('SIGINT', interrupt);
  try {
    console.log('Downloading and validating public schedules.');
    for (const feed of ['sptrans', 'artesp']) {
      await run('python3', [inputTool, 'download', '--feed', feed, '--out', join(release, 'sources', feed)]);
    }
    const preferred = join(release, 'preferred');
    if (config.composeRuntime && config.mappingFile) {
      await exportComposePreferred(config, preferred);
    } else if (config.preferredExporter && config.mappingFile) {
      console.log('Exporting fresh preferred schedules.');
      await run(config.preferredExporter[0], [...config.preferredExporter.slice(1), '--mapping', config.mappingFile, '--out', preferred]);
    }
    const { manifest } = await prepareRoutingFeeds({
      publicFeeds: ['sptrans', 'artesp'].map((feedId) => ({ feedId, directory: join(release, 'sources', feedId) })),
      ...(config.mappingFile ? { mapping: validateCoverageMapping(await readJson(config.mappingFile)), preferredRailDirectory: preferred } : {}),
      outputDirectory: join(inputDirectory, 'routing'), now: new Date(), maxPreferredAgeHours: 168,
    });
    deployment.schedule = {
      preparedAt: manifest.generatedAt,
      ...(manifest.preferredValidThrough ? {
        // GTFS service dates are inclusive in America/Sao_Paulo (UTC-03).
        preferredExpiresAt: new Date(Date.parse(`${manifest.preferredValidThrough}T00:00:00-03:00`) + 86_400_000).toISOString(),
      } : {}),
    };
    await atomicJson(join(release, 'release.json'), deployment);
    console.log('Preparing OSM input (reusing an unchanged source snapshot).');
    if (config.osmDownloadUrl) await run('python3', [inputTool, 'download-osm', '--url', config.osmDownloadUrl,
      '--out', config.osmSource, '--max-age-hours', String(config.osmMaxAgeHours ?? 168)]);
    const cache = join(config.stateDirectory, 'osm-cache', `${await sha256(config.osmSource)}-${fingerprint}`);
    await mkdir(cache, { recursive: true });
    const cachedOsm = join(cache, 'sao-paulo.osm.pbf');
    try { await readFile(join(cache, 'complete')); }
    catch {
      await rm(cachedOsm, { force: true });
      await run('python3', [inputTool, 'osm', '--source', config.osmSource, '--out', cachedOsm]);
      await writeFile(join(cache, 'complete'), 'official-inputs-v1\n');
    }
    await link(cachedOsm, join(inputDirectory, 'sao-paulo.osm.pbf')).catch(() => copyFile(cachedOsm, join(inputDirectory, 'sao-paulo.osm.pbf')));
    await copyFile(`${cachedOsm.slice(0, -4)}.metadata.json`, join(inputDirectory, 'sao-paulo.osm.metadata.json'));
    await run(process.execPath, ['docker/motis/generate-config.ts', '--input-root', inputDirectory, '--output', deployment.configPath,
      ...(config.composeRuntime ? ['--same-paths'] : [])]);
    await run('docker', ['pull', image]);
    const runtime = config.composeRuntime;
    const mounts = runtime ? namedDataMount(runtime)
      : ['-v', `${dataDirectory}:/data`, '-v', `${entrypoint}:/opt/metro/motis-entrypoint.sh:ro`, '-v', `${versionFile}:/opt/metro/import-version:ro`];
    const guard = runtime ? join(release, 'entrypoint.sh') : '/opt/metro/motis-entrypoint.sh';
    const importedData = runtime ? dataDirectory : '/data';
    const importer = `metro-motis-import-${randomUUID()}`;
    containerNames.add(importer);
    console.log('Importing the candidate graph; the current router remains online.');
    try {
      await run('docker', ['run', '--rm', '--name', importer, '--cpus', '2', '--memory', config.importMemory,
        '--label', `metro.motis.refresh=${owner}`,
        '-e', 'OSMIUM_POOL_THREADS=1', '-e', `MOTIS_TIMING_VERSION_FILE=${runtime ? versionFile : '/opt/metro/import-version'}`,
        '-e', `MOTIS_INPUT_VERSION_FILE=${runtime ? join(inputDirectory, '.motis-input-version') : '/input/.motis-input-version'}`, '--user', '0:0', ...mounts,
        ...(runtime ? [] : ['-v', `${inputDirectory}:/input:ro`, '-v', `${deployment.configPath}:/config.yml:ro`]),
        '--entrypoint', '/bin/sh', image, guard, 'import', '--data', importedData, '--config', runtime ? deployment.configPath : '/config.yml']);
    } finally { await removeContainer(importer); }
    const candidate = `metro-motis-candidate-${randomUUID()}`;
    containerNames.add(candidate);
    await run('docker', ['run', '-d', '--name', candidate, '--cpus', '2', '--memory', config.candidateMemory,
      '--label', `metro.motis.refresh=${owner}`,
      '-e', `MOTIS_TIMING_VERSION_FILE=${runtime ? versionFile : '/opt/metro/import-version'}`, ...mounts,
      ...(runtime ? ['--network', runtime.network] : ['-p', '127.0.0.1::8080']),
      '--entrypoint', '/bin/sh', image, guard, 'server', '--data', importedData]);
    let url = `http://${candidate}:8080`;
    if (!runtime) {
      const address = await run('docker', ['port', candidate, '8080'], { capture: true });
      if (!/^127\.0\.0\.1:\d+$/.test(address)) throw new Error('Candidate must only listen on host loopback');
      url = `http://${address}`;
    }
    await waitForHealth(url);
    const smokeFile = join(release, 'smoke-tests.json');
    await atomicJson(smokeFile, config.smokeTests);
    await run('node', ['-r', 'ts-node/register/transpile-only', '-r', 'tsconfig-paths/register',
      'apps/metro-backend/src/routing/verify-motis.cli.ts', '--url', url,
      '--rules', join(inputDirectory, 'routing/transfer-rules.json'), '--tests', smokeFile], {
      timeoutMs: config.smokeTests.length * 200_000,
      env: { ...process.env, TS_NODE_PROJECT: 'apps/metro-backend/tsconfig.app.json', TS_NODE_BASEURL: repositoryRoot },
    });
    await removeContainer(candidate);
    const previous = await snapshotDeployment(config);
    let backendImage: string | undefined;
    if (runtime) await requireComposeBackend(config);
    else {
      const backend = await inspectService(config, previous, 'backend');
      backendImage = await selectRoutingBackend(backend?.Image, Boolean(previous.composeSnapshot), {
        compatible: async (reference) => {
          const labels = JSON.parse(await run('docker', ['image', 'inspect', reference, '--format', '{{json .Config.Labels}}'], { capture: true })) as Record<string, string> | null;
          return labels?.['org.yudi.metro.routing-rules'] === 'atomic-v1';
        },
        pullPublished: async () => {
          const configured = JSON.parse(await compose(config, undefined, ['config', '--format', 'json'])) as { services: { backend: { image: string } } };
          await run('docker', ['pull', configured.services.backend.image]);
          return run('docker', ['image', 'inspect', configured.services.backend.image, '--format', '{{.Id}}'], { capture: true });
        },
      });
    }
    console.log('Candidate routes passed. Activating the new graph and transfer rules.');
    await activateRoutingDeployment(config, previous, deployment, backendImage);
    await rm(join(release, incompleteReleaseMarker));
    await atomicJson(join(config.stateDirectory, 'last-success.json'), { completedAt: new Date().toISOString(), release, image });
    const keep = new Set([dataDirectory, previous.dataDirectory].map(dirname));
    const directories = (await readdir(releases, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('run-')).map((entry) => entry.name).sort().reverse();
    for (const [index, name] of directories.entries()) {
      const path = join(releases, name);
      if (index >= config.retainReleases && !keep.has(path)) await rm(path, { recursive: true });
    }
    if (config.osmDownloadUrl) await pruneOsmCache(dirname(cache), cache);
    console.log('Routing refresh completed. Previous deployment retained for rollback.');
  } catch (error) {
    await atomicJson(join(config.stateDirectory, 'last-failure.json'), {
      failedAt: new Date().toISOString(), release,
      error: error instanceof Error ? error.message : 'Routing refresh failed',
    });
    // A failed rollback may still need either directory during recovery.
    // Otherwise discard failed graphs/sources rather than filling the disk on retries.
    const pending = await optionalJson(join(config.stateDirectory, 'pending.json'));
    const active = await optionalJson<Deployment>(join(config.stateDirectory, 'active.json'));
    if (!pending && active?.dataDirectory !== dataDirectory) {
      for (const path of [inputDirectory, dataDirectory, join(release, 'sources'), join(release, 'preferred')]) {
        await rm(path, { recursive: true, force: true });
      }
    }
    throw error;
  } finally {
    process.removeListener('SIGTERM', interrupt);
    process.removeListener('SIGINT', interrupt);
    for (const name of containerNames) await removeContainer(name);
  }
}
