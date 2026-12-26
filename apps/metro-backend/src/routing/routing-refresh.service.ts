import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { open, readFile } from 'node:fs/promises';
import { join } from 'node:path';

@Injectable()
export class RoutingRefreshService {
  private readonly logger = new Logger(RoutingRefreshService.name);
  private nextCheckAt = 0;
  private checking = false;

  constructor(private readonly config: ConfigService) {}

  /** Fire and forget: schedule imports never extend a journey request's deadline. */
  requestIfNeeded(): Promise<void> {
    const statusDirectory = this.config.get<string>('MOTIS_REFRESH_STATUS_DIR');
    const requestDirectory = this.config.get<string>('MOTIS_REFRESH_REQUEST_DIR');
    const now = Date.now();
    if (!statusDirectory || !requestDirectory || this.checking || now < this.nextCheckAt) return Promise.resolve();
    this.checking = true;
    this.nextCheckAt = now + 60_000;
    return this.check(statusDirectory, requestDirectory, now)
      .catch(() => this.logger.warn('Could not request a routing schedule refresh. Check the routing worker and shared volumes.'))
      .finally(() => { this.checking = false; });
  }

  private async check(statusDirectory: string, requestDirectory: string, now: number): Promise<void> {
    let dueAt = 0;
    try {
      const status: unknown = JSON.parse(await readFile(join(statusDirectory, 'status.json'), 'utf8'));
      if (!status || typeof status !== 'object' || !('version' in status) || status.version !== 1 ||
        !('nextRefreshAt' in status) || typeof status.nextRefreshAt !== 'string') {
        throw new Error('Invalid routing refresh status');
      }
      dueAt = Date.parse(status.nextRefreshAt);
      if (!Number.isFinite(dueAt)) throw new Error('Invalid routing refresh timestamp');
    } catch (error) {
      // A missing status after bootstrap still allows a request. Malformed or
      // unreadable status is an installation error and is logged, not ignored.
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error;
    }
    if (now < dueAt) return;
    try {
      // Exclusive creation deduplicates across replicas and restarts. Contents
      // carry no user data; the Compose worker watches this shared volume.
      const signal = await open(join(requestDirectory, 'refresh'), 'wx', 0o600);
      await signal.close();
    } catch (error) {
      if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'EEXIST') throw error;
    }
  }
}
