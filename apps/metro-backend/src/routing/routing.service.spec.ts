import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import type {
  RoutingRequest,
  RoutingItinerary,
  RoutingTransferRule,
} from '@metro/shared/routing-contracts';
import { InvalidTransferRulesError, MotisTransferRulesLoader } from './motis-transfer-rules.loader';
import {
  MotisResponseTooLargeError,
  MotisUnavailableError,
  MotisRoutingClient,
  type MotisRoutingSearchOptions,
} from './motis-routing.client';
import { RoutingService } from './routing.service';
import { JourneyPreference, type JourneyPlanInput } from './routing.graphql';
import { validateMotisRoutingTransfers } from './motis-transfer-validation';
import { ROUTING_LIVE_ENRICHER } from './routing-live.port';
import { RoutingRefreshService } from './routing-refresh.service';

const EMPTY_PLAN = { itineraries: [], direct: [] };
const DIRECT_WALK_UNAVAILABLE_WARNING =
  'A opção de rota direta a pé está temporariamente indisponível; os resultados de ônibus e trem foram mantidos.';

type TransitCall = [RoutingRequest, number?, number?, number?, MotisRoutingSearchOptions?, AbortSignal?];

function mainSearchCalls(calls: readonly TransitCall[]) {
  return calls.filter((call) => call[4]?.maxPreTransitSeconds !== 300);
}

function serviceWith(
  rules: readonly RoutingTransferRule[] | undefined,
  response: unknown,
  directResponse: unknown = EMPTY_PLAN,
  estimatedFeedTags?: string,
  timeoutMs?: number,
) {
  const planTransit = jest
    .fn<Promise<unknown>, TransitCall>()
    .mockImplementation((_request, _minimum, _alternatives, boarding, options) => {
      if (options?.maxPreTransitSeconds === 300) return Promise.resolve(EMPTY_PLAN);
      return Promise.resolve(boarding ? withBoardingReservation(response) : response);
    });
  const planDirectWalk = jest
    .fn<Promise<unknown>, [RoutingRequest]>()
    .mockResolvedValue(directResponse);
  const load = jest
    .fn<Promise<readonly RoutingTransferRule[] | undefined>, []>()
    .mockResolvedValue(rules);
  const service = new RoutingService(
    { planTransit, planDirectWalk } as never,
    new ConfigService({ ROUTING_ENABLED: true, MOTIS_ESTIMATED_FEED_TAGS: estimatedFeedTags, MOTIS_REQUEST_TIMEOUT_MS: timeoutMs }),
    { load } as never,
  );
  return { service, planTransit, planDirectWalk, load };
}

function makeRequest(departureTime: string): JourneyPlanInput {
  return {
    origin: { latitude: -23.55, longitude: -46.63, label: 'Sé' },
    destination: { latitude: -23.56, longitude: -46.65, label: 'Paulista' },
    departureTime,
    modes: ['BUS', 'RAIL'],
    preference: JourneyPreference.EARLIEST_ARRIVAL,
  };
}

function motisPlan(start: number, railStart = 900, railEnd = 1200) {
  const time = (offsetSeconds: number) =>
    new Date(start + offsetSeconds * 1000).toISOString();
  const place = (name: string, stopId: string) => ({
    name,
    stopId,
    parentId: 'preferred_parent',
    stopCode: stopId,
    lat: -23.55,
    lon: -46.63,
  });
  const leg = (
    mode: 'BUS' | 'WALK' | 'SUBURBAN',
    from: ReturnType<typeof place>,
    to: ReturnType<typeof place>,
    startOffset: number,
    endOffset: number,
    overrides: Record<string, unknown> = {},
  ) => ({
    mode,
    from,
    to,
    startTime: time(startOffset),
    endTime: time(endOffset),
    scheduledStartTime: time(startOffset),
    scheduledEndTime: time(endOffset),
    duration: endOffset - startOffset,
    realTime: false,
    scheduled: true,
    tripId: `${mode.toLowerCase()}_trip_1`,
    routeId: `${mode.toLowerCase()}_route_1`,
    intermediateStops: [],
    legGeometry: { points: 'encoded', precision: 6 },
    steps: [],
    ...overrides,
  });

  const makeItinerary = (id: string, transitStart: number, end: number) => {
    const walkEnd = Math.min(780, transitStart);
    return {
      id,
      startTime: time(0),
      endTime: time(end),
      duration: end,
      transfers: 1,
      legs: [
        leg(
          'BUS',
          place('Ponto de ônibus A', 'sptrans_stop_a'),
          place('Ponto de ônibus B', 'sptrans_stop_b'),
          0,
          600,
        ),
        leg(
          'WALK',
          place('Ponto de ônibus B', 'sptrans_stop_b'),
          place('Estação C', 'preferred_station_c'),
          600,
          walkEnd,
          { distance: 180, tripId: undefined, routeId: undefined },
        ),
        leg(
          'SUBURBAN',
          place('Estação C', 'preferred_station_c'),
          place('Estação D', 'preferred_station_d'),
          transitStart,
          end,
          { routeShortName: 'Linha 1', tripId: 'preferred_trip_1' },
        ),
      ],
    };
  };

  return {
    itineraries: [
      makeItinerary(`opaque-journey-id-${railStart}-${railEnd}`, railStart, railEnd),
    ],
    direct: [],
  };
}

