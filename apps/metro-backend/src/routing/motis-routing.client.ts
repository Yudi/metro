import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { isAxiosError, type AxiosResponse } from 'axios';
import { firstValueFrom } from 'rxjs';
import type { RoutingRequest } from '@metro/shared/routing-contracts';
import {
  BACKUP_DISCOVERY_WINDOW_SECONDS,
  LOW_WALK_DISCOVERY_SECONDS,
  MAX_MOTIS_LEG_ALTERNATIVES,
  MAX_MOTIS_PRE_POST_TRANSIT_SECONDS,
  type MotisPrePostTransitSeconds,
} from './motis-routing.limits';

export {
  BACKUP_DISCOVERY_WINDOW_SECONDS,
  LOW_WALK_DISCOVERY_SECONDS,
  MAX_MOTIS_LEG_ALTERNATIVES,
  MAX_MOTIS_PRE_POST_TRANSIT_SECONDS,
} from './motis-routing.limits';

export interface MotisRoutingSearchOptions {
  maxPreTransitSeconds?: MotisPrePostTransitSeconds;
  maxPostTransitSeconds?: MotisPrePostTransitSeconds;
  timetableWindowSeconds?: typeof BACKUP_DISCOVERY_WINDOW_SECONDS;
}

const MOTIS_PLAN_PATH = '/api/v6/plan';
export const DEFAULT_MOTIS_REQUEST_TIMEOUT_MS = 180_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
export const INITIAL_TRANSFER_FLOOR_MINUTES = 0;

const LOCAL_RAIL_MOTIS_MODES = [
  'SUBWAY',
  'SUBURBAN',
  'REGIONAL_RAIL',
  'TRAM',
  'FUNICULAR',
] as const;

@Injectable()
export class MotisRoutingClient {
  constructor(
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}

  planTransit(
    request: RoutingRequest,
    minimumTransferMinutes = INITIAL_TRANSFER_FLOOR_MINUTES,
    numLegAlternatives = request.modes.includes('BUS')
      ? MAX_MOTIS_LEG_ALTERNATIVES
      : 0,
    additionalTransferMinutes = 0,
    searchOptions: MotisRoutingSearchOptions = {},
    signal?: AbortSignal,
  ): Promise<unknown> {
    const transitModes = new Set<string>();
    for (const mode of request.modes) {
      if (mode === 'BUS') transitModes.add('BUS');
      if (mode === 'RAIL') {
        for (const railMode of LOCAL_RAIL_MOTIS_MODES) {
          transitModes.add(railMode);
        }
      }
    }

    return this.requestPlan(request, {
      transitModes: [...transitModes].join(','),
      directModes: '',
      minimumTransferMinutes,
      numLegAlternatives,
      additionalTransferMinutes,
      maxPreTransitSeconds: resolvePrePostTransitSeconds(
        searchOptions.maxPreTransitSeconds,
      ),
      maxPostTransitSeconds: resolvePrePostTransitSeconds(
        searchOptions.maxPostTransitSeconds,
      ),
      timetableWindowSeconds: resolveTimetableWindowSeconds(
        searchOptions.timetableWindowSeconds,
      ),
    }, signal);
  }

  planDirectWalk(request: RoutingRequest, signal?: AbortSignal): Promise<unknown> {
    return this.requestPlan(request, {
      transitModes: '',
      directModes: 'WALK',
      minimumTransferMinutes: INITIAL_TRANSFER_FLOOR_MINUTES,
      numLegAlternatives: 0,
      additionalTransferMinutes: 0,
      maxPreTransitSeconds: MAX_MOTIS_PRE_POST_TRANSIT_SECONDS,
      maxPostTransitSeconds: MAX_MOTIS_PRE_POST_TRANSIT_SECONDS,
    }, signal);
  }

