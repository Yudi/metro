import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { activateDeployment, atomicJson, deploymentEnvironment, loadRefreshConfig, optionalJson, repositoryRoot, restoreDeployment, type PendingDeployment, selectRoutingBackend, sourceCheckoutOverride, type Deployment } from './refresh-runtime';
import { demandPaths, prepareDemandDirectories } from './refresh-demand';

const directories: string[] = [];
const previous: Deployment = { image: 'old', inputDirectory: '/old/input', dataDirectory: '/old/data', configPath: '/old/config.yml', entrypoint: [], command: [] };
const next: Deployment = { ...previous, image: 'new', inputDirectory: '/new/input', dataDirectory: '/new/data' };
const workspace = async () => {
  const directory = await mkdtemp(join(tmpdir(), 'metro-refresh-'));
  directories.push(directory);
  return directory;
};
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });

describe('routing activation recovery', () => {
  it('bootstraps the adapter once and never silently updates application images during schedule refreshes', async () => {
    let pulls = 0;
    const operations = {
      compatible: async (image: string) => image === 'new-adapter',
      pullPublished: async () => { pulls += 1; return 'new-adapter'; },
    };
    expect(await selectRoutingBackend('old-backend', true, operations)).toBe('new-adapter');
    expect(pulls).toBe(1);
    expect(await selectRoutingBackend('new-adapter', false, operations)).toBe('new-adapter');
    expect(pulls).toBe(1);
    await expect(selectRoutingBackend('old-backend', false, operations)).rejects.toThrow('Deploy a backend');
    expect(pulls).toBe(1);
    await expect(selectRoutingBackend('old-backend', true, {
      compatible: async () => false, pullPublished: async () => 'old-published-image',
    })).rejects.toThrow('Publish the updated backend');
  });

  it('binds the candidate graph, guard, version and rules for source-checkout activation', async () => {
    const directory = await workspace();
    const example = await loadRefreshConfig(join(repositoryRoot, 'docker/motis/refresh.config.example.json'));
    const config = { ...example, stateDirectory: directory };
    const deployment = { ...next, configPath: '/new/config.yml', versionFile: '/new/input/import-version' };
    expect(sourceCheckoutOverride(config).services).toEqual({});
    const { services } = sourceCheckoutOverride(config, deployment, 'current-adapter');
    expect(services).toMatchObject({
      motis: {
        image: 'new',
        environment: { MOTIS_TIMING_VERSION_FILE: '/opt/metro/import-version' },
        volumes: [
          { type: 'bind', source: '/new/input', target: '/input', read_only: true },
          { type: 'bind', source: '/new/data', target: '/data', read_only: true },
          { type: 'bind', source: '/new/config.yml', target: '/config/config.yml', read_only: true },
          { type: 'bind', source: '/new/entrypoint.sh', target: '/opt/metro/motis-entrypoint.sh', read_only: true },
          { type: 'bind', source: '/new/input/import-version', target: '/opt/metro/import-version', read_only: true },
        ],
      },
      backend: {
        image: 'current-adapter',
        environment: {
          ROUTING_ENABLED: 'true',
          MOTIS_URL: 'http://motis:8080',
          MOTIS_TRANSFER_RULES_PATH: '/app/routing-rules/transfer-rules.json',
          MOTIS_REFRESH_STATUS_DIR: '/app/routing-refresh/status',
          MOTIS_REFRESH_REQUEST_DIR: '/app/routing-refresh/requests',
        },
        volumes: [
          { type: 'bind', source: join(directory, 'rules'), target: '/app/routing-rules', read_only: true },
          { type: 'bind', source: join(directory, 'demand/status'), target: '/app/routing-refresh/status', read_only: true },
          { type: 'bind', source: join(directory, 'demand/requests'), target: '/app/routing-refresh/requests', read_only: false },
        ],
      },
    });
  });

  const linuxTest = process.platform === 'linux' ? it : it.skip;
  linuxTest('refuses another deployment operation while the host refresh lock is held', async () => {
    const directory = await workspace();
    const config = join(directory, 'config.json');
    await atomicJson(config, {
      stateDirectory: directory, osmSource: '/unused.osm.pbf',
      smokeTests: [{ name: 'test', origin: { label: 'A', latitude: 0, longitude: 0 }, destination: { label: 'B', latitude: 0, longitude: 1 }, modes: ['BUS'] }],
    });
    const holder = spawn('flock', ['--nonblock', join(directory, 'refresh.lock'), process.execPath, '-e',
      'process.stdout.write("ready"); setTimeout(() => {}, 30000)'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const closed = new Promise((resolveClose) => holder.once('close', resolveClose));
    try {
      await new Promise<void>((resolveReady, reject) => {
        holder.once('error', reject);
        holder.stdout?.once('data', () => resolveReady());
      });
      const blocked = spawnSync(process.execPath, ['tools/routing/motis.ts', '--config', config, 'status'], { cwd: repositoryRoot, encoding: 'utf8', timeout: 5_000 });
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toContain('flock failed');
    } finally {
      if (holder.pid) process.kill(-holder.pid, 'SIGTERM');
      await closed;
    }
    const allowed = spawnSync(process.execPath, ['tools/routing/motis.ts', '--config', config, 'status'], { cwd: repositoryRoot, encoding: 'utf8', timeout: 5_000 });
    expect(allowed.status).toBe(0);
  });

  linuxTest('waits for an overlapping operation and consumes demand without importing a newly fresh graph', async () => {
    const directory = await workspace();
    const configFile = join(directory, 'config.json');
    await atomicJson(configFile, {
      stateDirectory: directory, osmSource: '/unused.osm.pbf',
      smokeTests: [{ name: 'test', origin: { label: 'A', latitude: 0, longitude: 0 }, destination: { label: 'B', latitude: 0, longitude: 1 }, modes: ['BUS'] }],
    });
    const config = await loadRefreshConfig(configFile);
    await prepareDemandDirectories(config);
    const paths = demandPaths(config);
    await atomicJson(paths.request, {});
    const holder = spawn('flock', ['--nonblock', join(directory, 'refresh.lock'), process.execPath, '-e',
      'process.stdout.write("ready"); setTimeout(() => {}, 30000)'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    const holderClosed = new Promise((resolveClose) => holder.once('close', resolveClose));
    let worker: ReturnType<typeof spawn> | undefined;
    try {
      await new Promise<void>((resolveReady, reject) => {
        holder.once('error', reject);
        holder.stdout?.once('data', () => resolveReady());
      });
      const runningWorker = spawn(process.execPath, ['tools/routing/motis.ts', '--config', configFile, 'demand-refresh'], {
        cwd: repositoryRoot, stdio: ['ignore', 'ignore', 'pipe'],
      });
      worker = runningWorker;
      let errorOutput = '';
      worker.stderr?.on('data', (chunk: Buffer) => { errorOutput += chunk.toString(); });
      const finished = new Promise<number | null>((resolveClose, reject) => {
        runningWorker.once('error', reject);
        runningWorker.once('close', resolveClose);
      });
      await new Promise((resolveWait) => setTimeout(resolveWait, 150));
      expect(worker.exitCode).toBeNull();
      // Simulate the lock holder activating a new release before exiting.
      await atomicJson(join(directory, 'active.json'), { ...next, schedule: { preparedAt: new Date().toISOString() } });
      if (holder.pid) process.kill(-holder.pid, 'SIGTERM');
      await holderClosed;
      expect(await finished).toBe(0);
      expect(errorOutput).toBe('');
      expect(await optionalJson(paths.request)).toBeUndefined();
      expect(await optionalJson(paths.attempt)).toBeUndefined();
    } finally {
      if (holder.exitCode === null && holder.signalCode === null && holder.pid) process.kill(-holder.pid, 'SIGTERM');
      worker?.kill('SIGTERM');
      await holderClosed;
    }
  });

  it('records success only after rollout validation and retains the previous image/rules pair', async () => {
    const directory = await workspace();
    const events: string[] = [];
    await activateDeployment(directory, previous, next, {
      apply: async (deployment) => {
        expect(await optionalJson(join(directory, 'pending.json'))).toEqual({ previous, next, rollbackTarget: null });
        expect(await optionalJson(join(directory, 'active.json'))).toBeUndefined();
        events.push(`apply:${deployment.image}`);
      },
      verify: async (deployment) => { events.push(`verify:${deployment.image}`); },
    });
    expect(events).toEqual(['apply:new', 'verify:new']);
    expect(await optionalJson(join(directory, 'active.json'))).toEqual(next);
    expect(await optionalJson(join(directory, 'previous.json'))).toEqual(previous);
    expect(await optionalJson(join(directory, 'pending.json'))).toBeUndefined();
  });

  it('restores rollback history after a crash between deployment state writes', async () => {
    const directory = await workspace();
    const target = { ...previous, image: 'older', dataDirectory: '/older/data' };
    const history = join(directory, 'previous.json');
    const pending = join(directory, 'pending.json');
    const active = join(directory, 'active.json');
    await atomicJson(history, target);
    await atomicJson(active, previous);
    let journal: PendingDeployment | undefined;
    await activateDeployment(directory, previous, next, {
      apply: async () => { journal = await optionalJson<PendingDeployment>(pending); },
      verify: async () => undefined,
    });
    if (!journal) throw new Error('Missing activation journal');
    expect(journal.rollbackTarget).toEqual(target);

    // Simulate the two state files being committed before journal removal.
    await atomicJson(pending, journal);
    const operations = {
      apply: async (deployment: Deployment) => { expect(deployment).toEqual(previous); },
      verify: async (deployment: Deployment) => { expect(deployment).toEqual(previous); },
    };
    await restoreDeployment(directory, journal, operations);
    expect(await optionalJson(active)).toEqual(previous);
    expect(await optionalJson(history)).toEqual(target);
    expect(await optionalJson(pending)).toBeUndefined();

    const initial = { ...journal, rollbackTarget: null };
    await atomicJson(pending, initial);
    await atomicJson(history, previous);
    await restoreDeployment(directory, initial, operations);
    expect(await optionalJson(history)).toBeUndefined();
  });

  it('restores the previous deployment if the new backend fails readiness', async () => {
    const directory = await workspace();
    const applied: string[] = [];
    await expect(activateDeployment(directory, previous, next, {
      apply: async (deployment) => { applied.push(deployment.image); },
      verify: async (deployment) => { if (deployment.image === 'new') throw new Error('backend not ready'); },
    })).rejects.toThrow('backend not ready');
    expect(applied).toEqual(['new', 'old']);
    expect(await optionalJson(join(directory, 'active.json'))).toEqual(previous);
    expect(await optionalJson(join(directory, 'pending.json'))).toBeUndefined();
  });

  it('keeps the journal and never commits the candidate when rollback fails', async () => {
    const directory = await workspace();
    await atomicJson(join(directory, 'active.json'), previous);
    await expect(activateDeployment(directory, previous, next, {
      restartBackend: true,
      apply: async (deployment) => { if (deployment.image === 'old') throw new Error('Docker unavailable'); },
      verify: async () => { throw new Error('candidate failed'); },
    })).rejects.toThrow('Docker unavailable');
    expect(await optionalJson(join(directory, 'active.json'))).toEqual(previous);
    expect(await optionalJson(join(directory, 'pending.json'))).toEqual({ previous, next, rollbackTarget: null, restartBackend: true });
  });

  it('writes state privately and overrides ambient graph paths for recovery', async () => {
    const directory = await workspace();
    const file = join(directory, 'state.json');
    await atomicJson(file, previous);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual(previous);
    expect(deploymentEnvironment(next)['MOTIS_DATA_DIR']).toBe('/new/data');
  });
});
