import type { RoutingRequest } from '@metro/shared/routing-contracts';
import { normalizeMotisPlan } from './motis-routing.normalizer';
import { encodeRoutingCoordinates } from './routing.bus-path';

const request: RoutingRequest = {
  origin: { latitude: -23.55, longitude: -46.63, label: 'Sé' },
  destination: { latitude: -23.56, longitude: -46.65, label: 'Paulista' },
  departureTime: '2026-10-16T09:00:00-03:00',
  modes: ['BUS', 'RAIL'],
  preference: 'EARLIEST_ARRIVAL',
};

function motisPlace(
  name: string,
  stopId: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    name,
    stopId,
    parentId: 'preferred_station_1',
    stopCode: 'S1',
    lat: -23.55,
    lon: -46.63,
    level: -1,
    track: '2',
    scheduledTrack: '1',
    ...overrides,
  };
}

function leg(overrides: Record<string, unknown> = {}) {
  return {
    mode: 'BUS',
    from: motisPlace('Sé', 'sptrans_stop_1'),
    to: motisPlace('Paulista', 'sptrans_stop_2'),
    startTime: '2026-10-16T09:00:00-03:00',
    endTime: '2026-10-16T09:15:00-03:00',
    scheduledStartTime: '2026-10-16T09:00:00-03:00',
    scheduledEndTime: '2026-10-16T09:12:00-03:00',
    duration: 900,
    realTime: true,
    scheduled: true,
    tripId: 'sptrans_trip_1',
    routeId: 'sptrans_route_1',
    routeShortName: '875A',
    headsign: 'Paulista',
    intermediateStops: [],
    legGeometry: { points: 'encoded', precision: 6 },
    steps: [],
    ...overrides,
  };
}

function itinerary(
  legs: unknown[],
  overrides: Record<string, unknown> = {},
) {
  return {
    id: 'opaque-motis-itinerary-'.repeat(24),
    startTime: '2026-10-16T09:00:00-03:00',
    endTime: '2026-10-16T09:15:00-03:00',
    duration: 900,
    transfers: 0,
    legs,
    ...overrides,
  };
}

