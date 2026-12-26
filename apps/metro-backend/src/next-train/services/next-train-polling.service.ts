import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import {
  getHeadwayBucket,
  getNextTrainStationName,
  isHeadwayOffHoursSuppressionWindow,
  hasNextTrainIntegration,
  isApi1RailLine,
} from '@metro/shared/utils';
import type { RailScheduledService } from '@metro/shared/utils';
import { NextTrainFetchResult } from '../dto/next-train.dto';
import { RailRealtimeSourcePort } from '@metro/rail-integration-contracts';
import { RailService } from '../../rail/rail.service';
import { NextTrainScheduleService } from './next-train-schedule.service';
import {
  MAX_CONCURRENT_STATION_POLLS,
  NON_OPERATING_STATUS_CODES,
  OFF_HOURS_STATUS_RECHECK_INTERVAL,
  POLL_INTERVALS,
  OffHoursOperationState,
  PollBucket,
  PollCompleteListener,
  LineCode,
  StationCacheEntry,
  StationDelta,
} from './next-train-polling.types';
import {
  computeStationCacheHash,
  getLineNumber,
} from './next-train-polling.utils';
import {
  scheduledFallbackForSnapshot,
  shouldFetchScheduledFallback,
} from './next-train-fallback.utils';

export type {
  LineCode,
  StationCacheEntry,
  StationDelta,
} from './next-train-polling.types';

@Injectable()
export class NextTrainPollingService implements OnModuleDestroy {
  private readonly logger = new Logger(NextTrainPollingService.name);

  private readonly subscriptions = new Map<string, Set<string>>();
  private readonly cache = new Map<string, StationCacheEntry>();

  private readonly timers = new Map<
    PollBucket,
    ReturnType<typeof setInterval>
  >();
  private readonly activeBucketPolls = new Map<PollBucket, Promise<void>>();
  private readonly intervals = new Map<PollBucket, number>(
    Object.entries(POLL_INTERVALS).map(([bucket, intervals]) => [
      bucket as PollBucket,
      intervals.normal,
    ]),
  );

  private readonly pollCompleteListeners: Set<PollCompleteListener> = new Set();
  private readonly immediatePolls = new Map<string, Promise<void>>();
  private readonly pollSequences = new Map<string, symbol>();
  private readonly stationNames = new Map<string, string>();

  private readonly lineOperationChecks = new Map<
    LineCode,
    { checkedAt: number; state: OffHoursOperationState }
  >();

  constructor(
    private readonly externalRailProvider: RailRealtimeSourcePort,
    private readonly railService: RailService,
    private readonly schedule: NextTrainScheduleService,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.stopAllPolling();
    await Promise.allSettled([
      ...this.activeBucketPolls.values(),
      ...this.immediatePolls.values(),
    ]);
  }

  subscribe(
    clientId: string,
    lineCode: LineCode,
    stationCode: string,
  ): StationCacheEntry | null {
    const key = this.makeKey(lineCode, stationCode);
    const bucket = this.getPollBucket(lineCode);
    const bucketAlreadyPolling = this.timers.has(bucket);

    let clients = this.subscriptions.get(key);
    if (!clients) {
      clients = new Set();
      this.subscriptions.set(key, clients);
    }
    clients.add(clientId);

    this.logger.debug(
      `Client ${clientId} subscribed to ${key} (${clients.size} subscriber${clients.size === 1 ? '' : 's'})`,
    );

    this.ensurePolling(lineCode);

    const cached = this.cache.get(key) ?? null;
    if (!cached && bucketAlreadyPolling) {
      void this.pollKeyImmediately(key);
    }

    return cached;
  }

  unsubscribe(clientId: string, lineCode: LineCode, stationCode: string): void {
    const key = this.makeKey(lineCode, stationCode);
    const clients = this.subscriptions.get(key);

    if (clients) {
      clients.delete(clientId);
      this.logger.debug(
        `Client ${clientId} unsubscribed from ${key} (${clients.size} subscriber${clients.size === 1 ? '' : 's'} remaining)`,
      );

      if (clients.size === 0) {
        this.subscriptions.delete(key);
        this.cache.delete(key);
        this.pollSequences.delete(key);
        this.stationNames.delete(key);
      }
    }

    this.cleanupPolling();
  }

