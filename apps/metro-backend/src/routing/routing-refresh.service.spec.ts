import { ConfigService } from '@nestjs/config';
import { Logger } from '@nestjs/common';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RoutingRefreshService } from './routing-refresh.service';

describe('RoutingRefreshService', () => {
  let directory: string;
  let statusDirectory: string;
  let requestDirectory: string;
  let now: number;
  const service = () => new RoutingRefreshService(new ConfigService({
    MOTIS_REFRESH_STATUS_DIR: statusDirectory, MOTIS_REFRESH_REQUEST_DIR: requestDirectory,
  }));
  const status = (nextRefreshAt: number) => writeFile(join(statusDirectory, 'status.json'), JSON.stringify({
    version: 1, nextRefreshAt: new Date(nextRefreshAt).toISOString(),
  }));
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'metro-routing-demand-'));
    statusDirectory = join(directory, 'status');
    requestDirectory = join(directory, 'requests');
    await Promise.all([mkdir(statusDirectory), mkdir(requestDirectory)]);
    now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(async () => { jest.restoreAllMocks(); await rm(directory, { recursive: true, force: true }); });

  it('does nothing when disabled, fresh, running or in retry backoff', async () => {
    await new RoutingRefreshService(new ConfigService()).requestIfNeeded();
    await status(now + 3_600_000);
    await service().requestIfNeeded();
    await expect(stat(join(requestDirectory, 'refresh'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('creates one content-free signal for concurrent searches, replicas and restarts', async () => {
    await status(now);
    const first = service();
    await Promise.all(Array.from({ length: 20 }, () => first.requestIfNeeded()).concat([
      service().requestIfNeeded(), service().requestIfNeeded(),
    ]));
    expect(await readFile(join(requestDirectory, 'refresh'), 'utf8')).toBe('');
    expect((await stat(join(requestDirectory, 'refresh'))).mode & 0o777).toBe(0o600);
  });

  it('checks at most once per minute and notices a new deadline after graph activation', async () => {
    const first = service();
    await status(now + 3_600_000);
    await first.requestIfNeeded();
    await status(now);
    await first.requestIfNeeded();
    await expect(stat(join(requestDirectory, 'refresh'))).rejects.toMatchObject({ code: 'ENOENT' });
    now += 60_000;
    await first.requestIfNeeded();
    expect(await readFile(join(requestDirectory, 'refresh'), 'utf8')).toBe('');
  });

  it('requests bootstrap when status is missing', async () => {
    await service().requestIfNeeded();
    expect(await readFile(join(requestDirectory, 'refresh'), 'utf8')).toBe('');
  });

  it('logs malformed state and mount failures without rejecting journey requests', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    await writeFile(join(statusDirectory, 'status.json'), '{"version":1,"nextRefreshAt":"broken"}');
    await expect(service().requestIfNeeded()).resolves.toBeUndefined();
    await status(now);
    await rm(requestDirectory, { recursive: true });
    await expect(service().requestIfNeeded()).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(2);
  });
});
