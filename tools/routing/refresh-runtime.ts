import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { RoutingLocation, RoutingTransitMode } from '@metro/shared/routing-contracts';

export const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

export function refreshOwner(config: RefreshConfig): string {
  return createHash('sha256').update([config.stateDirectory, config.composeRuntime?.project ?? '', config.composeRuntime?.dataVolume ?? ''].join('\0')).digest('hex').slice(0, 16);
}

export async function removeAbandonedImports(config: RefreshConfig): Promise<void> {
  const ids = await run('docker', ['ps', '-aq', '--filter', `label=metro.motis.refresh=${refreshOwner(config)}`], { capture: true });
  if (ids) await run('docker', ['rm', '-f', ...ids.split(/\s+/)], { capture: true });
}

export interface SmokeTest {
  name: string;
  origin: RoutingLocation;
  destination: RoutingLocation;
  modes: RoutingTransitMode[];
  requiredRoute?: string;
}

export interface RefreshConfig {
  stateDirectory: string;
  osmSource: string;
  environmentFile: string;
  composeFile: string;
  /** Host-visible script path when the worker runs in a container. */
  motisEntrypoint?: string;
  releaseDirectory?: string;
  statusDirectory?: string;
  requestDirectory?: string;
  osmDownloadUrl?: string;
  osmMaxAgeHours?: number;
  expectedImportFingerprint?: string;
  composeRuntime?: ComposeRuntime;
  preferredExporter?: string[];
  preferredImage?: string;
  mappingFile?: string;
  smokeTests: SmokeTest[];
  importMemory: string;
  candidateMemory: string;
  retainReleases: number;
  refreshAfterHours: number;
  refreshBeforeExpiryHours: number;
  retryAfterMinutes: number;
}

export interface ComposeRuntime {
  project: string;
  dataVolume: string;
  network: string;
  rulesDirectory: string;
}

export interface Deployment {
  image: string;
  inputDirectory: string;
  dataDirectory: string;
  configPath: string;
  versionFile?: string;
  entrypoint: string[];
  command: string[];
  estimatedFeedTags?: string;
  enabled?: boolean;
  composeSnapshot?: string;
  importFingerprint?: string;
  rollbackHoldFingerprint?: string;
  schedule?: { preparedAt: string; preferredExpiresAt?: string };
}

export async function readJson<T>(path: string): Promise<T> {
  return JSON.parse(await readFile(path, 'utf8')) as T;
}