function directWalkPlan(start: number, durationSeconds = 900) {
  const place = (name: string, lat: number, lon: number) => ({
    name,
    lat,
    lon,
  });
  const startTime = new Date(start).toISOString();
  const endTime = new Date(start + durationSeconds * 1000).toISOString();
  return {
    itineraries: [],
    direct: [
      {
        id: 'direct-walk-itinerary',
        startTime,
        endTime,
        duration: durationSeconds,
        transfers: 0,
        legs: [
          {
            mode: 'WALK',
            from: place('Sé', -23.55, -46.63),
            to: place('Paulista', -23.56, -46.65),
            startTime,
            endTime,
            scheduledStartTime: startTime,
            scheduledEndTime: endTime,
            duration: durationSeconds,
            distance: 1_100,
            realTime: false,
            scheduled: true,
            intermediateStops: [],
            legGeometry: { points: 'walk-encoded', precision: 6 },
            steps: [],
          },
        ],
      },
    ],
  };
}

function twoBusPlan(start: number, alternativeLeg: 'FIRST' | 'SECOND') {
  const response = motisPlan(start);
  const [first, walk, second] = response.itineraries[0].legs;
  first.routeId = 'sptrans_first';
  first.tripId = 'sptrans_first_trip';
  second.mode = 'BUS';
  second.routeId = 'sptrans_second';
  second.tripId = 'sptrans_second_trip';
  const geometry = { points: '_p~iF~ps|U_ulLnnqC_mqNvxq`@', precision: 5 };
  first.legGeometry = geometry;
  second.legGeometry = geometry;

  const endpointWalk = (place: typeof first.from, time: string) => ({
    ...walk,
    from: place,
    to: place,
    startTime: time,
    endTime: time,
    scheduledStartTime: time,
    scheduledEndTime: time,
    duration: 0,
    distance: 0,
  });
  if (alternativeLeg === 'FIRST') {
    Object.assign(first, {
      alternatives: [[
        endpointWalk(first.from, first.startTime),
        { ...first, routeId: 'sptrans_first_alternative', tripId: 'sptrans_first_alternative_trip' },
        walk,
      ]],
    });
  } else {
    Object.assign(second, {
      alternatives: [[
        walk,
        { ...second, routeId: 'sptrans_second_alternative', tripId: 'sptrans_second_alternative_trip' },
        endpointWalk(second.to, second.endTime),
      ]],
    });
  }
  return response;
}

function withBoardingReservation<T>(response: T): T {
  const padded = JSON.parse(JSON.stringify(response)) as T;
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (typeof value !== 'object' || value === null) return;
    const leg = value as Record<string, unknown>;
    if (leg['mode'] === 'WALK' && typeof leg['duration'] === 'number' && leg['duration'] > 0) {
      leg['duration'] += 120;
      for (const key of ['endTime', 'scheduledEndTime']) {
        leg[key] = new Date(Date.parse(String(leg[key])) + 120_000).toISOString();
      }
    }
    Object.values(value).forEach(visit);
  };
  visit(padded);
  return padded;
}

