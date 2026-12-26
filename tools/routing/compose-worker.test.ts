import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, mkdir, readFile, readlink, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defaultOsmUrl, discoverRuntime, makeWorkerConfig, refreshRequested, workerHealthy } from './compose-worker';
import { mismatchedRouterDeployment, publishNamedRelease, routerCreateSpec, type DockerContainer } from './compose-runtime';
import { atomicJson, loadRefreshConfig, readJson, refreshOwner, repositoryRoot, type Deployment, type RefreshConfig } from './refresh-runtime';
import { demandPaths, prepareDemandDirectories, refreshDueAt } from './refresh-demand';
import { pruneOsmCache, removeAbandonedReleases } from './refresh-motis';

const directories: string[] = [];
async function workspace() {
  const path = await mkdtemp(join(tmpdir(), 'metro-compose-worker-'));
  directories.push(path);
  return path;
}
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });
const runtime = { project: 'metro', dataVolume: 'metro_routing-data', network: 'metro_backend', rulesDirectory: '/routing/rules' };
const template = () => readJson<RefreshConfig>(join(repositoryRoot, 'docker/motis/refresh.config.example.json'));
const container: DockerContainer = {
  Id: 'a'.repeat(64), Name: '/metro-motis-1', Image: 'old', Config: { Image: 'old', Env: ['A=B'], Labels: { 'com.docker.compose.project': 'metro' } },
  HostConfig: { RestartPolicy: { Name: 'unless-stopped' }, Memory: 1024 },
  Mounts: [{ Type: 'volume', Name: 'metro_routing-data', Destination: '/routing/data' }],
  NetworkSettings: { Networks: { metro_backend: { Aliases: ['motis', 'aaaaaaaaaaaa'] } } }, State: { Running: true },
};

