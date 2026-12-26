import { access, chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  parseRoutingManifest,
  renderMotisConfig,
} from './config-generation';
import { officialImportVersion } from './input-version';

const { values } = parseArgs({
  options: {
    'input-root': { type: 'string' },
    output: { type: 'string' },
    native: { type: 'boolean', default: false },
    'same-paths': { type: 'boolean', default: false },
  },
  allowPositionals: false,
});

const inputRoot = resolve(values['input-root'] ?? 'docker/motis/input');
const outputPath = resolve(
  values.output ?? (values.native
    ? 'docker/motis/config.native.yml'
    : 'docker/motis/config.generated.yml'),
);
const manifestPath = join(inputRoot, 'routing', 'manifest.json');

async function main(): Promise<void> {
  await requireFile(join(inputRoot, 'sao-paulo.osm.pbf'));
  const manifest = parseRoutingManifest(
    JSON.parse(await readFile(manifestPath, 'utf8')) as unknown,
  );
  const rawManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { motisInputVersion?: unknown };
  const osmMetadata = JSON.parse(await readFile(join(inputRoot, 'sao-paulo.osm.metadata.json'), 'utf8')) as { inputVersion?: unknown };
  if (rawManifest.motisInputVersion !== 'official-inputs-v1' || osmMetadata.inputVersion !== 'official-inputs-v1') {
    throw new Error('Prepare both OSM and GTFS inputs for the official image before generating its config');
  }
  await requireFile(join(inputRoot, 'routing', 'transfer-rules.json'), 8 * 1024 * 1024);
  const feeds = new Map(manifest.map((feed) => [feed.feedId, feed]));
  for (const required of ['sptrans', 'artesp']) {
    if (!feeds.has(required)) {
      throw new Error(`prepared feed ${required} is missing from the manifest`);
    }
  }
  for (const feedId of feeds.keys()) {
    if (!['sptrans', 'artesp', 'preferred'].includes(feedId)) {
      throw new Error(`prepared feed ${feedId} is not approved for MOTIS input`);
    }
  }

  const datasets: Array<{ tag: string; path: string }> = [];
  for (const feedId of ['sptrans', 'artesp', 'preferred']) {
    const feed = feeds.get(feedId);
    if (!feed) continue;
    const sourceDirectory = resolve(inputRoot, 'routing', feed.directory);
    await requireDirectory(sourceDirectory);
    datasets.push({
      tag: feed.motisTag,
      path: values.native || values['same-paths']
        ? sourceDirectory
        : `/input/routing/${feed.directory}`,
    });
  }

  const yaml = renderMotisConfig(datasets, values.native || values['same-paths']
    ? { osmPath: join(inputRoot, 'sao-paulo.osm.pbf'), host: values.native ? '127.0.0.1' : '0.0.0.0' }
    : {});
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, yaml, { encoding: 'utf8', mode: 0o644 });
  await chmod(outputPath, 0o644);
  await writeFile(join(inputRoot, '.motis-input-version'), 'official-inputs-v1\n', { mode: 0o644 });
  await writeFile(join(inputRoot, 'import-version'), (await officialImportVersion()).version, { mode: 0o644 });
}

async function requireFile(path: string, maxBytes?: number): Promise<void> {
  const file = await stat(path).catch(() => undefined);
  if (!file?.isFile()) throw new Error(`required routing input is missing: ${path}`);
  if (maxBytes !== undefined && file.size > maxBytes) {
    throw new Error('routing transfer rules exceed the 8 MiB limit');
  }
  await access(path);
}

async function requireDirectory(path: string): Promise<void> {
  const directory = await stat(path).catch(() => undefined);
  if (!directory?.isDirectory()) {
    throw new Error(`prepared feed directory is missing: ${path}`);
  }
  await access(path);
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : 'unknown error';
  process.stderr.write(`MOTIS config generation failed: ${message}\n`);
  process.exitCode = 1;
});