  unsubscribeAll(clientId: string): void {
    for (const [key, clients] of this.subscriptions) {
      if (clients.has(clientId)) {
        clients.delete(clientId);
        this.logger.debug(
          `Client ${clientId} unsubscribed from ${key} (${clients.size} subscriber${clients.size === 1 ? '' : 's'} remaining)`,
        );

        if (clients.size === 0) {
          this.subscriptions.delete(key);
          this.cache.delete(key);
          this.pollSequences.delete(key);
          this.stationNames.delete(key);
        }
      }
    }

    this.cleanupPolling();
  }

  getCached(lineCode: LineCode, stationCode: string): StationCacheEntry | null {
    return this.cache.get(this.makeKey(lineCode, stationCode)) ?? null;
  }

  onPollComplete(listener: PollCompleteListener): void {
    this.pollCompleteListeners.add(listener);
  }

  offPollComplete(listener: PollCompleteListener): void {
    this.pollCompleteListeners.delete(listener);
  }

  getSubscribers(lineCode: LineCode, stationCode: string): Set<string> {
    return (
      this.subscriptions.get(this.makeKey(lineCode, stationCode)) ?? new Set()
    );
  }

  private makeKey(lineCode: LineCode, stationCode: string): string {
    return `${lineCode}:${stationCode}`;
  }

  private parseKey(key: string): { lineCode: LineCode; stationCode: string } {
    const [lineCode, stationCode] = key.split(':') as [LineCode, string];
    return { lineCode, stationCode };
  }

  private getPollBucket(lineCode: LineCode): PollBucket {
    if (lineCode === 'L4') return 'line4';
    if (isApi1RailLine(lineCode)) return 'extended';
    return 'line8Line9';
  }

  private getKeysByBucket(bucket: PollBucket): string[] {
    return Array.from(this.subscriptions.keys()).filter(
      (key) => this.getPollBucket(this.parseKey(key).lineCode) === bucket,
    );
  }

  private ensurePolling(lineCode: LineCode): void {
    const bucket = this.getPollBucket(lineCode);
    if (this.timers.has(bucket)) return;

    const keys = this.getKeysByBucket(bucket);
    if (keys.length === 0) return;

    const interval =
      this.intervals.get(bucket) ?? POLL_INTERVALS[bucket].normal;
    this.logger.debug(
      `Starting ${bucket} polling (${interval / 1000}s interval)`,
    );
    this.timers.set(
      bucket,
      setInterval(() => void this.pollBucket(bucket), interval),
    );

    void this.pollBucket(bucket);
  }

  private stopAllPolling(): void {
    for (const bucket of this.timers.keys()) {
      this.stopPolling(bucket);
    }
  }

  private stopPolling(bucket: PollBucket): void {
    const timer = this.timers.get(bucket);
    if (!timer) return;

    clearInterval(timer);
    this.timers.delete(bucket);
    this.logger.debug(`Stopped ${bucket} polling`);
  }

  private adjustInterval(bucket: PollBucket, hasErrors: boolean): void {
    const newInterval = hasErrors
      ? POLL_INTERVALS[bucket].error
      : POLL_INTERVALS[bucket].normal;
    const currentInterval =
      this.intervals.get(bucket) ?? POLL_INTERVALS[bucket].normal;

    if (newInterval !== currentInterval) {
      this.intervals.set(bucket, newInterval);
      this.logger.warn(
        `Adjusted ${bucket} polling interval to ${newInterval / 1000}s (errors: ${hasErrors})`,
      );

      const timer = this.timers.get(bucket);
      if (timer) {
        clearInterval(timer);
        this.timers.set(
          bucket,
          setInterval(() => void this.pollBucket(bucket), newInterval),
        );
      }
    }
  }

  private cleanupPolling(): void {
    for (const bucket of Object.keys(POLL_INTERVALS) as PollBucket[]) {
      if (this.getKeysByBucket(bucket).length === 0) {
        this.stopPolling(bucket);
      }
    }

    if (this.subscriptions.size === 0) {
      this.cache.clear();
    }
  }

  private async fetchTrains(
    lineCode: LineCode,
    stationCode: string,
  ): Promise<NextTrainFetchResult> {
    if (!hasNextTrainIntegration(lineCode)) {
      return { success: true, trains: [], isApiError: false };
    }

    try {
      return await this.externalRailProvider.fetchNextTrains(
        lineCode,
        stationCode,
      );
    } catch (error) {
      // Keep the live error state while allowing schedule fallback.
      this.logger.warn(
        `Live next-train data unavailable for ${lineCode}:${stationCode}; using schedule fallback when available: ${formatError(error)}`,
      );
      return { success: false, trains: [], isApiError: true };
    }
  }