describe('Compose-managed routing', () => {
  it('discovers actual project, volume and network names instead of requiring host paths', () => {
    expect(discoverRuntime(container)).toEqual(runtime);
    expect(() => discoverRuntime({ ...container, Mounts: [] })).toThrow('Compose service');
    expect(() => discoverRuntime({ ...container, NetworkSettings: { Networks: { one: {}, two: {} } } })).toThrow('one network');
  });

  it('enables bundled preferred rail by default and preserves configurable limits', async () => {
    const config = makeWorkerConfig({ MOTIS_IMPORT_MEMORY: '6g', MOTIS_REFRESH_RETRY_MINUTES: '30' }, runtime, await template(), 'fingerprint');
    expect(config.osmDownloadUrl).toBe(defaultOsmUrl);
    expect(config.mappingFile).toBe('/routing/state/rail-mapping.json');
    expect(config.preferredExporter).toBeUndefined();
    expect(config.smokeTests.some((test) => test.modes.includes('RAIL'))).toBe(true);
    expect(config.importMemory).toBe('6g');
    expect(config.retryAfterMinutes).toBe(30);
    const file = join(await workspace(), 'config.json');
    await atomicJson(file, config);
    expect((await loadRefreshConfig(file)).composeRuntime).toEqual(runtime);
    const preferred = makeWorkerConfig({ MOTIS_RAIL_MAPPING_JSON: '{}' }, runtime, await template(), 'fingerprint');
    expect(preferred.mappingFile).toBe('/routing/state/rail-mapping.json');
    expect(preferred.smokeTests.some((test) => test.modes.includes('RAIL'))).toBe(true);
    const publicOnly = makeWorkerConfig({ MOTIS_PREFERRED_RAIL_ENABLED: 'false' }, runtime, await template(), 'fingerprint');
    expect(publicOnly.mappingFile).toBeUndefined();
    expect(publicOnly.smokeTests.every((test) => test.modes.includes('BUS'))).toBe(true);
    expect(() => makeWorkerConfig({ MOTIS_PREFERRED_RAIL_ENABLED: 'false', MOTIS_RAIL_MAPPING_JSON: '{}' }, runtime, config, 'f')).toThrow('require preferred rail');
  });

  it('retains private deployment/network settings when replacing a router image', () => {
    const specification = routerCreateSpec(container, 'new');
    expect(specification['Image']).toBe('new');
    expect(specification['HostConfig']).toEqual(container.HostConfig);
    expect(specification['Env']).toEqual(['A=B']);
    expect(specification['Labels']).toEqual(container.Config.Labels);
    expect(specification['NetworkingConfig']).toEqual({ EndpointsConfig: { metro_backend: { Aliases: ['motis'] } } });
  });

  it('detects a recreated router even when automatic imports are paused after rollback', async () => {
    const config = {
      ...await template(), stateDirectory: await workspace(),
      composeRuntime: { ...runtime, rulesDirectory: await workspace() },
      expectedImportFingerprint: 'new',
    };
    const active: Deployment = {
      image: 'old', inputDirectory: '/old/input', dataDirectory: '/old/data',
      configPath: '/old/config.yml', entrypoint: [], command: [],
      importFingerprint: 'old', rollbackHoldFingerprint: 'new',
    };
    const recreated = { ...container, Config: { ...container.Config, Image: 'new' } };
    const path = join(config.stateDirectory, 'active.json');
    expect(await mismatchedRouterDeployment(config, async () => recreated)).toBeUndefined();
    await atomicJson(path, active);
    expect(refreshDueAt(config, active)).toBeGreaterThan(Date.now());
    expect(await mismatchedRouterDeployment(config, async () => recreated)).toEqual(active);
    expect(await mismatchedRouterDeployment(config, async () => undefined)).toEqual(active);
    expect(await mismatchedRouterDeployment(config, async () => container)).toEqual(active);
    await writeFile(join(config.composeRuntime.rulesDirectory, 'transfer-rules.json'), '{}');
    expect(await mismatchedRouterDeployment(config, async () => container)).toBeUndefined();
    const created = { ...container, State: { Running: false, Status: 'created' } };
    expect(await mismatchedRouterDeployment(config, async () => created)).toEqual(active);
    const stopped = { ...container, State: { Running: false, Status: 'exited' } };
    expect(await mismatchedRouterDeployment(config, async () => stopped)).toBeUndefined();
    await atomicJson(path, { ...active, enabled: false });
    expect(await mismatchedRouterDeployment(config, async () => recreated)).toBeUndefined();
  });

  it('keeps release and transfer-rule paths stable across activation and rollback', async () => {
    const root = await workspace();
    const config = { ...await template(), stateDirectory: join(root, 'state'), releaseDirectory: join(root, 'data/releases'),
      composeRuntime: { ...runtime, rulesDirectory: join(root, 'rules') } };
    const release = async (name: string): Promise<Deployment> => {
      const inputDirectory = join(config.releaseDirectory, name, 'input');
      await mkdir(join(inputDirectory, 'routing'), { recursive: true });
      await writeFile(join(inputDirectory, 'routing/transfer-rules.json'), JSON.stringify({ release: name }));
      return { image: name, inputDirectory, dataDirectory: join(config.releaseDirectory, name, 'data'), configPath: '', entrypoint: [], command: [] };
    };
    const first = await release('first');
    const next = await release('next');
    await publishNamedRelease(config, first);
    const rules = join(root, 'rules/transfer-rules.json');
    await expect(publishNamedRelease(config, next, async () => {
      await expect(readFile(rules)).rejects.toMatchObject({ code: 'ENOENT' });
      throw new Error('Router not ready');
    })).rejects.toThrow('Router not ready');
    await expect(readFile(rules)).rejects.toMatchObject({ code: 'ENOENT' });
    await publishNamedRelease(config, next, async () => {
      await expect(readFile(rules)).rejects.toMatchObject({ code: 'ENOENT' });
    });
    expect(await readlink(join(root, 'data/active'))).toBe('releases/next');
    expect(await readJson(join(root, 'rules/transfer-rules.json'))).toEqual({ release: 'next' });
    await publishNamedRelease(config, first);
    expect(await readlink(join(root, 'data/active'))).toBe('releases/first');
    expect(await readJson(join(root, 'rules/transfer-rules.json'))).toEqual({ release: 'first' });
    await expect(publishNamedRelease(config, { ...next, dataDirectory: '/outside/data' })).rejects.toThrow('outside the data volume');
    expect(await readlink(join(root, 'data/active'))).toBe('releases/first');
    await publishNamedRelease(config, { ...first, enabled: false });
    await expect(readFile(rules)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('retries first bootstrap after backoff and refreshes established graphs only on requests', async () => {
    const root = await workspace();
    const config = { ...await template(), stateDirectory: root, expectedImportFingerprint: 'new' };
    await prepareDemandDirectories(config);
    expect(await refreshRequested(config)).toBe(true);
    await atomicJson(demandPaths(config).status, { nextRefreshAt: new Date(Date.now() + 3_600_000).toISOString() });
    expect(await refreshRequested(config)).toBe(false);
    await atomicJson(join(root, 'active.json'), { importFingerprint: 'new', schedule: { preparedAt: '2000-01-01' } });
    expect(await refreshRequested(config)).toBe(false);
    await writeFile(demandPaths(config).request, 'untrusted signal contents');
    expect(await refreshRequested(config)).toBe(true);
    await rm(demandPaths(config).request);
    await atomicJson(join(root, 'pending.json'), {});
    expect(await refreshRequested(config)).toBe(true);
    expect(refreshDueAt(config, { importFingerprint: 'old' } as Deployment)).toBe(0);
  });

  it('scopes abandoned-container cleanup to the project even when volume paths match', async () => {
    const config = makeWorkerConfig({}, runtime, await template(), 'f');
    expect(refreshOwner(config)).not.toBe(refreshOwner({ ...config, composeRuntime: { ...runtime, project: 'other', dataVolume: 'other_data' } }));
  });

  it('reports stale heartbeats and failed refreshes as unhealthy', () => {
    const now = Date.now();
    expect(workerHealthy({ checkedAt: new Date(now).toISOString() }, now)).toBe(true);
    expect(workerHealthy({ checkedAt: new Date(now).toISOString(), failed: true }, now)).toBe(false);
    expect(workerHealthy({ checkedAt: new Date(now - 180_000).toISOString() }, now)).toBe(false);
    expect(workerHealthy(undefined, now)).toBe(false);
  });

  it('reclaims interrupted imports while preserving active, rollback and journaled graphs', async () => {
    const stateDirectory = await workspace();
    const releaseDirectory = await workspace();
    const config = { ...await template(), stateDirectory, releaseDirectory };
    const release = async (name: string, incomplete: boolean) => {
      const path = join(releaseDirectory, name);
      const dataDirectory = join(path, 'data');
      await mkdir(dataDirectory, { recursive: true });
      if (incomplete) await writeFile(join(path, '.refresh-in-progress'), '');
      return { dataDirectory };
    };
    const active = await release('run-active', true);
    const previous = await release('run-previous', true);
    const pendingPrevious = await release('run-pending-previous', true);
    const pendingNext = await release('run-pending-next', true);
    await release('run-abandoned', true);
    await release('run-retained', false);
    await release('operator-files', true);
    await atomicJson(join(stateDirectory, 'active.json'), active);
    await atomicJson(join(stateDirectory, 'previous.json'), previous);
    await atomicJson(join(stateDirectory, 'pending.json'), { previous: pendingPrevious, next: pendingNext });

    await removeAbandonedReleases(config);

    expect((await readdir(releaseDirectory)).sort()).toEqual([
      'operator-files', 'run-active', 'run-pending-next', 'run-pending-previous',
      'run-previous', 'run-retained',
    ]);
  });

  it('bounds automatically downloaded OSM caches while preserving the current source and unrelated files', async () => {
    const directory = await workspace();
    const keys = ['a', 'b', 'c'].map((letter) => `${letter.repeat(64)}-${'f'.repeat(64)}`);
    for (const [index, key] of keys.entries()) {
      const path = join(directory, key);
      await mkdir(path);
      await utimes(path, index + 1, index + 1);
    }
    await mkdir(join(directory, 'operator-files'));
    await pruneOsmCache(directory, join(directory, keys[0]));
    expect((await readdir(directory)).sort()).toEqual([keys[0], keys[2], 'operator-files'].sort());
  });
});
