import type {
  RoutingItinerary,
  RoutingLeg,
  RoutingPlace,
  RoutingTransferRule,
} from '@metro/shared/routing-contracts';
import { validateMotisRoutingTransfers } from './motis-transfer-validation';

const datedArtEspTripId = '20261016_17:05_artesp_20_WD_146_651575';
const staticArtEspTripId = 'artesp_20_WD_146_651575';

describe('MOTIS source-qualified transfer validation', () => {
  it.each([
    {
      name: 'forbidden trip-qualified transfer',
      rule: {
        fromStopId: 'artesp_stop_b',
        toStopId: 'preferred_station_a',
        fromRouteId: 'artesp_290',
        toRouteId: 'preferred_rail:L1',
        fromTripId: staticArtEspTripId,
        toTripId: 'preferred_trip_l1',
        type: 'FORBIDDEN',
      } satisfies RoutingTransferRule,
      expected: { allowed: false, forbidden: true, minimumSeconds: 0 },
    },
    {
      name: 'minimum-time trip-qualified transfer',
      rule: {
        fromStopId: 'artesp_stop_b',
        toStopId: 'preferred_station_a',
        fromRouteId: 'artesp_290',
        toRouteId: 'preferred_rail:L1',
        fromTripId: staticArtEspTripId,
        toTripId: 'preferred_trip_l1',
        type: 'MINIMUM_TIME',
        minimumSeconds: 1_200,
      } satisfies RoutingTransferRule,
      expected: { allowed: false, forbidden: false, minimumSeconds: 1_200, retryMinimumSeconds: 1_200 },
    },
  ])('matches a dated MOTIS instance against a $name', ({ rule, expected }) => {
    const itinerary = journey(datedArtEspTripId);

    expect(validateMotisRoutingTransfers(itinerary, [rule])).toEqual(expected);
    expect(itinerary.legs[0]?.tripId).toBe(datedArtEspTripId);
  });

  it('does not strip an instance tag that disagrees with route and stop namespaces', () => {
    const tripId = '20261016_17:05_artesp_20_WD_146_651575';
    const itinerary = journey(tripId, {
      routeId: 'sptrans_6200-10',
      fromStopId: 'sptrans_stop_a',
      toStopId: 'sptrans_stop_b',
    });
    const rule: RoutingTransferRule = {
      fromStopId: 'sptrans_stop_b',
      toStopId: 'preferred_station_a',
      type: 'FORBIDDEN',
      fromTripId: staticArtEspTripId,
    };

    expect(validateMotisRoutingTransfers(itinerary, [rule])).toEqual({
      allowed: true,
      forbidden: false,
      minimumSeconds: 0,
    });
    expect(itinerary.legs[0]?.tripId).toBe(tripId);
  });

  it('leaves trip IDs outside the MOTIS instance format unchanged', () => {
    const tripId = 'trip-artesp_20_WD_146_651575';
    const itinerary = journey(tripId, {
      routeId: 'artesp_290',
      fromStopId: 'artesp_stop_a',
      toStopId: 'artesp_stop_b',
    });
    const rule: RoutingTransferRule = {
      fromStopId: 'artesp_stop_b',
      toStopId: 'preferred_station_a',
      type: 'FORBIDDEN',
      fromTripId: staticArtEspTripId,
    };

    expect(validateMotisRoutingTransfers(itinerary, [rule])).toEqual({
      allowed: true,
      forbidden: false,
      minimumSeconds: 0,
    });
    expect(itinerary.legs[0]?.tripId).toBe(tripId);
  });
});

function journey(
  busTripId: string,
  busIdentity: {
    routeId?: string;
    fromStopId?: string;
    toStopId?: string;
  } = {},
): RoutingItinerary {
  const busFrom = place('Terminal Diadema', busIdentity.fromStopId ?? 'artesp_stop_a');
  const busTo = place('Terminal Jabaquara', busIdentity.toStopId ?? 'artesp_stop_b');
  const railFrom = place('Estação Jabaquara', 'preferred_station_a');
  const railTo = place('Estação Conceição', 'preferred_station_b');
  const bus = leg({
    id: 'artesp-bus-instance',
    mode: 'BUS',
    from: busFrom,
    to: busTo,
    startTime: '2026-10-16T17:05:00-03:00',
    endTime: '2026-10-16T17:15:00-03:00',
    scheduledStartTime: '2026-10-16T17:05:00-03:00',
    scheduledEndTime: '2026-10-16T17:15:00-03:00',
    duration: 600,
    routeId: busIdentity.routeId ?? 'artesp_290',
    tripId: busTripId,
  });
  const walk = leg({
    id: 'terminal-transfer-walk',
    mode: 'WALK',
    from: busTo,
    to: railFrom,
    startTime: '2026-10-16T17:15:00-03:00',
    endTime: '2026-10-16T17:20:00-03:00',
    scheduledStartTime: '2026-10-16T17:15:00-03:00',
    scheduledEndTime: '2026-10-16T17:20:00-03:00',
    duration: 300,
    distance: 250,
  });
  const rail = leg({
    id: 'preferred-rail-instance',
    mode: 'RAIL',
    from: railFrom,
    to: railTo,
    startTime: '2026-10-16T17:30:00-03:00',
    endTime: '2026-10-16T17:45:00-03:00',
    scheduledStartTime: '2026-10-16T17:30:00-03:00',
    scheduledEndTime: '2026-10-16T17:45:00-03:00',
    duration: 900,
    routeId: 'preferred_rail:L1',
    tripId: '20261016_17:30_preferred_trip_l1',
  });

  return {
    id: 'bus-rail-itinerary',
    startTime: bus.startTime,
    endTime: rail.endTime,
    duration: 2_400,
    transfers: 1,
    walkingDuration: walk.duration,
    walkingDistance: walk.distance ?? 0,
    legs: [bus, walk, rail],
  };
}

function leg(overrides: Partial<RoutingLeg>): RoutingLeg {
  return {
    id: 'leg',
    mode: 'WALK',
    from: place('A', 'a'),
    to: place('B', 'b'),
    startTime: '2026-10-16T17:00:00-03:00',
    endTime: '2026-10-16T17:01:00-03:00',
    scheduledStartTime: '2026-10-16T17:00:00-03:00',
    scheduledEndTime: '2026-10-16T17:01:00-03:00',
    duration: 60,
    realTime: false,
    estimatedTimetable: false,
    intermediateStops: [],
    steps: [],
    ...overrides,
  };
}

function place(label: string, stopId: string): RoutingPlace {
  return { label, latitude: -23.6, longitude: -46.6, stopId };
}
