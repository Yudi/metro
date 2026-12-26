import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const inputs = [
  'docker/motis/entrypoint.sh',
  'docker/motis/config-generation.ts',
  'tools/routing/routing-inputs.py',
  'tools/routing/motis-frequencies.ts',
];

/** Same fingerprint for manual imports and host refreshes, independent of checkout path. */
export async function officialImportVersion(root = defaultRoot): Promise<{ image: string; fingerprint: string; version: string }> {
  const pin = await readFile(resolve(root, 'docker/motis/image.env'), 'utf8');
  const image = /^MOTIS_IMAGE=(ghcr\.io\/motis-project\/motis@sha256:[a-f0-9]{64})$/m.exec(pin)?.[1];
  if (!image) throw new Error('MOTIS image must be pinned by its official registry digest');
  const hash = createHash('sha256').update('metro-official-import-v1\0').update(pin);
  for (const path of inputs) hash.update(path).update('\0').update(await readFile(resolve(root, path))).update('\0');
  const fingerprint = hash.digest('hex');
  return { image, fingerprint, version: `${pin}\nMOTIS_PREPROCESSOR_SHA256=${fingerprint}\n` };
}