  private async fetchScheduledServices(
    lineCode: LineCode,
    stationCode: string,
  ): Promise<{ services: RailScheduledService[]; hasError: boolean }> {
    try {
      return {
        services:
          (await this.externalRailProvider.fetchScheduledService(
            lineCode,
            stationCode,
          )) ?? [],
        hasError: false,
      };
    } catch (error) {
      // Keep schedule failures non-fatal and clear stale fallback data.
      this.logger.warn(
        `Scheduled next-train data unavailable for ${lineCode}:${stationCode}: ${formatError(error)}`,
      );
      return { services: [], hasError: true };
    }
  }

  private async pollBucket(bucket: PollBucket): Promise<void> {
    const currentPoll = this.activeBucketPolls.get(bucket);
    if (currentPoll) {
      await currentPoll;
      return;
    }

    const keys = this.getKeysByBucket(bucket);
    if (keys.length === 0) return;

    const activePoll = this.pollKeys(
      keys,
      (hasErrors) => this.adjustInterval(bucket, hasErrors),
      bucket === 'line4',
    );
    this.activeBucketPolls.set(bucket, activePoll);
    try {
      await activePoll;
    } finally {
      if (this.activeBucketPolls.get(bucket) === activePoll) {
        this.activeBucketPolls.delete(bucket);
      }
    }
  }

  private async pollKeyImmediately(key: string): Promise<void> {
    const existingPoll = this.immediatePolls.get(key);
    if (existingPoll) {
      await existingPoll;
      return;
    }

    const pollPromise = (async () => {
      try {
        const result = await this.fetchAndCacheKey(key, Date.now());
        if (result.delta) {
          this.notifyPollComplete([result.delta]);
        }
      } catch (error) {
        this.logger.error(
          `Error during immediate station poll for ${key}`,
          error,
        );
      } finally {
        this.immediatePolls.delete(key);
      }
    })();

    this.immediatePolls.set(key, pollPromise);
    await pollPromise;
  }

  private async pollKeys(
    keys: string[],
    adjustInterval: (hasErrors: boolean) => void,
    publishAsReady: boolean,
  ): Promise<void> {
    const timestamp = Date.now();

    const results: Array<{
      delta: StationDelta | null;
      hasError: boolean;
    }> = [];

    for (
      let offset = 0;
      offset < keys.length;
      offset += MAX_CONCURRENT_STATION_POLLS
    ) {
      const batch = keys.slice(offset, offset + MAX_CONCURRENT_STATION_POLLS);
      const outcomes = await Promise.all(
        batch.map(async (key) => {
          try {
            const result = await this.fetchAndCacheKey(key, timestamp);
            if (publishAsReady && result.delta) {
              this.notifyPollComplete([result.delta]);
              return { delta: null, hasError: result.hasError };
            }
            return result;
          } catch (error) {
            this.logger.error(`Error polling next trains for ${key}`, error);
            return { delta: null, hasError: true };
          }
        }),
      );
      results.push(...outcomes);
    }

    const deltas = results.flatMap((result) =>
      result.delta ? [result.delta] : [],
    );
    const anyError = results.some((result) => result.hasError);

    adjustInterval(anyError);

    if (deltas.length > 0) {
      this.notifyPollComplete(deltas);
    }
  }