  private async requestPlan(
    request: RoutingRequest,
    options: {
      transitModes: string;
      directModes: string;
      minimumTransferMinutes: number;
      numLegAlternatives: number;
      additionalTransferMinutes: number;
      maxPreTransitSeconds: number;
      maxPostTransitSeconds: number;
      timetableWindowSeconds?: number;
    },
    signal?: AbortSignal,
  ): Promise<unknown> {
    signal?.throwIfAborted();
    const params = {
      fromPlace: `${request.origin.latitude},${request.origin.longitude}`,
      toPlace: `${request.destination.latitude},${request.destination.longitude}`,
      time: ceilApiTimeToMinute(request.departureTime ?? new Date().toISOString()),
      arriveBy: 'false',
      timetableView: options.timetableWindowSeconds === undefined ? 'false' : 'true',
      transitModes: options.transitModes,
      preTransitModes: 'WALK',
      postTransitModes: 'WALK',
      directModes: options.directModes,
      maxTransfers: '5',
      minTransferTime: String(options.minimumTransferMinutes),
      maxPreTransitTime: String(options.maxPreTransitSeconds),
      maxPostTransitTime: String(options.maxPostTransitSeconds),
      maxDirectTime: '1800',
      pedestrianProfile: 'FOOT',
      realtimeMode: 'REALTIME',
      detailedLegs: 'true',
      detailedTransfers: 'true',
      useRoutedTransfers: 'true',
      joinInterlinedLegs: 'true',
      numLegAlternatives: String(options.numLegAlternatives),
      ...(options.timetableWindowSeconds !== undefined
        ? {
            searchWindow: String(options.timetableWindowSeconds),
            numItineraries: '0',
            // PONG can retain a later latest-departure match outside this
            // interval even with numItineraries=0. RAPTOR searches the bounded
            // departure interval used to discover practical backup services.
            algorithm: 'RAPTOR',
          }
        : {}),
      ...(options.additionalTransferMinutes > 0
        ? { additionalTransferTime: String(options.additionalTransferMinutes) }
        : {}),
      language: 'pt-BR',
    };

    try {
      const response = await firstValueFrom(
        this.http.get<unknown>(MOTIS_PLAN_PATH, {
          baseURL: this.config.get<string>('MOTIS_URL') ?? 'http://127.0.0.1:8080',
          params,
          signal,
          timeout: Number(
            this.config.get<number | string>('MOTIS_REQUEST_TIMEOUT_MS') ?? DEFAULT_MOTIS_REQUEST_TIMEOUT_MS,
          ),
          // The Node adapter bounds decompressed bytes before JSON parsing.
          maxContentLength: MAX_RESPONSE_BYTES,
          maxBodyLength: MAX_RESPONSE_BYTES,
          maxRedirects: 0,
          responseType: 'json',
          headers: { Accept: 'application/json' },
          validateStatus: (status) => status === 200,
        }),
      );

      assertResponseWithinLimit(response);
      return response.data;
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      if (isResponseTooLarge(error)) throw new MotisResponseTooLargeError();
      throw new MotisUnavailableError();
    }
  }
}

function resolvePrePostTransitSeconds(
  value: MotisPrePostTransitSeconds | undefined,
): number {
  const resolved = value ?? MAX_MOTIS_PRE_POST_TRANSIT_SECONDS;
  if (
    resolved !== MAX_MOTIS_PRE_POST_TRANSIT_SECONDS &&
    resolved !== LOW_WALK_DISCOVERY_SECONDS
  ) {
    throw new MotisUnavailableError();
  }
  return resolved;
}

function resolveTimetableWindowSeconds(
  value: typeof BACKUP_DISCOVERY_WINDOW_SECONDS | undefined,
): number | undefined {
  if (value !== undefined && value !== BACKUP_DISCOVERY_WINDOW_SECONDS) {
    throw new MotisUnavailableError();
  }
  return value;
}

function ceilApiTimeToMinute(value: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) throw new MotisUnavailableError();
  // MOTIS truncates seconds, so asking for the next minute avoids past departures.
  if (timestamp % 60_000 === 0) return value;
  return new Date(Math.ceil(timestamp / 60_000) * 60_000).toISOString();
}

export class MotisUnavailableError extends Error {
  constructor() {
    super('Journey planning is temporarily unavailable.');
    this.name = 'MotisUnavailableError';
  }
}

export class MotisResponseTooLargeError extends Error {
  constructor() {
    super('The routing response exceeded the configured size limit.');
    this.name = 'MotisResponseTooLargeError';
  }
}

function assertResponseWithinLimit(response: AxiosResponse<unknown>): void {
  const contentLengthHeader = response.headers['content-length'];
  const contentLength = Number(contentLengthHeader);
  if (
    Number.isFinite(contentLength) &&
    contentLength > MAX_RESPONSE_BYTES
  ) {
    throw new MotisResponseTooLargeError();
  }
}

function isResponseTooLarge(error: unknown): boolean {
  if (error instanceof MotisResponseTooLargeError) return true;
  return isAxiosError(error) &&
    error.code === 'ERR_BAD_RESPONSE' &&
    /maxContentLength/i.test(error.message);
}