describe('RoutingService transfer-rule enforcement', () => {
  it('returns unavailable without requesting a refresh or contacting MOTIS when disabled', async () => {
    const planTransit = jest.fn();
    const planDirectWalk = jest.fn();
    const load = jest.fn();
    const requestIfNeeded = jest.fn();
    const service = new RoutingService(
      { planTransit, planDirectWalk } as never,
      new ConfigService({ ROUTING_ENABLED: false }),
      { load } as never,
      undefined,
      { requestIfNeeded } as never,
    );

    expect(service.enabled).toBe(false);
    await expect(service.plan(makeRequest(new Date().toISOString())))
      .resolves.toMatchObject({ status: 'UNAVAILABLE', itineraries: [] });
    expect(requestIfNeeded).not.toHaveBeenCalled();
    expect(load).not.toHaveBeenCalled();
    expect(planTransit).not.toHaveBeenCalled();
    expect(planDirectWalk).not.toHaveBeenCalled();
  });

  it('injects the live enrichment port without coupling static planning to its integrations', async () => {
    const departure = Date.now() + 60_000;
    const mocks = serviceWith([], motisPlan(departure));
    const enrich = jest.fn(async (itineraries: RoutingItinerary[]) => itineraries);
    const requestIfNeeded = jest.fn(() => new Promise<void>(() => undefined));
    const module = await Test.createTestingModule({ providers: [
      RoutingService,
      { provide: ConfigService, useValue: new ConfigService({ ROUTING_ENABLED: true }) },
      { provide: MotisRoutingClient, useValue: { planTransit: mocks.planTransit, planDirectWalk: mocks.planDirectWalk } },
      { provide: MotisTransferRulesLoader, useValue: { load: mocks.load } },
      { provide: ROUTING_LIVE_ENRICHER, useValue: { enrich } },
      { provide: RoutingRefreshService, useValue: { requestIfNeeded } },
    ] }).compile();
    try {
      const plan = await module.get(RoutingService).plan(makeRequest(new Date(departure).toISOString()));
      expect(plan.status).toBe('OK');
      expect(enrich).toHaveBeenCalledTimes(1);
      // An unresolved refresh check cannot hold up a successful journey search.
      expect(requestIfNeeded).toHaveBeenCalledTimes(1);
      await expect(module.get(RoutingService).plan({ ...makeRequest(new Date(departure).toISOString()), modes: [] })).rejects.toThrow();
      expect(requestIfNeeded).toHaveBeenCalledTimes(1);
    } finally { await module.close(); }
  });

  const start = Date.now() + 10 * 60_000;
  const request = makeRequest(new Date(start).toISOString());

  it('discards a search spanning a graph switch even with identical rules', async () => {
    const { service, load } = serviceWith([], motisPlan(start));
    load.mockResolvedValueOnce([]);
    expect((await service.plan(request)).status).toBe('UNAVAILABLE');
    expect((await service.plan(request)).status).toBe('OK');
  });

  it('bounds simultaneous plans and releases slots after completion', async () => {
    const { service, planTransit } = serviceWith(undefined, motisPlan(start));
    const pending = Array.from({ length: 4 }, () => service.plan(request));
    expect((await service.plan(request)).status).toBe('UNAVAILABLE');
    expect((await Promise.all(pending)).every((plan) => plan.status === 'OK')).toBe(true);
    expect(planTransit).toHaveBeenCalledTimes(12);
    expect((await service.plan(request)).status).toBe('OK');
  });

  it('starts both discovery searches before a slow direct walk finishes', async () => {
    const { service, planDirectWalk, planTransit } = serviceWith(undefined, motisPlan(start));
    let finishWalk!: (value: unknown) => void;
    planDirectWalk.mockReturnValue(new Promise((resolve) => { finishWalk = resolve; }));
    const pending = service.plan(request);
    await new Promise((resolve) => setImmediate(resolve));
    expect(planTransit).toHaveBeenCalledTimes(3);
    finishWalk(directWalkPlan(start));
    expect((await pending).itineraries).toHaveLength(2);
  });

  it('keeps a later reachable departure when the first expires during a NOW search', async () => {
    const early = motisPlan(start);
    const later = motisPlan(start + 300_000);
    later.itineraries[0].id = 'later';
    early.itineraries.push(...later.itineraries);
    const clock = jest.spyOn(Date, 'now').mockReturnValue(start - 1_000);
    try {
      const { service } = serviceWith(undefined, early);
      const pending = service.plan({ ...request, departureTime: undefined });
      clock.mockReturnValue(start + 1_000);
      expect((await pending).itineraries[0].startTime).toBe(later.itineraries[0].startTime);
      expect((await service.plan(request)).itineraries[0].startTime).toBe(request.departureTime);
    } finally {
      clock.mockRestore();
    }
  });

  it('does not start any work for a disconnected caller', async () => {
    const { service, planTransit, load } = serviceWith(undefined, motisPlan(start));
    const controller = new AbortController();
    controller.abort();

    expect((await service.plan(request, controller.signal)).status).toBe('UNAVAILABLE');
    expect(load).not.toHaveBeenCalled();
    expect(planTransit).not.toHaveBeenCalled();
  });

  it('cancels the primary upstream request without launching discovery searches', async () => {
    const { service, planTransit } = serviceWith(undefined, motisPlan(start));
    let started!: () => void;
    const upstreamStarted = new Promise<void>((resolve) => { started = resolve; });
    planTransit.mockImplementation((_request, _minimum, _alternatives, _boarding, _options, signal) =>
      new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        started();
      }),
    );
    const controller = new AbortController();
    const result = service.plan(request, controller.signal);
    await upstreamStarted;
    controller.abort();

    expect((await result).status).toBe('UNAVAILABLE');
    expect(planTransit).toHaveBeenCalledTimes(1);
  });

  it('cuts off optional searches without aborting the primary or live context', async () => {
    jest.useFakeTimers();
    try {
      const { service, planTransit } = serviceWith(undefined, motisPlan(start));
      let primarySignal: AbortSignal | undefined;
      planTransit.mockImplementation((_request, _minimum, _count, _boarding, options, signal) => {
        if (!options) {
          primarySignal = signal;
          return Promise.resolve(motisPlan(start));
        }
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            expect(primarySignal?.aborted).toBe(false);
            reject(signal.reason);
          });
        });
      });
      const pending = service.plan(request);
      await jest.advanceTimersByTimeAsync(9_999);
      expect(planTransit.mock.calls[1][5]?.aborted).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const result = await pending;
      expect(result.status).toBe('OK');
      expect(result.warnings).toContain('Não foi possível buscar todas as opções com menos caminhada.');
    } finally {
      jest.useRealTimers();
    }
  });

  it('bounds the whole search and retains valid primaries when discovery exhausts its budget', async () => {
    jest.useFakeTimers();
    try {
      const { service, planTransit } = serviceWith(undefined, motisPlan(start), EMPTY_PLAN, undefined, 1_000);
      planTransit.mockResolvedValueOnce(motisPlan(start)).mockImplementation(
        (_request, _minimum, _alternatives, _boarding, _options, signal) =>
          new Promise((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
          }),
      );
      const result = service.plan(request);
      await jest.advanceTimersByTimeAsync(1_000);
      const plan = await result;

      expect(plan.status).toBe('OK');
      expect(plan.itineraries).toHaveLength(1);
      expect(plan.warnings).toContain('Não foi possível buscar todas as alternativas de transporte.');
      expect(planTransit).toHaveBeenCalledTimes(3);
      expect(planTransit.mock.calls[2][5]?.aborted).toBe(true);
      expect(planTransit.mock.calls[1][5]?.aborted).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('discovers a later valid train when the rail-only primary is cancelled', async () => {
    const primary = motisPlan(start);
    Object.assign(primary.itineraries[0].legs[0], { mode: 'SUBWAY', cancelled: true });
    const backup = withBoardingReservation(motisPlan(start + 600_000));
    Object.assign(backup.itineraries[0].legs[0], { mode: 'SUBWAY', routeId: 'preferred_backup' });
    const { service, planTransit } = serviceWith(undefined, primary);
    planTransit.mockResolvedValueOnce(primary).mockResolvedValueOnce(backup);

    const result = await service.plan({ ...request, modes: ['RAIL'] });

    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0].legs[0].routeId).toBe('preferred_backup');
    expect(planTransit.mock.calls[1][4]).toEqual({ timetableWindowSeconds: 1800 });
    expect(planTransit.mock.calls[2][4]?.maxPreTransitSeconds).toBe(300);
    expect(result.itineraries[0].legs.every((leg) => leg.mode !== 'BUS')).toBe(true);
  });
  const rule: RoutingTransferRule = {
    fromStopId: 'sptrans_stop_b',
    toStopId: 'preferred_station_c',
    type: 'MINIMUM_TIME',
    minimumSeconds: 480,
  };

  it('marks ARTESP schedules estimated when no feed override is configured', async () => {
    const response = motisPlan(start);
    const busLeg = response.itineraries[0]?.legs[0];
    if (!busLeg) throw new Error('test fixture needs a bus leg');
    busLeg.tripId = 'artesp_trip_1';
    busLeg.routeId = 'artesp_route_1';

    const { service } = serviceWith(undefined, response);
    const result = await service.plan(request);

    expect(result.status).toBe('OK');
    expect(result.itineraries[0]?.legs[0]).toMatchObject({
      tripId: 'artesp_trip_1',
      routeId: 'artesp_route_1',
      estimatedTimetable: true,
    });
  });

  it('preserves candidates beyond the initial display limit for later preference changes', async () => {
    const response = motisPlan(start);
    response.itineraries = Array.from({ length: 9 }, (_, index) => {
      const candidate = motisPlan(start, 900 + index * 60, 1200 + index * 60).itineraries[0];
      if (!candidate) throw new Error('test fixture needs an itinerary');
      const walk = candidate.legs.find((leg) => leg.mode === 'WALK');
      if (!walk) throw new Error('test fixture needs a walk');
      Object.assign(walk, { distance: index === 8 ? 10 : 180 });
      // These are genuinely different lines, not later departures of one path.
      candidate.legs[0].routeId = `sptrans_route_${index}`;
      return candidate;
    });
    const { service } = serviceWith(undefined, response);

    const result = await service.plan(request);

    expect(result.itineraries).toHaveLength(5);
    expect(result.itineraries[4]?.walkingDistance).toBe(10);
  });

  it('deduplicates later departures only after checking transfer feasibility', async () => {
    const first = motisPlan(start, 660, 960);
    first.itineraries.push(
      ...motisPlan(start, 900, 1200).itineraries,
      ...motisPlan(start, 1200, 1500).itineraries,
    );
    const { service, planTransit } = serviceWith(undefined, first);
    planTransit.mockResolvedValueOnce(first).mockResolvedValueOnce(withBoardingReservation(first));

    const result = await service.plan(request);

    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0]?.legs[2]?.startTime).toBe(
      new Date(start + 900_000).toISOString(),
    );
  });

  it('retries once with the largest source minimum and returns the later feasible option', async () => {
    const { service, planTransit, planDirectWalk } = serviceWith(
      [rule],
      motisPlan(start),
    );
    planTransit
      .mockResolvedValueOnce(motisPlan(start))
      .mockResolvedValueOnce(motisPlan(start, 1200, 1500));

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls)).toHaveLength(2);
    expect(planDirectWalk).toHaveBeenCalledTimes(1);
    expect(mainSearchCalls(planTransit.mock.calls).map((call) => call[1])).toEqual([0, 8]);
    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0]?.legs[2]?.startTime).toBe(
      new Date(start + 1_200_000).toISOString(),
    );
  });

  it('preserves distinct transfer paths when merging a bounded retry', async () => {
    const original = motisPlan(start);
    original.itineraries.push(...motisPlan(start, 660, 960).itineraries);
    const retry = motisPlan(start);
    retry.itineraries[0].legs[1].legGeometry = { points: 'different-access-path', precision: 6 };
    const { service, planTransit } = serviceWith(undefined, original);
    planTransit.mockResolvedValueOnce(original).mockResolvedValueOnce(withBoardingReservation(retry));

    const result = await service.plan(request);

    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(2);
    expect(new Set(result.itineraries.map((option) => option.id)).size).toBe(2);
    expect(result.itineraries.map((option) => option.legs[1].geometry?.points)).toEqual([
      'encoded', 'different-access-path',
    ]);
  });

  it.each([
    { name: 'forbidden', constraint: { type: 'FORBIDDEN' } as const, laterChoices: 0 },
    { name: 'minimum-time', constraint: { type: 'MINIMUM_TIME', minimumSeconds: 600 } as const, laterChoices: 0 },
    { name: 'allowed', constraint: { type: 'ALLOWED' } as const, laterChoices: 1 },
  ])('keeps retry-merged bus choices compatible with $name rules', async ({ constraint, laterChoices }) => {
    const pairRule: RoutingTransferRule = {
      fromStopId: rule.fromStopId,
      toStopId: rule.toStopId,
      fromRouteId: 'sptrans_first_alternative',
      toRouteId: 'sptrans_second_alternative',
      ...constraint,
    };
    const initial = twoBusPlan(start, 'FIRST');
    // The unrelated short connection triggers the bounded transfer-time retry.
    initial.itineraries.push(...motisPlan(start, 660, 960).itineraries);
    const { service, planTransit } = serviceWith([pairRule], initial);
    planTransit
      .mockResolvedValueOnce(initial)
      .mockResolvedValueOnce(withBoardingReservation(twoBusPlan(start, 'SECOND')));

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls).map((call) => [call[1], call[3]])).toEqual([[0, 0], [0, 2]]);
    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    const itinerary = result.itineraries[0];
    const [first, , second] = itinerary.legs;
    expect(first.busAlternatives).toHaveLength(1);
    expect(second.busAlternatives ?? []).toHaveLength(laterChoices);
    for (const firstChoice of [undefined, ...(first.busAlternatives ?? [])]) {
      for (const secondChoice of [undefined, ...(second.busAlternatives ?? [])]) {
        const selected = {
          ...itinerary,
          legs: [
            { ...first, ...firstChoice },
            itinerary.legs[1],
            { ...second, ...secondChoice },
          ],
        };
        expect(validateMotisRoutingTransfers(selected, [pairRule], 120).allowed).toBe(true);
      }
    }
  });

  it('returns only feasible alternatives when transfer elapsed time meets the rule', async () => {
    const { service } = serviceWith(
      [{ ...rule, minimumSeconds: 300 }],
      motisPlan(start),
    );

    const result = await service.plan(request);

    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0]?.legs[0]?.endTime).toBe(
      new Date(start + 600_000).toISOString(),
    );
    expect(result.itineraries[0]?.legs[2]?.startTime).toBe(
      new Date(start + 900_000).toISOString(),
    );
  });

  it('honors an explicit one-minute allowed source transfer', async () => {
    const { service, planTransit } = serviceWith(
      [{ ...rule, type: 'ALLOWED', minimumSeconds: undefined }],
      motisPlan(start, 660, 960),
    );

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls)).toHaveLength(2);
    expect(mainSearchCalls(planTransit.mock.calls).map((call) => [call[1], call[3]])).toEqual([[0, 0], [0, 2]]);
    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0]?.legs[2]?.startTime).toBe(
      new Date(start + 660_000).toISOString(),
    );
  });

  it('retries an unknown transfer with boarding time in addition to its walk', async () => {
    const { service, planTransit } = serviceWith(
      undefined,
      motisPlan(start, 660, 960),
    );
    planTransit
      .mockResolvedValueOnce(motisPlan(start, 660, 960))
      .mockResolvedValueOnce(motisPlan(start, 780, 1080));

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls).map((call) => [call[1], call[3]])).toEqual([[0, 0], [0, 2]]);
    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0]?.legs[2]?.startTime).toBe(
      new Date(start + 780_000).toISOString(),
    );
  });

  it('fails closed when a configured transfer-rule file cannot be loaded', async () => {
    const { service } = serviceWith(undefined, motisPlan(start));
    const loader = (service as unknown as { transferRules: { load: jest.Mock } })
      .transferRules;
    loader.load.mockRejectedValue(new InvalidTransferRulesError());

    const result = await service.plan(request);

    expect(result.status).toBe('UNAVAILABLE');
    expect(result.itineraries).toEqual([]);
    expect(result.warnings).toEqual([
      'O planejamento de viagens está temporariamente indisponível.',
    ]);
  });

  it('keeps forbidden rules enforced while discovering backup journeys', async () => {
    const { service, planTransit } = serviceWith(
      [{ ...rule, type: 'FORBIDDEN', minimumSeconds: undefined }],
      motisPlan(start),
    );

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls).map((call) => [call[1], call[4]])).toEqual([
      [0, undefined], [0, { timetableWindowSeconds: 1800 }],
    ]);
    expect(result.status).toBe('NO_ROUTES');
  });

  it('allows a transfer retry to recover a backup line after optional discovery expires', async () => {
    jest.useFakeTimers();
    try {
      const primary = motisPlan(start);
      primary.itineraries.push(...motisPlan(start, 1200, 1500).itineraries);
      const backup = motisPlan(start, 1260, 1560);
      backup.itineraries[0].legs[0].routeId = 'sptrans_backup';
      const { service, planTransit } = serviceWith([rule], primary);
      planTransit.mockResolvedValueOnce(primary).mockImplementationOnce(
        (_request, _minimum, _count, _boarding, _options, signal) =>
          new Promise((resolve, reject) => {
            signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
            setTimeout(() => resolve(backup), 11_000);
          }),
      );
      const pending = service.plan(request);
      await jest.advanceTimersByTimeAsync(11_000);
      const plan = await pending;
      expect(plan.itineraries.map((item) => item.legs[0].routeId))
        .toEqual(['bus_route_1', 'sptrans_backup']);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps original valid options if the bounded retry fails', async () => {
    const first = motisPlan(start);
    const laterFeasible = motisPlan(start, 1200, 1500).itineraries[0];
    if (!laterFeasible) throw new Error('test fixture needs a second route');
    first.itineraries.push(laterFeasible);
    const { service, planTransit } = serviceWith([rule], first);
    planTransit
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new MotisUnavailableError());

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls)).toHaveLength(2);
    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.warnings).toContain(
      'A busca por alternativas com mais tempo de transferência está indisponível; as opções válidas encontradas foram mantidas.',
    );
  });

  it('returns unavailable if the retry fails and no valid transit itinerary remains', async () => {
    const { service, planTransit } = serviceWith([rule], motisPlan(start));
    planTransit
      .mockResolvedValueOnce(motisPlan(start))
      .mockRejectedValueOnce(new MotisUnavailableError());

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls)).toHaveLength(2);
    expect(result.status).toBe('UNAVAILABLE');
  });

  it('retries once without optional bus alternatives when the expanded response is too large', async () => {
    const response = motisPlan(start);
    const { service, planTransit } = serviceWith(undefined, response);
    planTransit
      .mockResolvedValueOnce(response)
      .mockRejectedValueOnce(new MotisResponseTooLargeError())
      .mockResolvedValueOnce(response);

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls)).toHaveLength(3);
    expect(mainSearchCalls(planTransit.mock.calls).map((call) => [call[1], call[2]])).toEqual([
      [0, 0],
      [0, undefined],
      [0, 0],
    ]);
    expect(result.status).toBe('OK');
    expect(result.warnings).toContain(
      'As opções de ônibus podem não incluir todas as linhas deste trecho.',
    );
  });

  it('does not issue a redundant query when a rail-only plan response is too large', async () => {
    const { service, planTransit } = serviceWith(undefined, motisPlan(start));
    planTransit.mockRejectedValueOnce(new MotisResponseTooLargeError());

    const result = await service.plan({ ...request, modes: ['RAIL'] });

    expect(mainSearchCalls(planTransit.mock.calls)).toHaveLength(1);
    expect(result.status).toBe('UNAVAILABLE');
  });

  it('expands bus services after finding feasible primary journeys', async () => {
    const expanded = twoBusPlan(start, 'FIRST');
    const primary = JSON.parse(JSON.stringify(expanded)) as typeof expanded;
    delete (primary.itineraries[0].legs[0] as Record<string, unknown>)['alternatives'];
    const { service, planTransit } = serviceWith(undefined, primary);
    planTransit.mockResolvedValueOnce(primary).mockResolvedValueOnce(withBoardingReservation(expanded));

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls).map((call) => [call[1], call[2], call[3]])).toEqual([
      [0, 0, 0], [0, undefined, 2],
    ]);
    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0].legs[0].busAlternatives).toHaveLength(1);
  });

  it('keeps feasible primary journeys when optional bus expansion fails', async () => {
    const response = motisPlan(start);
    const { service, planTransit } = serviceWith(undefined, response);
    planTransit.mockResolvedValueOnce(response).mockRejectedValueOnce(new MotisUnavailableError());

    const result = await service.plan(request);

    expect(mainSearchCalls(planTransit.mock.calls)).toHaveLength(2);
    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.warnings).toContain('Não foi possível buscar todas as alternativas de transporte.');
  });

  it('keeps a later backup line even when the immediate winner has less walking', async () => {
    const primary = motisPlan(start);
    primary.itineraries[0].legs[0].routeId = 'sptrans_477A';
    const backups = [600_000, 900_000].flatMap((offset) => {
      const backup = withBoardingReservation(motisPlan(start + offset));
      backup.itineraries[0].legs[0].routeId = 'sptrans_6412';
      Object.assign(backup.itineraries[0].legs[1], { distance: 250 });
      return backup.itineraries;
    });
    const { service, planTransit } = serviceWith(undefined, primary);
    planTransit
      .mockResolvedValueOnce(primary)
      .mockResolvedValueOnce({ itineraries: backups, direct: [] });

    const result = await service.plan(request);

    expect(planTransit.mock.calls[0][4]).toBeUndefined();
    expect(planTransit.mock.calls[1][4]).toEqual({ timetableWindowSeconds: 1800 });
    expect(result.itineraries.map((option) => option.legs[0].routeId)).toEqual([
      'sptrans_477A', 'sptrans_6412',
    ]);
    expect(result.itineraries.map((option) => option.walkingDistance)).toEqual([180, 250]);
  });

  it('discovers feasible backups when the immediate candidate has a cancelled leg', async () => {
    const primary = motisPlan(start);
    Object.assign(primary.itineraries[0].legs[0], { cancelled: true });
    const backup = withBoardingReservation(motisPlan(start + 600_000));
    backup.itineraries[0].legs[0].routeId = 'sptrans_backup';
    const { service, planTransit } = serviceWith(undefined, primary);
    planTransit.mockResolvedValueOnce(primary).mockResolvedValueOnce(backup);

    const result = await service.plan(request);

    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0].legs[0].routeId).toBe('sptrans_backup');
    expect(result.warnings).toContain('Opções com trechos cancelados ou indisponíveis foram omitidas.');
  });

  it('adds a different bus line with less walking without constraining the primary search', async () => {
    const primary = motisPlan(start);
    primary.itineraries[0].legs[0].routeId = 'sptrans_6412';
    const shorterWalk = withBoardingReservation(motisPlan(start, 1200, 1500));
    shorterWalk.itineraries[0].legs[0].routeId = 'sptrans_477A';
    Object.assign(shorterWalk.itineraries[0].legs[1], { distance: 10 });
    const { service, planTransit } = serviceWith(undefined, primary);
    planTransit.mockResolvedValueOnce(primary).mockResolvedValueOnce(primary).mockResolvedValueOnce(shorterWalk);

    const result = await service.plan(request);

    expect(planTransit.mock.calls).toHaveLength(3);
    expect(planTransit.mock.calls[0]).toEqual([expect.anything(), 0, 0, 0, undefined, expect.any(AbortSignal)]);
    expect(planTransit.mock.calls[2]).toEqual([
      expect.anything(), 0, undefined, 2,
      { timetableWindowSeconds: 1800, maxPreTransitSeconds: 300, maxPostTransitSeconds: 300 },
      expect.any(AbortSignal),
    ]);
    expect(result.itineraries.map((option) => option.legs[0].routeId)).toEqual(['sptrans_6412', 'sptrans_477A']);
    expect(result.itineraries.map((option) => option.walkingDistance)).toEqual([180, 10]);
  });

  it('keeps the primary journey if complementary discovery fails', async () => {
    const primary = motisPlan(start);
    const { service, planTransit } = serviceWith(undefined, primary);
    planTransit.mockResolvedValueOnce(primary).mockResolvedValueOnce(primary).mockRejectedValueOnce(new MotisUnavailableError());

    const result = await service.plan(request);

    expect(planTransit.mock.calls).toHaveLength(3);
    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.warnings).toContain('Não foi possível buscar todas as opções com menos caminhada.');
  });

  it('merges a valid direct-walk option with the selected transit results', async () => {
    const { service } = serviceWith(
      undefined,
      motisPlan(start),
      directWalkPlan(start, 300),
    );

    const result = await service.plan(request);

    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(2);
    expect(
      result.itineraries.some(
        (itinerary) => itinerary.legs.length === 1 && itinerary.legs[0]?.mode === 'WALK',
      ),
    ).toBe(true);
  });

  it('keeps transit results and adds a safe warning when direct-walk lookup fails', async () => {
    const { service, planDirectWalk } = serviceWith(undefined, motisPlan(start));
    planDirectWalk.mockRejectedValue(new MotisUnavailableError());

    const result = await service.plan(request);

    expect(result.status).toBe('OK');
    expect(result.itineraries).toHaveLength(1);
    expect(result.warnings).toContain(DIRECT_WALK_UNAVAILABLE_WARNING);
  });

  it('returns unavailable when transit lookup fails even if direct walking succeeds', async () => {
    const { service, planTransit } = serviceWith(
      undefined,
      motisPlan(start),
      directWalkPlan(start),
    );
    planTransit.mockRejectedValue(new MotisUnavailableError());

    const result = await service.plan(request);

    expect(result.status).toBe('UNAVAILABLE');
    expect(result.itineraries).toEqual([]);
  });

  it('sanitizes routing-engine failures into an unavailable result', async () => {
    const { service, planTransit } = serviceWith(undefined, motisPlan(start));
    planTransit.mockRejectedValue(new MotisUnavailableError());

    const result = await service.plan(request);

    expect(result.status).toBe('UNAVAILABLE');
    expect(result.warnings[0]).not.toContain('motis:8080');
  });
});