  private async fetchAndCacheKey(
    key: string,
    timestamp: number,
  ): Promise<{ delta: StationDelta | null; hasError: boolean }> {
    // A token cannot be reused after unsubscribe deletes the key.
    const sequence = Symbol(key);
    this.pollSequences.set(key, sequence);
    const { lineCode, stationCode } = this.parseKey(key);
    const initialCached = this.cache.get(key);
    const outOfSchedule = !(await this.schedule.isOperating(
      lineCode,
      new Date(timestamp),
    ));
    const operationClosed = outOfSchedule
      ? false
      : await this.shouldCloseOperation(lineCode, initialCached, timestamp);
    const liveResult =
      operationClosed || outOfSchedule
        ? { success: true, trains: [], isApiError: false }
        : await this.fetchTrains(lineCode, stationCode);
    const { trains, isApiError } = liveResult;
    const scheduleResult =
      !operationClosed && !outOfSchedule && shouldFetchScheduledFallback(trains)
        ? await this.fetchScheduledServices(lineCode, stationCode)
        : { services: [], hasError: false };
    const scheduledServices = scheduledFallbackForSnapshot(
      trains,
      scheduleResult.services,
    );
    const hasError = isApiError || scheduleResult.hasError;
    const newHash = computeStationCacheHash(
      trains,
      hasError,
      operationClosed,
      outOfSchedule,
      scheduledServices,
    );

    const stationName = await this.resolveStationName(
      lineCode,
      stationCode,
      sequence,
    );

    if (this.pollSequences.get(key) !== sequence) {
      return { delta: null, hasError };
    }

    const cached = this.cache.get(key);

    const entry: StationCacheEntry = {
      lineCode,
      stationCode,
      stationName,
      trains,
      scheduledServices,
      hash: newHash,
      fetchedAt: timestamp,
      hasError,
      operationClosed,
      outOfSchedule,
    };
    this.cache.set(key, entry);

    const errorStateChanged = cached?.hasError !== hasError;
    const operationStateChanged = cached?.operationClosed !== operationClosed;
    const scheduleStateChanged = cached?.outOfSchedule !== outOfSchedule;
    if (
      !cached ||
      cached.hash !== newHash ||
      errorStateChanged ||
      operationStateChanged ||
      scheduleStateChanged
    ) {
      return {
        delta: {
          lineCode,
          stationCode,
          trains,
          scheduledServices,
          timestamp,
          hasError,
          operationClosed,
          outOfSchedule,
        },
        hasError,
      };
    }

    return { delta: null, hasError };
  }

  private async resolveStationName(
    lineCode: LineCode,
    stationCode: string,
    sequence: symbol,
  ): Promise<string> {
    const key = this.makeKey(lineCode, stationCode);
    const cachedName = this.stationNames.get(key);
    if (cachedName) {
      return cachedName;
    }

    const localName = getNextTrainStationName(lineCode, stationCode);
    if (!hasNextTrainIntegration(lineCode)) {
      return localName ?? stationCode;
    }

    try {
      const stationName = await this.externalRailProvider.getStationName(
        lineCode,
        stationCode,
      );
      if (stationName) {
        if (this.pollSequences.get(key) === sequence) {
          this.stationNames.set(key, stationName);
        }
        return stationName;
      }
    } catch {
      this.logger.warn(
        `Station metadata unavailable for ${key}; using local fallback`,
      );
    }

    return localName ?? stationCode;
  }

  private notifyPollComplete(deltas: StationDelta[]): void {
    this.logger.debug(
      `Broadcasting ${deltas.length} delta update${deltas.length === 1 ? '' : 's'}`,
    );
    for (const listener of this.pollCompleteListeners) {
      try {
        listener(deltas);
      } catch (error) {
        this.logger.error('Error in poll complete listener', error);
      }
    }
  }

  private async shouldCloseOperation(
    lineCode: LineCode,
    cached: StationCacheEntry | null | undefined,
    timestamp: number,
  ): Promise<boolean> {
    if (getHeadwayBucket(timestamp) !== 'off_hours') {
      return false;
    }

    if (!isHeadwayOffHoursSuppressionWindow(timestamp)) {
      return false;
    }

    if ((cached?.trains.length ?? 0) > 0) {
      return false;
    }

    const operationState = await this.getLineOperationState(
      lineCode,
      timestamp,
    );

    return operationState === 'nonOperating';
  }

  private async getLineOperationState(
    lineCode: LineCode,
    timestamp: number,
  ): Promise<OffHoursOperationState> {
    const cachedCheck = this.lineOperationChecks.get(lineCode);
    if (
      cachedCheck &&
      timestamp - cachedCheck.checkedAt < OFF_HOURS_STATUS_RECHECK_INTERVAL
    ) {
      return cachedCheck.state;
    }

    const lineNumber = getLineNumber(lineCode);
    if (lineNumber === null) {
      this.lineOperationChecks.set(lineCode, {
        checkedAt: timestamp,
        state: 'unknown',
      });
      return 'unknown';
    }

    try {
      const status = await this.railService.getLineStatus(lineNumber);
      const state =
        status === null
          ? 'unknown'
          : NON_OPERATING_STATUS_CODES.has(status.statusCode)
            ? 'nonOperating'
            : 'operating';

      this.lineOperationChecks.set(lineCode, {
        checkedAt: timestamp,
        state,
      });

      return state;
    } catch {
      this.lineOperationChecks.set(lineCode, {
        checkedAt: timestamp,
        state: 'unknown',
      });
      return 'unknown';
    }
  }
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