export async function optionalJson<T>(path: string): Promise<T | undefined> {
  try { return await readJson<T>(path); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function atomicJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  await rename(temporary, path);
}

export async function loadRefreshConfig(path: string): Promise<RefreshConfig> {
  const raw = await readJson<Record<string, unknown>>(path);
  const text = (key: string, fallback?: string): string => {
    const value = raw[key] ?? fallback;
    if (typeof value !== 'string' || !value.trim() || /[\r\n\0]/.test(value)) throw new Error(`Invalid refresh setting: ${key}`);
    return value;
  };
  const smokeTests = raw['smokeTests'];
  if (!Array.isArray(smokeTests) || smokeTests.length === 0) throw new Error('At least one routing smoke test is required');
  for (const test of smokeTests) {
    if (!test || typeof test !== 'object' || typeof test.name !== 'string' ||
      !Array.isArray(test.modes) || test.modes.length === 0 || test.modes.some((mode: unknown) => !['BUS', 'RAIL'].includes(String(mode)))) {
      throw new Error('Invalid routing smoke test');
    }
    for (const point of [test.origin, test.destination]) {
      if (!point || typeof point.label !== 'string' || !Number.isFinite(point.latitude) ||
        Math.abs(point.latitude) > 90 || !Number.isFinite(point.longitude) || Math.abs(point.longitude) > 180) {
        throw new Error('Invalid smoke test coordinates');
      }
    }
    if (test.requiredRoute !== undefined && typeof test.requiredRoute !== 'string') throw new Error('Invalid required route');
  }
  const exporter = raw['preferredExporter'];
  if (exporter !== undefined && (!Array.isArray(exporter) || exporter.length === 0 || exporter.some((arg) => typeof arg !== 'string' || !arg))) {
    throw new Error('preferredExporter must be an executable and argument array');
  }
  if (!raw['composeRuntime'] && Boolean(exporter) !== Boolean(raw['mappingFile'])) throw new Error('preferredExporter and mappingFile must be configured together');
  const memory = (key: string, fallback: string) => {
    const value = text(key, fallback);
    if (!/^[1-9]\d*[mg]$/i.test(value)) throw new Error(`Invalid memory limit: ${key}`);
    return value;
  };
  const retention = raw['retainReleases'] ?? 3;
  if (!Number.isSafeInteger(retention) || Number(retention) < 2) throw new Error('Retain at least two releases for rollback');
  const interval = (key: string, fallback: number, maximum: number) => {
    const value = raw[key] ?? fallback;
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 1 || value > maximum) {
      throw new Error(`Invalid refresh interval: ${key}`);
    }
    return value;
  };
  const paths = Object.fromEntries(['releaseDirectory', 'statusDirectory', 'requestDirectory'].flatMap((key) =>
    raw[key] ? [[key, resolve(repositoryRoot, text(key))]] : []));
  let composeRuntime: ComposeRuntime | undefined;
  if (raw['composeRuntime']) {
    const runtime = raw['composeRuntime'] as Record<string, unknown>;
    for (const key of ['project', 'dataVolume', 'network']) {
      if (typeof runtime[key] !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]*$/.test(runtime[key])) throw new Error(`Invalid Compose runtime ${key}`);
    }
    if (typeof runtime['rulesDirectory'] !== 'string' || !runtime['rulesDirectory'].startsWith('/')) throw new Error('Invalid rules directory');
    composeRuntime = runtime as unknown as ComposeRuntime;
  }
  if (raw['osmDownloadUrl']) {
    const url = new URL(text('osmDownloadUrl'));
    if (url.protocol !== 'https:' || url.username || url.password) throw new Error('OSM source must use HTTPS without embedded credentials');
  }
  return {
    stateDirectory: resolve(repositoryRoot, text('stateDirectory', 'docker/motis/state')),
    osmSource: resolve(repositoryRoot, text('osmSource')),
    environmentFile: resolve(repositoryRoot, text('environmentFile', 'docker/.env')),
    composeFile: resolve(repositoryRoot, text('composeFile', 'docker/docker-compose.yml')),
    ...(raw['motisEntrypoint'] ? { motisEntrypoint: resolve(repositoryRoot, text('motisEntrypoint')) } : {}),
    ...paths,
    ...(composeRuntime ? { composeRuntime } : {}),
    ...(raw['expectedImportFingerprint'] ? { expectedImportFingerprint: text('expectedImportFingerprint') } : {}),
    ...(raw['preferredImage'] ? { preferredImage: text('preferredImage') } : {}),
    ...(raw['osmDownloadUrl'] ? { osmDownloadUrl: text('osmDownloadUrl'), osmMaxAgeHours: interval('osmMaxAgeHours', 168, 8760) } : {}),
    ...(exporter ? { preferredExporter: exporter as string[] } : {}),
    ...(raw['mappingFile'] ? { mappingFile: resolve(repositoryRoot, text('mappingFile')) } : {}),
    smokeTests: smokeTests as SmokeTest[],
    importMemory: memory('importMemory', '4g'),
    candidateMemory: memory('candidateMemory', '2g'),
    retainReleases: Number(retention),
    refreshAfterHours: interval('refreshAfterHours', 24, 168),
    refreshBeforeExpiryHours: interval('refreshBeforeExpiryHours', 24, 168),
    retryAfterMinutes: interval('retryAfterMinutes', 60, 1440),
  };
}

