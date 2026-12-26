import { createHash } from 'node:crypto';
import { readJson, refreshOwner, run, type RefreshConfig } from './refresh-runtime';
import { validateCoverageMapping } from './prepare-gtfs';

export function preferredRailEnabled(environment: NodeJS.ProcessEnv): boolean {
  const value = environment['MOTIS_PREFERRED_RAIL_ENABLED'] || 'true';
  if (!['true', 'false'].includes(value)) throw new Error('MOTIS_PREFERRED_RAIL_ENABLED must be true or false');
  return value === 'true';
}

/** Overrides are explicit; a broken override never falls back to another map. */
export async function readPreferredMapping(environment: NodeJS.ProcessEnv, bundled: () => Promise<unknown>): Promise<unknown> {
  const json = environment['MOTIS_RAIL_MAPPING_JSON'];
  const file = environment['MOTIS_RAIL_MAPPING_FILE'];
  if (json && file) throw new Error('Set only one rail mapping override: JSON or FILE');
  const mapping: unknown = json ? JSON.parse(json) : file ? await readJson(file) : await bundled();
  validateCoverageMapping(mapping);
  return mapping;
}

export async function readPrivateImageMapping(config: RefreshConfig, image: string): Promise<unknown> {
  const output = await run('docker', ['run', '--rm', '--network', 'none',
    '--label', `metro.motis.refresh=${refreshOwner(config)}`,
    '--entrypoint', 'node', image, '/app/tools/routing/refresh-preferred.mjs', '--print-mapping'], { capture: true });
  return JSON.parse(output) as unknown;
}

/** Changing the private image or reviewed map must invalidate an older graph. */
export function preferredImportFingerprint(engineFingerprint: string, image: string, mapping: unknown): string {
  return createHash('sha256').update('metro-preferred-import-v1\0').update(engineFingerprint)
    .update('\0').update(image).update('\0').update(JSON.stringify(mapping)).digest('hex');
}