describe('normalizeMotisPlan', () => {
  it('preserves long path strings and Unicode while stripping controls only from display text', () => {
    const points = 'abcd'.repeat(100_000);
    const bus = leg({
      routeShortName: '  Sé\u0000\u007f 🚉  ',
      routeId: 'sptrans_\u0000invalid',
      legGeometry: { points, precision: 6 },
    });
    const result = normalizeMotisPlan(
      { itineraries: [itinerary([bus])], direct: [] },
      { request, estimatedFeedTags: [] },
    );
    const normalized = result.itineraries[0].legs[0];
    expect(normalized.geometry?.points).toBe(points);
    expect(normalized.routeShortName).toBe('Sé 🚉');
    expect(normalized.routeId).toBeUndefined();
  });

  it('restores missing walking connectors without retiming the journey or mutating the response', () => {
    const from = motisPlace('START', '', { lat: -23.5760443, lon: -46.6417828 });
    const to = motisPlace('END', '', { lat: -23.573685, lon: -46.641466 });
    const payload = { itineraries: [], direct: [itinerary([leg({
      mode: 'WALK', from, to, distance: 239, duration: 240,
      endTime: '2026-10-16T09:04:00-03:00', scheduledEndTime: '2026-10-16T09:04:00-03:00',
      realTime: false, tripId: undefined,
      legGeometry: encodeRoutingCoordinates([[-23.575727, -46.641571], [-23.573698, -46.641426]], 6),
    })], { duration: 240, endTime: '2026-10-16T09:04:00-03:00' })] };
    const original = JSON.stringify(payload);
    const result = normalizeMotisPlan(payload, { request, estimatedFeedTags: [] });
    expect(result.itineraries).toHaveLength(1);
    expect(result.itineraries[0].walkingDistance).toBeGreaterThan(264);
    expect(result.itineraries[0].legs[0]).toMatchObject({
      duration: 240, startTime: '2026-10-16T09:00:00-03:00', endTime: '2026-10-16T09:04:00-03:00',
      scheduledEndTime: '2026-10-16T09:04:00-03:00',
    });
    expect(JSON.stringify(payload)).toBe(original);
  });

  it('separates a known boarding reservation from physical transfer walking without retiming transit', () => {
    const time = (minutes: number) => new Date(Date.parse(request.departureTime ?? '') + minutes * 60_000).toISOString();
    const access = leg({ mode: 'WALK', startTime: time(0), endTime: time(2), duration: 120, distance: 150 });
    const first = leg({ startTime: time(2), endTime: time(12), duration: 600 });
    const walk = leg({
      mode: 'WALK', startTime: time(12), endTime: time(18), duration: 360, distance: 184,
      scheduledStartTime: time(12), scheduledEndTime: time(18),
    });
    const second = leg({ startTime: time(18), endTime: time(28), duration: 600 });
    const egress = leg({ mode: 'WALK', startTime: time(28), endTime: time(30), duration: 120, distance: 100 });
    const payload = { itineraries: [itinerary([access, first, walk, second, egress], {
      endTime: time(30), duration: 1800, transfers: 1,
    })], direct: [] };
    const before = JSON.stringify(payload);

    const result = normalizeMotisPlan(payload, {
      request, estimatedFeedTags: [], additionalTransferTimeSeconds: 120,
    });

    expect(result.itineraries).toHaveLength(1);
    const normalized = result.itineraries[0];
    expect(normalized.legs[2]).toMatchObject({
      duration: 240, startTime: time(12), endTime: time(16), scheduledEndTime: time(16), distance: 184,
    });
    expect(normalized.legs[3].startTime).toBe(time(18));
    expect(normalized.legs[0].duration).toBe(120);
    expect(normalized.legs[4].duration).toBe(120);
    expect(normalized.walkingDuration).toBe(480);
    expect(normalized.endTime).toBe(time(30));
    expect(JSON.stringify(payload)).toBe(before);
  });

  it('normalizes v6 journeys while preserving actual and scheduled times, IDs, track, and levels', () => {
    const access = leg({
      mode: 'WALK',
      from: motisPlace('Origem', 'origin'),
      to: motisPlace('Ponto de ônibus', 'sptrans_stop_1'),
      endTime: '2026-10-16T09:02:00-03:00',
      scheduledEndTime: '2026-10-16T09:02:00-03:00',
      duration: 120,
      distance: 160,
      tripId: undefined,
      routeId: undefined,
      headsign: undefined,
    });
    const bus = leg({
      from: motisPlace('Ponto de ônibus', 'sptrans_stop_1'),
      startTime: '2026-10-16T09:02:00-03:00',
      scheduledStartTime: '2026-10-16T09:01:00-03:00',
      routeId: 'sptrans_route_875a',
      tripId: 'sptrans_trip_875a',
    });
    const rail = leg({
      mode: 'SUBWAY',
      from: motisPlace('Estação A', 'preferred_station_a'),
      to: motisPlace('Estação B', 'preferred_station_b'),
      startTime: '2026-10-16T09:00:00-03:00',
      endTime: '2026-10-16T09:15:00-03:00',
      scheduledStartTime: '2026-10-16T09:00:00-03:00',
      scheduledEndTime: '2026-10-16T09:15:00-03:00',
      tripId: 'preferred_trip_rail_1',
      routeId: 'preferred_route_l1',
      routeShortName: 'Linha 1',
      realTime: false,
      distance: undefined,
    });

    const result = normalizeMotisPlan(
      {
        itineraries: [
          itinerary([access, bus], { id: 'opaque-bus-itinerary' }),
          itinerary([rail], { id: 'opaque-rail-itinerary' }),
        ],
        direct: [
          itinerary(
            [
              leg({
                mode: 'WALK',
                duration: 900,
                distance: 740,
                tripId: undefined,
                routeId: undefined,
                headsign: undefined,
              }),
            ],
            { id: 'direct-walk', transfers: 0 },
          ),
        ],
      },
      { request, estimatedFeedTags: ['preferred'] },
    );

    expect(result.itineraries).toHaveLength(3);
    const mappedBus = result.itineraries.find((value) =>
      value.legs.some((item) => item.tripId === 'sptrans_trip_875a'),
    );
    expect(mappedBus?.legs[0]).toMatchObject({
      mode: 'WALK',
      walkKind: 'ACCESS',
      distance: 160,
    });
    expect(mappedBus?.legs[1]).toMatchObject({
      mode: 'BUS',
      startTime: '2026-10-16T09:02:00-03:00',
      scheduledStartTime: '2026-10-16T09:01:00-03:00',
      realTime: true,
      routeId: 'sptrans_route_875a',
      tripId: 'sptrans_trip_875a',
    });

    const mappedRail = result.itineraries.find((value) =>
      value.legs.some((item) => item.tripId === 'preferred_trip_rail_1'),
    );
    expect(mappedRail?.legs[0]).toMatchObject({
      mode: 'RAIL',
      estimatedTimetable: true,
      realTime: false,
      from: {
        stopId: 'preferred_station_a',
        parentStopId: 'preferred_station_1',
        stopCode: 'S1',
        platform: '2',
        level: -1,
      },
    });
    expect(mappedRail?.legs[0]?.distance).toBeUndefined();

    const direct = result.itineraries.find((value) =>
      value.legs.some((item) => item.walkKind === 'DIRECT'),
    );
    expect(direct?.legs[0]?.walkKind).toBe('DIRECT');
    expect(result.warnings).toEqual([
      'Alguns horários intermediários usam estimativas fornecidas pelo conjunto de horários.',
    ]);
  });

  it('uses tagged MOTIS route and stop IDs before the legacy trip-ID fallback', () => {
    const preferredRail = leg({
      mode: 'SUBURBAN',
      from: motisPlace('Estação A', 'preferred_station_a'),
      to: motisPlace('Estação B', 'preferred_station_b'),
      routeId: 'preferred_rail:L1',
      tripId: '20261016_09:00_rail_trip_1',
    });
    const artespBus = leg({
      from: motisPlace('Ponto A', 'artesp_stop_a'),
      to: motisPlace('Ponto B', 'artesp_stop_b'),
      routeId: 'artesp_001',
      tripId: '20261016_09:00_trip_2',
    });
    const sptransBusWithMisleadingTripId = leg({
      from: motisPlace('Ponto A', 'sptrans_stop_a'),
      to: motisPlace('Ponto B', 'sptrans_stop_b'),
      routeId: 'sptrans_6200-10',
      tripId: 'artesp_misleading_trip_3',
    });
    const legacyTagFirstTrip = leg({
      from: motisPlace('Ponto A', 'stopa', { parentId: undefined }),
      to: motisPlace('Ponto B', 'stopb', { parentId: undefined }),
      routeId: undefined,
      tripId: 'preferred_legacy_trip_4',
    });

    const result = normalizeMotisPlan(
      {
        itineraries: [
          itinerary([preferredRail], { id: 'preferred-date-prefixed-trip' }),
          itinerary([artespBus], { id: 'artesp-date-prefixed-trip' }),
          itinerary([sptransBusWithMisleadingTripId], { id: 'sptrans-trip-id-word' }),
          itinerary([legacyTagFirstTrip], { id: 'legacy-trip-first-tag' }),
        ],
        direct: [],
      },
      { request, estimatedFeedTags: ['preferred', 'artesp'] },
    );

    expect(result.itineraries.map((value) => value.legs[0]?.estimatedTimetable))
      .toEqual([true, true, false, true]);
  });

  it('omits cancelled, disallowed-mode, overlapping, and walk-distance-incomplete options', () => {
    const response = normalizeMotisPlan(
      {
        itineraries: [
          itinerary([leg({ cancelled: true })], { id: 'cancelled' }),
          itinerary([leg({ mode: 'COACH' })], { id: 'coach' }),
          itinerary(
            [
              leg({ endTime: '2026-10-16T09:10:00-03:00', duration: 600 }),
              leg({ startTime: '2026-10-16T09:09:00-03:00', duration: 360 }),
            ],
            { id: 'overlap' },
          ),
          itinerary(
            [leg({ mode: 'WALK', distance: undefined })],
            { id: 'missing-distance' },
          ),
        ],
        direct: [],
      },
      { request, estimatedFeedTags: [] },
    );

    expect(response.itineraries).toEqual([]);
    expect(response.warnings).toEqual(
      expect.arrayContaining([
        'Opções com trechos cancelados ou indisponíveis foram omitidas.',
        'Opções com meios fora da seleção foram omitidas.',
        'Opções com horários incompatíveis entre os trechos foram omitidas.',
        'Uma opção sem distância de caminhada foi omitida para não estimar esse valor.',
      ]),
    );
  });

  it('rejects itinerary endpoints and elapsed time inconsistent with the actual legs', () => {
    const result = normalizeMotisPlan(
      {
        itineraries: [itinerary([leg()], { endTime: '2026-10-16T09:14:00-03:00' })],
        direct: [],
      },
      { request, estimatedFeedTags: [] },
    );

    expect(result.itineraries).toEqual([]);
    expect(result.warnings).toContain(
      'Opções com horários incompatíveis entre os trechos foram omitidas.',
    );
  });

  it('rejects valid-looking options departing before the requested instant', () => {
    const result = normalizeMotisPlan(
      {
        itineraries: [
          itinerary(
            [leg({ startTime: '2026-10-16T08:59:00-03:00' })],
            {
              startTime: '2026-10-16T08:59:00-03:00',
              endTime: '2026-10-16T09:14:00-03:00',
              duration: 900,
            },
          ),
        ],
        direct: [],
      },
      { request, estimatedFeedTags: [] },
    );

    expect(result.itineraries).toEqual([]);
    expect(result.warnings).toContain(
      'Opções com horários incompatíveis entre os trechos foram omitidas.',
    );
  });

  it('accepts a valid direct walk with an empty engine ID and replaces placeholder endpoint labels', () => {
    const directRequest: RoutingRequest = {
      ...request,
      departureTime: '2026-10-16T09:00:24.155-03:00',
    };
    const startTime = '2026-10-16T12:01:00.000Z';
    const endTime = '2026-10-16T12:18:39.000Z';
    const directWalk = itinerary(
      [
        leg({
          mode: 'WALK',
          from: motisPlace('START', '', {
            stopId: undefined,
            parentId: undefined,
            stopCode: undefined,
            lat: directRequest.origin.latitude,
            lon: directRequest.origin.longitude,
          }),
          to: motisPlace('END', '', {
            stopId: undefined,
            parentId: undefined,
            stopCode: undefined,
            lat: directRequest.destination.latitude,
            lon: directRequest.destination.longitude,
          }),
          startTime,
          endTime,
          scheduledStartTime: startTime,
          scheduledEndTime: endTime,
          duration: 1059,
          distance: 1228,
          realTime: false,
          scheduled: false,
          tripId: undefined,
          routeId: undefined,
          legGeometry: { points: 'direct-path', precision: 6 },
        }),
      ],
      {
        id: '',
        startTime,
        endTime,
        duration: 1059,
        transfers: 0,
      },
    );
    const payload = { itineraries: [], direct: [directWalk] };

    const first = normalizeMotisPlan(payload, {
      request: directRequest,
      estimatedFeedTags: [],
    });
    const second = normalizeMotisPlan(payload, {
      request: directRequest,
      estimatedFeedTags: [],
    });

    expect(first.itineraries).toHaveLength(1);
    expect(first.itineraries[0]?.id).toMatch(/^routing:[a-f0-9]{64}$/);
    expect(first.itineraries[0]?.id).toBe(second.itineraries[0]?.id);
    expect(first.itineraries[0]?.legs[0]).toMatchObject({
      mode: 'WALK',
      walkKind: 'DIRECT',
      from: { label: 'Sé' },
      to: { label: 'Paulista' },
    });
  });

  it('keeps missing IDs strict for transit and rejects malformed empty-ID direct walks', () => {
    const missingIdTransit = itinerary([leg()], { id: '' });
    const missingDistanceWalk = itinerary(
      [
        leg({
          mode: 'WALK',
          distance: undefined,
          tripId: undefined,
          routeId: undefined,
        }),
      ],
      { id: '' },
    );
    const noIdNonWalk = itinerary([leg()], { id: '' });

    const result = normalizeMotisPlan(
      {
        itineraries: [missingIdTransit],
        direct: [missingDistanceWalk, noIdNonWalk],
      },
      { request, estimatedFeedTags: [] },
    );

    expect(result.itineraries).toEqual([]);
    expect(result.warnings).toEqual(
      expect.arrayContaining([
        'Algumas opções foram omitidas porque a resposta do planejador estava incompleta.',
        'Uma opção sem distância de caminhada foi omitida para não estimar esse valor.',
      ]),
    );
  });
});