export async function run(command: string, args: string[], options: {
  env?: NodeJS.ProcessEnv; capture?: boolean; quiet?: boolean; timeoutMs?: number;
} = {}): Promise<string> {
  return new Promise((resolveCommand, reject) => {
    const child = spawn(command, args, {
      cwd: repositoryRoot, env: options.env ?? process.env,
      stdio: ['ignore', options.capture ? 'pipe' : options.quiet ? 'ignore' : 'inherit', options.quiet ? 'ignore' : 'inherit'],
    });
    let output = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      if (output.length > 16 * 1024 * 1024) child.kill('SIGTERM');
    });
    const timer = setTimeout(() => child.kill('SIGTERM'), options.timeoutMs ?? 4 * 60 * 60_000);
    timer.unref();
    const forceTimer = setTimeout(() => child.kill('SIGKILL'), (options.timeoutMs ?? 4 * 60 * 60_000) + 10_000);
    forceTimer.unref();
    child.once('error', (error) => { clearTimeout(timer); clearTimeout(forceTimer); reject(error); });
    child.once('close', (code) => {
      clearTimeout(timer); clearTimeout(forceTimer);
      if (code === 0) resolveCommand(output.trim());
      else reject(new Error(`${command} failed (${code ?? 'signal'})`));
    });
  });
}

export function deploymentEnvironment(deployment?: Deployment): NodeJS.ProcessEnv {
  const env = { ...process.env };
  // Shell overrides must not supersede a recorded deployment during rollback.
  for (const key of ['MOTIS_IMAGE', 'MOTIS_INPUT_DIR', 'MOTIS_DATA_DIR', 'MOTIS_CONFIG_PATH', 'MOTIS_VERSION_FILE', 'MOTIS_ESTIMATED_FEED_TAGS']) delete env[key];
  if (deployment) Object.assign(env, {
    MOTIS_INPUT_DIR: deployment.inputDirectory, MOTIS_DATA_DIR: deployment.dataDirectory,
    MOTIS_CONFIG_PATH: deployment.configPath,
    MOTIS_VERSION_FILE: deployment.versionFile ?? resolve(repositoryRoot, 'docker/motis/image.env'),
  });
  if (deployment?.estimatedFeedTags) env['MOTIS_ESTIMATED_FEED_TAGS'] = deployment.estimatedFeedTags;
  return env;
}

/**
 * The backend checks this file before and after a search. Withdraw it during
 * cutover, then publish a new inode only after the router passes readiness.
 * Leave the gate closed on failure until rollback restores the previous pair.
 */
export async function activateWithRules(
  directory: string,
  deployment: Deployment,
  switchRouter: () => Promise<void>,
): Promise<void> {
  await mkdir(directory, { recursive: true });
  const path = resolve(directory, 'transfer-rules.json');
  await copyFile(resolve(deployment.inputDirectory, 'routing/transfer-rules.json'), path + '.next');
  await rm(path, { force: true });
  await switchRouter();
  await rename(path + '.next', path);
}

export function sourceCheckoutOverride(config: RefreshConfig, deployment?: Deployment, backendImage?: string) {
  const services: Record<string, unknown> = {};
  if (deployment?.enabled === false || !deployment) return { services };

  const bind = (source: string, target: string, readOnly = true) => ({
    type: 'bind', source, target, read_only: readOnly, bind: { create_host_path: false },
  });
  services['motis'] = {
    image: deployment.image, entrypoint: deployment.entrypoint, command: deployment.command,
    environment: { MOTIS_TIMING_VERSION_FILE: '/opt/metro/import-version' },
    restart: 'unless-stopped',
    healthcheck: {
      test: ['CMD-SHELL', 'wget -q -O /dev/null http://$$(hostname -i):8080/api/v1/health'],
      interval: '30s', timeout: '5s', start_period: '300s', retries: 3,
    },
    volumes: [
      bind(deployment.inputDirectory, '/input'),
      bind(deployment.dataDirectory, '/data'),
      bind(deployment.configPath, '/config/config.yml'),
      bind(resolve(dirname(deployment.dataDirectory), 'entrypoint.sh'), '/opt/metro/motis-entrypoint.sh'),
      bind(deployment.versionFile ?? resolve(repositoryRoot, 'docker/motis/image.env'), '/opt/metro/import-version'),
    ],
  };
  services['backend'] = {
    ...(backendImage ? { image: backendImage } : {}),
    environment: {
      ROUTING_ENABLED: 'true',
      MOTIS_URL: 'http://motis:8080',
      MOTIS_TRANSFER_RULES_PATH: '/app/routing-rules/transfer-rules.json',
      MOTIS_REFRESH_STATUS_DIR: '/app/routing-refresh/status',
      MOTIS_REFRESH_REQUEST_DIR: '/app/routing-refresh/requests',
    },
    volumes: [
      bind(resolve(config.stateDirectory, 'rules'), '/app/routing-rules'),
      bind(config.statusDirectory ?? resolve(config.stateDirectory, 'demand/status'), '/app/routing-refresh/status'),
      bind(config.requestDirectory ?? resolve(config.stateDirectory, 'demand/requests'), '/app/routing-refresh/requests', false),
    ],
  };
  return { services };
}

