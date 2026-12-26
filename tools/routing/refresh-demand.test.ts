import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { atomicJson, loadRefreshConfig, optionalJson, type Deployment } from './refresh-runtime';
import { demandPaths, prepareDemandDirectories, publishDemandStatus, refreshDueAt, refreshOnDemand } from './refresh-demand';

const directories: string[] = [];
const timestamp = Date.parse('2026-10-22T15:00:00Z');
const preparedAt = new Date(timestamp).toISOString();
const active: Deployment = {
  image: 'pinned', inputDirectory: '/input', dataDirectory: '/data', configPath: '/config', entrypoint: [], command: [],
  schedule: { preparedAt, preferredExpiresAt: '2026-10-29T03:00:00Z' },
};
async function setup() {
  const directory = await mkdtemp(join(tmpdir(), 'metro-demand-host-'));
  directories.push(directory);
  const path = join(directory, 'config.json');
  await atomicJson(path, { stateDirectory: directory, osmSource: '/unused.osm.pbf', smokeTests: [{
    name: 'test', origin: { label: 'A', latitude: 0, longitude: 0 }, destination: { label: 'B', latitude: 0, longitude: 1 }, modes: ['BUS'],
  }] });
  const config = await loadRefreshConfig(path);
  await prepareDemandDirectories(config);
  return { config, directory, paths: demandPaths(config) };
}
afterEach(async () => { for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true }); });

describe('host demand refresh gate', () => {
  it('holds a rollback across demand signals until forced or the recipe changes', async () => {
    const { config, directory, paths } = await setup();
    config.expectedImportFingerprint = 'new';
    const restored = { ...active, importFingerprint: 'old', rollbackHoldFingerprint: 'new' };
    await atomicJson(join(directory, 'active.json'), restored);
    await writeFile(paths.request, '');
    let imports = 0;
    const refresh = async () => { imports++; };
    expect(await refreshOnDemand(config, refresh)).toBe(false);
    expect(imports).toBe(0);
    expect(refreshDueAt({ ...config, expectedImportFingerprint: 'next' }, restored)).toBe(0);
    expect(await refreshOnDemand(config, refresh, { force: true })).toBe(true);
    expect(imports).toBe(1);
  });

  it('uses graph age or the earliest inclusive preferred service expiry', async () => {
    const { config } = await setup();
    expect(refreshDueAt(config, active)).toBe(timestamp + 86_400_000);
    expect(refreshDueAt(config, { ...active, schedule: { preparedAt, preferredExpiresAt: '2026-10-23T03:00:00Z' } }))
      .toBe(Date.parse('2026-10-22T03:00:00Z'));
    expect(refreshDueAt(config, { ...active, schedule: { preparedAt } })).toBe(timestamp + 86_400_000);
    expect(refreshDueAt(config, { ...active, schedule: undefined })).toBe(0);
  });

  it('consumes obsolete requests without doing work and publishes only safe metadata', async () => {
    const { config, directory, paths } = await setup();
    await atomicJson(join(directory, 'active.json'), active);
    await writeFile(paths.request, 'untrusted contents are never read');
    let calls = 0;
    expect(await refreshOnDemand(config, async () => { calls++; }, { now: () => timestamp })).toBe(false);
    expect(calls).toBe(0);
    expect(await optionalJson(paths.request)).toBeUndefined();
    const publicStatus = JSON.parse(await readFile(paths.status, 'utf8'));
    expect(Object.keys(publicStatus).sort()).toEqual(['nextRefreshAt', 'version']);
    expect((await stat(paths.status)).mode & 0o777).toBe(0o644);
    expect((await stat(paths.requestDirectory)).mode & 0o7777).toBe(0o1777);
  });

  it('refreshes once on expiry, exposes a crash lease, and records the newly active graph', async () => {
    const { config, directory, paths } = await setup();
    await atomicJson(join(directory, 'active.json'), active);
    const now = timestamp + 86_400_000;
    let calls = 0;
    await writeFile(paths.request, '');
    const refresh = async () => {
      calls++;
      expect((await stat(paths.request)).isFile()).toBe(true);
      expect(await publishDemandStatus(config)).toBe(now + 7 * 3_600_000);
      await atomicJson(join(directory, 'active.json'), { ...active, schedule: { preparedAt: new Date(now).toISOString() } });
    };
    expect(await refreshOnDemand(config, refresh, { now: () => now })).toBe(true);
    expect(await refreshOnDemand(config, refresh, { now: () => now + 60_000 })).toBe(false);
    expect(calls).toBe(1);
    expect(await publishDemandStatus(config)).toBe(now + 86_400_000);
    expect(await optionalJson(paths.attempt)).toMatchObject({ outcome: 'succeeded' });
    expect(await optionalJson(paths.request)).toBeUndefined();
  });

  it('retains the old deployment after failure and waits for later traffic after backoff', async () => {
    const { config, directory, paths } = await setup();
    await atomicJson(join(directory, 'active.json'), active);
    let now = timestamp + 86_400_000;
    let calls = 0;
    const refresh = async () => { calls++; throw new Error('source unavailable'); };
    await expect(refreshOnDemand(config, refresh, { now: () => now })).rejects.toThrow('source unavailable');
    expect(await optionalJson(join(directory, 'active.json'))).toEqual(active);
    expect(await optionalJson(paths.attempt)).toMatchObject({ outcome: 'failed' });
    expect(await refreshOnDemand(config, refresh, { now: () => now + 60_000 })).toBe(false);
    expect(calls).toBe(1);
    now += config.retryAfterMinutes * 60_000;
    await expect(refreshOnDemand(config, refresh, { now: () => now })).rejects.toThrow('source unavailable');
    expect(calls).toBe(2);
  });

  it('limits successful imports if the source still publishes an expiring week', async () => {
    const { config, directory } = await setup();
    await atomicJson(join(directory, 'active.json'), active);
    const now = timestamp + 8 * 86_400_000;
    expect(await refreshOnDemand(config, async () => undefined, { now: () => now })).toBe(true);
    expect(await refreshOnDemand(config, async () => { throw new Error('must not run'); }, { now: () => now + 60_000 })).toBe(false);
  });

  it('allows an explicit manual refresh during backoff', async () => {
    const { config } = await setup();
    await refreshOnDemand(config, async () => undefined, { now: () => timestamp });
    expect(await refreshOnDemand(config, async () => undefined, { force: true, now: () => timestamp + 1 })).toBe(true);
  });

  it('recovers interrupted activation before checking backoff and consumes the durable signal', async () => {
    const { config, directory, paths } = await setup();
    await atomicJson(paths.attempt, { startedAt: new Date(timestamp).toISOString(), nextAttemptAt: new Date(timestamp + 7 * 3_600_000).toISOString(), outcome: 'running' });
    await writeFile(paths.request, '');
    let recovered = false;
    expect(await refreshOnDemand(config, async () => { throw new Error('must not import during the lease'); }, {
      now: () => timestamp,
      recover: async () => { recovered = true; await atomicJson(join(directory, 'active.json'), active); },
    })).toBe(false);
    expect(recovered).toBe(true);
    expect(await optionalJson(paths.request)).toBeUndefined();
  });
});
