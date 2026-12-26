import { afterEach, expect, it } from 'bun:test';
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { officialImportVersion } from './input-version';

const directories: string[] = [];
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });

it('pairs the exact official image with preprocessing contents independently of checkout location', async () => {
  const first = await mkdtemp(join(tmpdir(), 'metro-import-version-'));
  const second = await mkdtemp(join(tmpdir(), 'metro-import-version-'));
  directories.push(first, second);
  const files = ['docker/motis/entrypoint.sh', 'docker/motis/config-generation.ts', 'tools/routing/routing-inputs.py', 'tools/routing/motis-frequencies.ts'];
  for (const file of files) {
    await mkdir(dirname(join(first, file)), { recursive: true });
    await writeFile(join(first, file), file);
  }
  await writeFile(join(first, 'docker/motis/image.env'), `MOTIS_IMAGE=ghcr.io/motis-project/motis@sha256:${'a'.repeat(64)}\n`);
  await cp(first, second, { recursive: true });
  const original = await officialImportVersion(first);
  expect(await officialImportVersion(second)).toEqual(original);
  await writeFile(join(second, files[3]), 'changed frequency handling');
  expect((await officialImportVersion(second)).fingerprint).not.toBe(original.fingerprint);
  await writeFile(join(first, 'docker/motis/image.env'), 'MOTIS_IMAGE=ghcr.io/motis-project/motis:master\n');
  await expect(officialImportVersion(first)).rejects.toThrow('pinned');
});