export async function compose(config: RefreshConfig, deployment: Deployment | undefined, args: string[], backendImage?: string): Promise<string> {
  if (deployment?.composeSnapshot) {
    return run('docker', ['compose', '--env-file', config.environmentFile, '-f', deployment.composeSnapshot, ...args], {
      capture: true, timeoutMs: 15 * 60_000,
    });
  }
  const override = resolve(config.stateDirectory, 'compose.runtime.json');
  await atomicJson(override, sourceCheckoutOverride(config, deployment, backendImage));
  return run('docker', ['compose', '--env-file', config.environmentFile, '-f', config.composeFile, '-f', override, ...args], {
    env: {
      ...deploymentEnvironment(deployment), METRO_ENV_FILE: config.environmentFile,
      MOTIS_REFRESH_STATUS_DIR: resolve(config.stateDirectory, 'demand/status'),
      MOTIS_REFRESH_REQUEST_DIR: resolve(config.stateDirectory, 'demand/requests'),
    }, capture: true, timeoutMs: 15 * 60_000,
  });
}

export interface PendingDeployment {
  // Null records first activation. Older journals omitted this field.
  rollbackTarget?: Deployment | null;
  previous: Deployment;
  next: Deployment;
  restartBackend?: boolean;
}

export interface ActivationOperations {
  restartBackend?: boolean;
  apply(deployment: Deployment): Promise<void>;
  verify(deployment: Deployment): Promise<void>;
}

export async function selectRoutingBackend(
  currentImage: string | undefined,
  initialDeployment: boolean,
  operations: { compatible(image: string): Promise<boolean>; pullPublished(): Promise<string> },
): Promise<string> {
  if (currentImage && await operations.compatible(currentImage)) return currentImage;
  if (!initialDeployment) throw new Error('Deploy a backend with atomic transfer-rule support before refreshing routing');
  const published = await operations.pullPublished();
  if (!await operations.compatible(published)) {
    throw new Error('Publish the updated backend image with atomic transfer-rule support before the initial refresh');
  }
  return published;
}

export async function restoreDeployment(
  directory: string, journal: PendingDeployment, operations: ActivationOperations,
): Promise<void> {
  await operations.apply(journal.previous);
  await operations.verify(journal.previous);
  const target = resolve(directory, 'previous.json');
  if (journal.rollbackTarget === null) await rm(target, { force: true });
  else if (journal.rollbackTarget) await atomicJson(target, journal.rollbackTarget);
  await atomicJson(resolve(directory, 'active.json'), journal.previous);
  await rm(resolve(directory, 'pending.json'));
}

/** A durable journal makes an interrupted rollout recoverable on the next invocation. */
export async function activateDeployment(
  directory: string, previous: Deployment, next: Deployment, operations: ActivationOperations,
): Promise<void> {
  const pending = resolve(directory, 'pending.json');
  const rollbackTarget = await optionalJson<Deployment>(resolve(directory, 'previous.json'));
  const journal: PendingDeployment = {
    previous, next, rollbackTarget: rollbackTarget ?? null, restartBackend: operations.restartBackend,
  };
  await atomicJson(pending, journal);
  try {
    await operations.apply(next);
    await operations.verify(next);
    await atomicJson(resolve(directory, 'previous.json'), previous);
    await atomicJson(resolve(directory, 'active.json'), next);
    await rm(pending);
  } catch (error) {
    // Leave the journal in place if rollback itself fails; never record success.
    await restoreDeployment(directory, journal, operations);
    throw error;
  }
}
