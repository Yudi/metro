import { describe, expect, it } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { normalizeMotisFrequencies } from '../../tools/routing/motis-frequencies';

const imageSuite = process.env['MOTIS_DOCKER_TESTS'] === '1' ? describe : describe.skip;
const repository = resolve(import.meta.dir, '../..');
const command = (args: string[]) => {
  const result = spawnSync(args[0], args.slice(1), { encoding: 'utf8', timeout: 180_000 });
  if (result.status !== 0) throw new Error(`${args[0]} failed: ${result.stderr}\n${result.stdout}`);
  return result.stdout.trim();
};

imageSuite('pinned official MOTIS input compatibility', () => {
  it('imports without a build and preserves station access and frequency boundaries', async () => {
    const root = await mkdtemp(join(tmpdir(), 'metro-official-motis-'));
    const name = `metro-official-test-${process.pid}`;
    const volume = `${name}-graph`;
    try {
      const imageFile = join(repository, 'docker/motis/image.env');
      const image = /^MOTIS_IMAGE=(.+)$/m.exec(await readFile(imageFile, 'utf8'))?.[1];
      if (!image) throw new Error('Pinned MOTIS image is missing');
      expect(image).toMatch(/^ghcr\.io\/motis-project\/motis@sha256:/);
      for (const file of ['docker/docker-compose.routing.yml', 'docker/docker-compose.dev.yml']) {
        expect(await readFile(join(repository, file), 'utf8')).toContain(`image: ${image}\n`);
      }
      await cp(join(repository, 'docker/motis/fixtures/station-frequency'), root, { recursive: true });
      await mkdir(join(root, 'data'));
      command(['python3', join(repository, 'tools/routing/routing-inputs.py'), 'osm', '--source', join(root, 'source.osm'), '--out', join(root, 'osm.pbf')]);
      expect(await normalizeMotisFrequencies(join(root, 'gtfs'))).toBe(1);
      await writeFile(join(root, '.motis-input-version'), 'official-inputs-v1\n');
      await writeFile(join(root, 'config.yml'), [
        'server:', '  host: 0.0.0.0', '  port: 8080', '  n_threads: 1',
        'osm: /input/osm.pbf', 'street_routing: true', 'geocoding: false', 'osr_footpath: false',
        'timetable:', '  first_day: 2019-05-01', '  num_days: 2', '  with_shapes: false',
        '  extend_missing_footpaths: false', '  datasets:', '    test:', '      path: /input/gtfs', '',
      ].join('\n'));
      const mounts = ['-v', `${root}:/input:ro`, '-v', `${root}/data:/data`,
        '-v', `${repository}/docker/motis/entrypoint.sh:/guard.sh:ro`, '-v', `${imageFile}:/version:ro`,
        '-e', 'MOTIS_TIMING_VERSION_FILE=/version'];
      command(['docker', 'run', '--rm', '--memory=1200m', `--user=${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`, '-e', 'OSMIUM_POOL_THREADS=1',
        '-e', 'MOTIS_INPUT_VERSION_FILE=/input/.motis-input-version', ...mounts,
        '--entrypoint', '/bin/sh', image, '/guard.sh', 'import', '--data', '/data', '--config', '/input/config.yml']);
      command(['docker', 'run', '-d', '--name', name, '--memory=640m', ...mounts, '-p', '127.0.0.1::8080',
        '--entrypoint', '/bin/sh', image, '/guard.sh', 'server', '--data', '/data']);
      const url = `http://${command(['docker', 'port', name, '8080'])}`;
      let healthy = false;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        try { healthy = (await fetch(`${url}/api/v1/health`)).ok; } catch { /* Loading graph. */ }
        if (healthy) break;
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
      }
      expect(healthy).toBe(true);
      const plan = async (params: Record<string, string>) => {
        const response = await fetch(`${url}/api/v6/plan?${new URLSearchParams(params)}`);
        expect(response.ok).toBe(true);
        return await response.json() as { direct: Array<{ duration: number }>; itineraries: Array<{ startTime: string }> };
      };
      const access = await plan({ fromPlace: '50.0001,8.0009', toPlace: 'test_RAIL_A', time: '2019-05-01T11:50:00+02:00',
        directModes: 'WALK', transitModes: '', maxDirectTime: '300', maxMatchingDistance: '250' });
      expect(access.direct.length).toBeGreaterThan(0);
      expect(access.direct[0].duration).toBeLessThan(300);
      const wheelchair = await plan({ fromPlace: '50.0001,8.0009', toPlace: 'test_RAIL_A', time: '2019-05-01T11:50:00+02:00',
        directModes: 'WALK', transitModes: '', maxDirectTime: '300', maxMatchingDistance: '250', pedestrianProfile: 'WHEELCHAIR' });
      expect(wheelchair.direct.length).toBeGreaterThan(0);
      expect(wheelchair.direct[0].duration).toBeGreaterThanOrEqual(access.direct[0].duration);
      const parameters = { fromPlace: 'test_RAIL_A', toPlace: 'test_PLATFORM_B', time: '2019-05-01T22:35:00+02:00',
        transitModes: 'BUS', directModes: '', useRoutedTransfers: 'false', minTransferTime: '0' };
      expect((await plan(parameters)).itineraries[0].startTime).toBe('2019-05-01T20:40:00Z');
      expect((await plan({ ...parameters, time: '2019-05-01T23:00:00+02:00' })).itineraries).toHaveLength(0);
      // Production serves an immutable release from a Docker-managed volume,
      // with the graph mounted read-only and no host entrypoint/config files.
      command(['docker', 'volume', 'create', volume]);
      command(['docker', 'run', '--rm', '--user', '0:0', '--mount', `type=volume,src=${volume},dst=/routing/data`,
        '-v', `${root}:/input:ro`, '-v', `${imageFile}:/version:ro`,
        '-v', `${repository}/docker/motis/entrypoint.sh:/guard.sh:ro`, '-v', `${repository}/docker/motis/serve.sh:/serve.sh:ro`,
        '--entrypoint', '/bin/sh', image, '-c',
        'mkdir -p /routing/data/releases/test/data /routing/data/releases/test/input /routing/data/assets && cp -R /input/data/. /routing/data/releases/test/data/ && cp /version /routing/data/releases/test/input/import-version && cp /guard.sh /routing/data/releases/test/entrypoint.sh && cp /serve.sh /routing/data/assets/serve.sh && ln -s releases/test /routing/data/active']);
      command(['docker', 'run', '-d', '--name', `${name}-named`, '--memory=640m',
        '--mount', `type=volume,src=${volume},dst=/routing/data,readonly`, '-v', `${root}:/input:ro`,
        '-p', '127.0.0.1::8080', '--entrypoint', '/bin/sh', image, '/routing/data/assets/serve.sh']);
      const namedUrl = `http://${command(['docker', 'port', `${name}-named`, '8080'])}`;
      let ready = false;
      for (let attempt = 0; attempt < 60; attempt += 1) {
        try { ready = (await fetch(`${namedUrl}/api/v1/health`)).ok; } catch { /* Loading the named-volume graph. */ }
        if (ready) break;
        await new Promise((resolveWait) => setTimeout(resolveWait, 500));
      }
      expect(ready).toBe(true);
      const namedPlan = await fetch(`${namedUrl}/api/v6/plan?${new URLSearchParams(parameters)}`);
      expect(namedPlan.ok).toBe(true);
      expect((await namedPlan.json() as { itineraries: unknown[] }).itineraries.length).toBeGreaterThan(0);
    } finally {
      spawnSync('docker', ['rm', '-f', name, `${name}-named`], { stdio: 'ignore' });
      spawnSync('docker', ['volume', 'rm', volume], { stdio: 'ignore' });
      await rm(root, { recursive: true, force: true });
    }
  }, 240_000);
});
