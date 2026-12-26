import { afterEach, describe, expect, it } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { preferredImportFingerprint, preferredRailEnabled, readPreferredMapping } from './compose-preferred';

const mapping = { version: 1, reviewedAt: '2026-10-16', routes: [{ lineCode: 'L3', publicRoutes: [] }],
  stations: [{ lineCode: 'L3', stationCode: 'A', publicStopIds: {} }] };
const directories: string[] = [];
afterEach(async () => { for (const path of directories.splice(0)) await rm(path, { recursive: true, force: true }); });

describe('automatic preferred rail mapping', () => {
  it('uses the bundled private mapping without any configuration', async () => {
    expect(preferredRailEnabled({})).toBe(true);
    expect(await readPreferredMapping({}, async () => mapping)).toEqual(mapping);
    expect(preferredRailEnabled({ MOTIS_PREFERRED_RAIL_ENABLED: 'false' })).toBe(false);
    expect(() => preferredRailEnabled({ MOTIS_PREFERRED_RAIL_ENABLED: 'yes' })).toThrow('true or false');
  });

  it('retains explicit overrides and never hides malformed or missing mappings', async () => {
    const bundled = async () => { throw new Error('The bundled source must not be read for an override'); };
    expect(await readPreferredMapping({ MOTIS_RAIL_MAPPING_JSON: JSON.stringify(mapping) }, bundled)).toEqual(mapping);
    const root = await mkdtemp(join(tmpdir(), 'metro-override-map-'));
    directories.push(root);
    const path = join(root, 'mapping.json');
    await writeFile(path, JSON.stringify(mapping));
    expect(await readPreferredMapping({ MOTIS_RAIL_MAPPING_FILE: path }, bundled)).toEqual(mapping);
    await expect(readPreferredMapping({ MOTIS_RAIL_MAPPING_JSON: '{}' }, bundled)).rejects.toThrow();
    await expect(readPreferredMapping({ MOTIS_RAIL_MAPPING_FILE: join(root, 'missing.json') }, bundled)).rejects.toThrow();
    await expect(readPreferredMapping({ MOTIS_RAIL_MAPPING_JSON: '{}', MOTIS_RAIL_MAPPING_FILE: path }, bundled)).rejects.toThrow('only one');
    await expect(readPreferredMapping({}, async () => ({ ...mapping, reviewedAt: null }))).rejects.toThrow('reviewedAt');
  });

  it('invalidates a graph when its private image or mapping changes', () => {
    const initial = preferredImportFingerprint('engine', 'private-image-a', mapping);
    expect(initial).toBe(preferredImportFingerprint('engine', 'private-image-a', mapping));
    expect(initial).not.toBe(preferredImportFingerprint('engine', 'private-image-b', mapping));
    expect(initial).not.toBe(preferredImportFingerprint('engine', 'private-image-a', { ...mapping, reviewedAt: '2026-10-17' }));
    expect(initial).not.toBe(preferredImportFingerprint('new-engine', 'private-image-a', mapping));
  });
});
