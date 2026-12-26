import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigService } from '@nestjs/config';
import { MotisTransferRulesLoader, InvalidTransferRulesError } from './motis-transfer-rules.loader';

describe('MotisTransferRulesLoader', () => {
  it('returns no rules when no path is configured', async () => {
    const loader = new MotisTransferRulesLoader({
      get: () => undefined,
    } as unknown as ConfigService);

    await expect(loader.load()).resolves.toBeUndefined();
  });

  it('loads and caches a validated rules file', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'metro-routing-rules-'));
    const path = join(directory, 'rules.json');
    const fixture = {
      version: 1,
      rules: [
        {
          fromStopId: 'sptrans_stop_1',
          toStopId: 'preferred_station_1',
          type: 'MINIMUM_TIME',
          minimumSeconds: 240,
        },
      ],
    };

    try {
      await writeFile(path, JSON.stringify(fixture));
      const loader = new MotisTransferRulesLoader({
        get: () => path,
      } as unknown as ConfigService);

      const first = await loader.load();
      expect(first).toEqual(fixture.rules);
      expect(await loader.load()).toBe(first);
      await writeFile(path + '.next', JSON.stringify(fixture));
      await rename(path + '.next', path);
      expect(await loader.load()).not.toBe(first);
      await rm(path);
      await expect(loader.load()).rejects.toBeInstanceOf(InvalidTransferRulesError);
      await writeFile(path, '{ invalid json');
      await expect(loader.load()).rejects.toBeInstanceOf(InvalidTransferRulesError);
      await writeFile(path, JSON.stringify({ version: 1, rules: [] }));
      expect(await loader.load()).toEqual([]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('fails closed for malformed configured rules', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'metro-routing-rules-'));
    const path = join(directory, 'rules.json');
    try {
      await writeFile(path, JSON.stringify({ version: 2, rules: [] }));
      const loader = new MotisTransferRulesLoader({
        get: () => path,
      } as unknown as ConfigService);

      await expect(loader.load()).rejects.toBeInstanceOf(
        InvalidTransferRulesError,
      );
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

});
