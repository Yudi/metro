import { of, throwError } from 'rxjs';
import { AxiosError } from 'axios';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import type { RoutingRequest } from '@metro/shared/routing-contracts';
import {
  BACKUP_DISCOVERY_WINDOW_SECONDS,
  LOW_WALK_DISCOVERY_SECONDS,
  MotisResponseTooLargeError,
  MotisRoutingClient,
  MotisUnavailableError,
} from './motis-routing.client';
import type { MotisPrePostTransitSeconds } from './motis-routing.limits';
import { createServer } from 'node:http';
import { gzipSync } from 'node:zlib';

const request: RoutingRequest = {
  origin: { latitude: -23.55, longitude: -46.63, label: 'Sé' },
  destination: { latitude: -23.56, longitude: -46.65, label: 'Paulista' },
  departureTime: '2026-10-16T09:00:00-03:00',
  modes: ['BUS', 'RAIL'],
  preference: 'EARLIEST_ARRIVAL',
};

describe('MotisRoutingClient', () => {
  it('bounds decompressed bytes even when the HTTP content length is small', async () => {
    const compressed = gzipSync(JSON.stringify({ value: 'x'.repeat(8 * 1024 * 1024) }));
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Length': compressed.length });
      response.end(compressed);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
      const client = new MotisRoutingClient(new HttpService(), new ConfigService({
        MOTIS_URL: 'http://127.0.0.1:' + address.port,
      }));
      await expect(client.planTransit(request)).rejects.toBeInstanceOf(MotisResponseTooLargeError);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('disconnects a pending upstream HTTP request when the caller aborts', async () => {
    let onRequest!: () => void;
    let onDisconnect!: () => void;
    const received = new Promise<void>((resolve) => { onRequest = resolve; });
    const disconnected = new Promise<void>((resolve) => { onDisconnect = resolve; });
    const server = createServer((_request, response) => {
      response.on('close', onDisconnect);
      onRequest();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP listener');
    const controller = new AbortController();
    try {
      const client = new MotisRoutingClient(new HttpService(), new ConfigService({
        MOTIS_URL: `http://127.0.0.1:${address.port}`,
      }));
      const result = client.planTransit(request, 0, 0, 0, undefined, controller.signal);
      await received;
      controller.abort();
      await expect(result).rejects.toBe(controller.signal.reason);
      await disconnected;
    } finally {
      controller.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  function clientWith(get: jest.Mock) {
    return new MotisRoutingClient(
      { get } as unknown as HttpService,
      {
        get: (key: string) => key === 'MOTIS_URL' ? 'http://127.0.0.1:8080' : undefined,
      } as unknown as ConfigService,
    );
  }

  it('uses connection search without direct modes so a faster walk cannot prune transit options', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);

    await client.planTransit(request);

    expect(get).toHaveBeenCalledTimes(1);
    expect(get.mock.calls[0]?.[0]).toBe('/api/v6/plan');
    expect(get.mock.calls[0]?.[1]).toMatchObject({
      baseURL: 'http://127.0.0.1:8080',
      timeout: 180_000,
      maxRedirects: 0,
      params: {
        fromPlace: '-23.55,-46.63',
        toPlace: '-23.56,-46.65',
        time: request.departureTime,
        timetableView: 'false',
        transitModes: 'BUS,SUBWAY,SUBURBAN,REGIONAL_RAIL,TRAM,FUNICULAR',
        directModes: '',
        preTransitModes: 'WALK',
        postTransitModes: 'WALK',
        useRoutedTransfers: 'true',
        minTransferTime: '0',
        maxPreTransitTime: '900',
        maxPostTransitTime: '900',
        joinInterlinedLegs: 'true',
        numLegAlternatives: '24',
        realtimeMode: 'REALTIME',
      },
    });
    expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty('searchWindow');
    expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty('numItineraries');
    expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty('maxItineraries');
    expect(get.mock.calls[0]?.[1]?.params).not.toHaveProperty('algorithm');
  });

  it('requests direct walking with transit disabled', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);

    await client.planDirectWalk(request);

    expect(get.mock.calls[0]?.[1]).toMatchObject({
      params: {
        transitModes: '',
        directModes: 'WALK',
        minTransferTime: '0',
        numLegAlternatives: '0',
        time: request.departureTime,
      },
    });
  });

  it('uses the configured timeout for transit and walking on slower storage', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = new MotisRoutingClient(
      { get } as unknown as HttpService,
      new ConfigService({ MOTIS_REQUEST_TIMEOUT_MS: '60000' }),
    );

    await client.planTransit(request);
    await client.planDirectWalk(request);

    expect(get.mock.calls.map((call) => call[1].timeout)).toEqual([60_000, 60_000]);
  });

  it('rounds off-minute requests up for both calls while leaving exact-minute inputs unchanged', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);
    const offMinuteRequest: RoutingRequest = {
      ...request,
      departureTime: '2026-10-16T09:00:24.155-03:00',
    };

    await client.planTransit(offMinuteRequest);
    await client.planDirectWalk(offMinuteRequest);

    expect(get.mock.calls.map((call) => call[1]?.params?.time)).toEqual([
      '2026-10-16T12:01:00.000Z',
      '2026-10-16T12:01:00.000Z',
    ]);
    expect(request.departureTime).toBe('2026-10-16T09:00:00-03:00');
  });

  it('raises only the transit global transfer floor for a bounded retry', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);

    await client.planTransit(request, 8);

    expect(get.mock.calls[0]?.[1]?.params).toMatchObject({
      transitModes: 'BUS,SUBWAY,SUBURBAN,REGIONAL_RAIL,TRAM,FUNICULAR',
      directModes: '',
      minTransferTime: '8',
    });
  });

  it('adds the reserved boarding margin separately from the minimum transfer time', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);

    await client.planTransit(request, 0, 0, 2);

    expect(get.mock.calls[0]?.[1]?.params).toMatchObject({
      minTransferTime: '0',
      additionalTransferTime: '2',
      numLegAlternatives: '0',
    });
  });

  it('supports only the server-owned low-walk discovery bounds', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);

    await client.planTransit(request, 0, 0, 0, {
      maxPreTransitSeconds: LOW_WALK_DISCOVERY_SECONDS,
      maxPostTransitSeconds: LOW_WALK_DISCOVERY_SECONDS,
    });

    expect(get.mock.calls[0]?.[1]?.params).toMatchObject({
      maxPreTransitTime: '300',
      maxPostTransitTime: '300',
      maxTransfers: '5',
    });

    expect(() => client.planTransit(request, 0, 0, 0, {
      maxPreTransitSeconds: 1_200 as MotisPrePostTransitSeconds,
    })).toThrow(MotisUnavailableError);
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('uses RAPTOR for a bounded backup window without itinerary-count extension', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);

    await client.planTransit(request, 0, 0, 0, {
      timetableWindowSeconds: BACKUP_DISCOVERY_WINDOW_SECONDS,
    });

    const params = get.mock.calls[0]?.[1]?.params;
    expect(params).toMatchObject({
      timetableView: 'true',
      searchWindow: '1800',
      numItineraries: '0',
      algorithm: 'RAPTOR',
      maxPreTransitTime: '900',
      maxPostTransitTime: '900',
      maxTransfers: '5',
      numLegAlternatives: '0',
    });
    expect(params).not.toHaveProperty('maxItineraries');
    expect(params).not.toHaveProperty('extendEarlier');
    expect(params).not.toHaveProperty('extendLater');
  });

  it('rejects arbitrary timetable-window values before making an upstream request', () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);

    expect(() => client.planTransit(request, 0, 0, 0, {
      timetableWindowSeconds: 3_600 as typeof BACKUP_DISCOVERY_WINDOW_SECONDS,
    })).toThrow(MotisUnavailableError);
    expect(get).not.toHaveBeenCalled();
  });

  it('requests bounded leg alternatives only when bus routing is enabled', async () => {
    const get = jest.fn().mockReturnValue(of({ data: {}, headers: {} }));
    const client = clientWith(get);

    await client.planTransit({ ...request, modes: ['RAIL'] });

    expect(get.mock.calls[0]?.[1]?.params).toMatchObject({
      transitModes: 'SUBWAY,SUBURBAN,REGIONAL_RAIL,TRAM,FUNICULAR',
      numLegAlternatives: '0',
    });
  });

  it('turns upstream errors into a safe internal error without exposing details', async () => {
    const get = jest.fn().mockReturnValue(
      throwError(() => new Error('private upstream response')),
    );
    const client = clientWith(get);

    await expect(client.planTransit(request)).rejects.toMatchObject({
      name: 'MotisUnavailableError',
      message: 'Journey planning is temporarily unavailable.',
    });
  });

  it('reports the configured response-size limit separately from upstream failures', async () => {
    const get = jest.fn().mockReturnValue(of({
      data: {},
      headers: { 'content-length': String(8 * 1024 * 1024 + 1) },
    }));
    const client = clientWith(get);

    await expect(client.planTransit(request)).rejects.toBeInstanceOf(
      MotisResponseTooLargeError,
    );
  });

  it('recognizes only Axios maxContentLength errors as oversized responses', async () => {
    const oversized = new AxiosError(
      'maxContentLength size of 8388608 exceeded',
      'ERR_BAD_RESPONSE',
    );
    const get = jest.fn().mockReturnValue(throwError(() => oversized));
    const client = clientWith(get);

    await expect(client.planTransit(request)).rejects.toBeInstanceOf(
      MotisResponseTooLargeError,
    );

    const transportError = new AxiosError(
      'connection lost before response',
      'ERR_NETWORK',
    );
    get.mockReturnValueOnce(throwError(() => transportError));
    await expect(client.planTransit(request)).rejects.toBeInstanceOf(
      MotisUnavailableError,
    );
  });
});
