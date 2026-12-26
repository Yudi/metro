import type {
  RoutingBusAlternative,
  RoutingItinerary,
  RoutingLeg,
  RoutingRequest,
  RoutingTransferRule,
} from '@metro/shared/routing-contracts';
import { pruneIncompatibleAdjacentBusAlternatives } from './routing.bus-alternatives';
import { normalizeMotisPlan } from './motis-routing.normalizer';

const request: RoutingRequest = {
  origin: { latitude: -23.54, longitude: -46.62, label: 'Origem' },
  destination: { latitude: -23.56, longitude: -46.64, label: 'Destino' },
  departureTime: '2026-10-16T09:00:00-03:00',
  modes: ['BUS', 'RAIL'],
  preference: 'EARLIEST_ARRIVAL',
};

const transferRule: RoutingTransferRule = {
  fromStopId: 'sptrans_stop_b',
  toStopId: 'preferred_station_c',
  type: 'MINIMUM_TIME',
  minimumSeconds: 300,
};

const routeCoordinates = [
  [-23.55, -46.63],
  [-23.551, -46.631],
  [-23.552, -46.632],
] as const;

describe('MOTIS interchangeable bus alternatives', () => {
  it('returns distinct real trips only when stops, direction, geometry, and connections match', () => {
    const mainBus: Record<string, unknown> = transitLeg({
      mode: 'BUS',
      from: place('Ponto A', 'sptrans_stop_a', routeCoordinates[0]),
      to: place('Ponto B', 'sptrans_stop_b', routeCoordinates[2]),
      intermediateStops: [
        place('Ponto intermediário', 'sptrans_stop_mid', routeCoordinates[1]),
      ],
      startTime: time(5),
      endTime: time(20),
      scheduledStartTime: time(5),
      scheduledEndTime: time(20),
      duration: 900,
      routeId: 'sptrans_route_primary',
      tripId: 'sptrans_trip_primary',
      routeShortName: 'A1',
      directionId: '0',
      legGeometry: geometry(routeCoordinates, 5),
    });
    const mainItinerary = itinerary([
      walkLeg(
        place('Origem', undefined, [-23.54, -46.62]),
        place('Ponto A', 'sptrans_stop_a', routeCoordinates[0]),
        0,
        5,
      ),
      mainBus,
      walkLeg(
        place('Ponto B', 'sptrans_stop_b', routeCoordinates[2]),
        place('Estação C', 'preferred_station_c', [-23.553, -46.633]),
        20,
        25,
      ),
      transitLeg({
        mode: 'SUBURBAN',
        from: place('Estação C', 'preferred_station_c', [-23.553, -46.633]),
        to: place('Estação D', 'preferred_station_d', [-23.554, -46.634]),
        startTime: time(30),
        endTime: time(40),
        scheduledStartTime: time(30),
        scheduledEndTime: time(40),
        duration: 600,
        routeId: 'preferred_route_l1',
        tripId: 'preferred_trip_l1',
        legGeometry: geometry([[-23.553, -46.633], [-23.554, -46.634]], 6),
      }),
      walkLeg(
        place('Estação D', 'preferred_station_d', [-23.554, -46.634]),
        place('Destino', undefined, [-23.56, -46.64]),
        40,
        45,
      ),
    ]);

    const alternatives = [
      busAlternative({
        routeId: 'sptrans_route_before_access',
        tripId: 'sptrans_trip_before_access',
        routeShortName: 'A0',
        departureMinute: 4,
        arrivalMinute: 18,
        coordinates: routeCoordinates,
        precision: 5,
      }),
      busAlternative({
        routeId: 'artesp_route_2',
        tripId: 'artesp_trip_2a',
        routeShortName: 'A2',
        directionId: '1',
        departureMinute: 6,
        arrivalMinute: 18,
        coordinates: densifiedRouteCoordinates,
        precision: 6,
      }),
      busAlternative({
        routeId: 'artesp_route_2',
        tripId: 'artesp_trip_2b',
        routeShortName: 'A2',
        departureMinute: 8,
        arrivalMinute: 20,
        coordinates: routeCoordinates,
        precision: 5,
      }),
      busAlternative({
        routeId: 'sptrans_route_3',
        tripId: 'sptrans_trip_3',
        routeShortName: 'A2',
        directionId: '0',
        departureMinute: 7,
        arrivalMinute: 18,
        coordinates: routeCoordinates,
        precision: 5,
      }),
      busAlternative({
        routeId: 'sptrans_route_parallel',
        tripId: 'sptrans_trip_parallel',
        routeShortName: 'A2',
        departureMinute: 7,
        arrivalMinute: 18,
        coordinates: [
          routeCoordinates[0],
          [-23.5511, -46.631],
          routeCoordinates[2],
        ],
        precision: 5,
      }),
      busAlternative({
        routeId: 'sptrans_route_too_late',
        tripId: 'sptrans_trip_too_late',
        routeShortName: 'A3',
        departureMinute: 24,
        arrivalMinute: 27,
        coordinates: routeCoordinates,
        precision: 5,
        egressEndMinute: 28,
      }),
      busAlternative({
        routeId: 'sptrans_route_nearby_stops',
        tripId: 'sptrans_trip_nearby_stops',
        routeShortName: 'A4',
        departureMinute: 7,
        arrivalMinute: 18,
        coordinates: routeCoordinates,
        precision: 5,
        boardStopId: 'another_feed_stop_a',
        alightStopId: 'another_feed_stop_b',
      }),
    ];
    mainBus.alternatives = alternatives;

    const normalized = normalizeMotisPlan(
      { itineraries: [mainItinerary], direct: [] },
      {
        request,
        estimatedFeedTags: ['preferred', 'artesp'],
        transferRules: [transferRule],
      },
    ).itineraries[0];

    expect(normalized?.legs[1]?.busAlternatives).toMatchObject([
      {
        routeId: 'artesp_route_2',
        tripId: 'artesp_trip_2a',
        routeShortName: 'A2',
        directionId: '1',
        startTime: time(6),
        endTime: time(18),
        scheduledStartTime: time(5),
        scheduledEndTime: time(17),
        realTime: true,
        estimatedTimetable: true,
      },
      {
        routeId: 'sptrans_route_3',
        tripId: 'sptrans_trip_3',
        routeShortName: 'A2',
      },
    ]);
    expect(normalized?.legs[1]?.busAlternatives).toHaveLength(2);
    expect(normalized?.legs[1]?.startTime).toBe(time(5));
    expect(normalized?.legs[1]?.tripId).toBe('sptrans_trip_primary');
  });

  it('rejects reverse direction and does not group on matching names or coordinates alone', () => {
    const mainBus: Record<string, unknown> = transitLeg({
      mode: 'BUS',
      from: place('Ponto A', 'sptrans_stop_a', routeCoordinates[0]),
      to: place('Ponto B', 'sptrans_stop_b', routeCoordinates[2]),
      intermediateStops: [
        place('Ponto intermediário', 'sptrans_stop_mid', routeCoordinates[1]),
      ],
      startTime: time(5),
      endTime: time(20),
      scheduledStartTime: time(5),
      scheduledEndTime: time(20),
      duration: 900,
      routeId: 'sptrans_route_primary',
      tripId: 'sptrans_trip_primary',
      routeShortName: 'Same name',
      legGeometry: geometry(routeCoordinates, 5),
    });
    mainBus.alternatives = [
      busAlternative({
        routeId: 'sptrans_route_reverse',
        tripId: 'sptrans_trip_reverse',
        routeShortName: 'Same name',
        departureMinute: 6,
        arrivalMinute: 18,
        coordinates: [...routeCoordinates].reverse(),
        precision: 5,
        boardStopId: 'sptrans_stop_b',
        alightStopId: 'sptrans_stop_a',
        reverse: true,
      }),
      busAlternative({
        routeId: 'sptrans_route_other_path',
        tripId: 'sptrans_trip_other_path',
        routeShortName: 'Same name',
        departureMinute: 6,
        arrivalMinute: 18,
        coordinates: [
          routeCoordinates[0],
          [-23.5511, -46.631],
          routeCoordinates[2],
        ],
        precision: 5,
      }),
    ];

    const normalized = normalizeMotisPlan(
      { itineraries: [itinerary([mainBus])], direct: [] },
      { request, estimatedFeedTags: [] },
    ).itineraries[0];

    expect(normalized?.legs[0]?.busAlternatives).toBeUndefined();
  });

  it('keeps a published trip actual time and leaves the primary unchanged', () => {
    const mainBus: Record<string, unknown> = transitLeg({
      mode: 'BUS',
      from: place('Ponto A', 'sptrans_stop_a', routeCoordinates[0]),
      to: place('Ponto B', 'sptrans_stop_b', routeCoordinates[2]),
      intermediateStops: [],
      startTime: time(5),
      endTime: time(20),
      scheduledStartTime: time(5),
      scheduledEndTime: time(20),
      duration: 900,
      routeId: 'sptrans_route_primary',
      tripId: 'sptrans_trip_primary',
      legGeometry: geometry([routeCoordinates[0], routeCoordinates[2]], 5),
    });
    const directItinerary = itinerary([mainBus], {
      startTime: time(5),
      endTime: time(20),
      duration: 900,
    });
    mainBus.alternatives = [
      [
        transitLeg({
          mode: 'BUS',
          from: place('Ponto A', 'sptrans_stop_a', routeCoordinates[0]),
          to: place('Ponto B', 'sptrans_stop_b', routeCoordinates[2]),
          intermediateStops: [],
          startTime: time(20),
          endTime: time(35),
          scheduledStartTime: time(20),
          scheduledEndTime: time(35),
          duration: 900,
          routeId: 'sptrans_route_later',
          tripId: 'sptrans_trip_later',
          legGeometry: geometry([routeCoordinates[0], routeCoordinates[2]], 5),
        }),
      ],
    ];

    const normalized = normalizeMotisPlan(
      { itineraries: [directItinerary], direct: [] },
      { request, estimatedFeedTags: [] },
    ).itineraries[0];

    expect(normalized?.endTime).toBe(time(20));
    expect(normalized?.legs[0]?.busAlternatives).toBeUndefined();
  });

  it('prunes later bus choices that conflict with an earlier bus choice', () => {
    const firstBus = routingBusLeg({
      id: 'first-bus',
      from: routingPlace('Stop A', 'stop_a'),
      to: routingPlace('Stop B', 'stop_b'),
      startTime: time(5),
      endTime: time(10),
      scheduledStartTime: time(5),
      scheduledEndTime: time(10),
      duration: 300,
      routeId: 'sptrans_route_a',
      tripId: 'sptrans_trip_a',
    });
    const secondBus = routingBusLeg({
      id: 'second-bus',
      from: routingPlace('Stop C', 'stop_c'),
      to: routingPlace('Stop D', 'stop_d'),
      startTime: time(20),
      endTime: time(30),
      scheduledStartTime: time(20),
      scheduledEndTime: time(30),
      duration: 600,
      routeId: 'sptrans_route_b',
      tripId: 'sptrans_trip_b',
    });
    const itinerary: RoutingItinerary = {
      id: 'two-bus-itinerary',
      startTime: time(5),
      endTime: time(35),
      duration: 1800,
      transfers: 1,
      walkingDuration: 600,
      walkingDistance: 200,
      legs: [
        firstBus,
        routingWalkLeg('Stop B', 'stop_b', 'Stop C', 'stop_c', 10, 15),
        secondBus,
        routingWalkLeg('Stop D', 'stop_d', 'Destination', undefined, 30, 35),
      ],
    };
    firstBus.busAlternatives = [
      routingBusAlternative('artesp_route_a_alt', 'artesp_trip_a_alt', time(5), time(10)),
    ];
    secondBus.busAlternatives = [
      routingBusAlternative('artesp_route_b_bad', 'artesp_trip_b_bad', time(20), time(30)),
      routingBusAlternative('artesp_route_b_good', 'artesp_trip_b_good', time(20), time(30)),
    ];

    pruneIncompatibleAdjacentBusAlternatives(itinerary, request, [
      {
        fromStopId: 'stop_b',
        toStopId: 'stop_c',
        fromTripId: 'artesp_trip_a_alt',
        toTripId: 'artesp_trip_b_bad',
        type: 'FORBIDDEN',
      },
    ]);

    expect(secondBus.busAlternatives?.map((alternative) => alternative.tripId))
      .toEqual(['artesp_trip_b_good']);
  });
});

const densifiedRouteCoordinates = [
  routeCoordinates[0],
  [-23.5505, -46.6305],
  routeCoordinates[1],
  [-23.5515, -46.6315],
  routeCoordinates[2],
] as const;

function busAlternative(options: {
  routeId: string;
  tripId: string;
  routeShortName: string;
  directionId?: string;
  departureMinute: number;
  arrivalMinute: number;
  coordinates: readonly (readonly [number, number])[];
  precision: number;
  egressEndMinute?: number;
  boardStopId?: string;
  alightStopId?: string;
  reverse?: boolean;
}) {
  const boardStopId = options.boardStopId ?? 'sptrans_stop_a';
  const alightStopId = options.alightStopId ?? 'sptrans_stop_b';
  const stops = options.reverse
    ? [...routeCoordinates].reverse()
    : routeCoordinates;
  const from = place('Ponto A', boardStopId, stops[0]);
  const to = place('Ponto B', alightStopId, stops[2]);
  const bus = transitLeg({
    mode: 'BUS',
    from,
    to,
    intermediateStops: [
      place('Ponto intermediário', 'sptrans_stop_mid', stops[1]),
    ],
    startTime: time(options.departureMinute),
    endTime: time(options.arrivalMinute),
    scheduledStartTime: time(Math.max(0, options.departureMinute - 1)),
    scheduledEndTime: time(Math.max(0, options.arrivalMinute - 1)),
    duration: (options.arrivalMinute - options.departureMinute) * 60,
    realTime: options.tripId.startsWith('artesp_'),
    routeId: options.routeId,
    tripId: options.tripId,
    routeShortName: options.routeShortName,
    directionId: options.directionId,
    legGeometry: geometry(options.coordinates, options.precision),
  });

  return [
    walkLeg(
      place('Origem', undefined, [-23.54, -46.62]),
      from,
      0,
      options.departureMinute,
    ),
    bus,
    walkLeg(
      to,
      place('Estação C', 'preferred_station_c', [-23.553, -46.633]),
      options.arrivalMinute,
      options.egressEndMinute ?? 24,
    ),
  ];
}

function itinerary(legs: unknown[], overrides: Record<string, unknown> = {}) {
  return {
    id: 'motis-itinerary',
    startTime: time(0),
    endTime: time(45),
    duration: 2700,
    transfers: 1,
    legs,
    ...overrides,
  };
}

function transitLeg(overrides: Record<string, unknown>) {
  return {
    mode: 'BUS',
    from: place('Ponto A', 'sptrans_stop_a', routeCoordinates[0]),
    to: place('Ponto B', 'sptrans_stop_b', routeCoordinates[2]),
    startTime: time(5),
    endTime: time(20),
    scheduledStartTime: time(5),
    scheduledEndTime: time(20),
    duration: 900,
    realTime: false,
    tripId: 'sptrans_trip_default',
    routeId: 'sptrans_route_default',
    intermediateStops: [],
    legGeometry: geometry([routeCoordinates[0], routeCoordinates[2]], 5),
    steps: [],
    ...overrides,
  };
}

function walkLeg(
  from: ReturnType<typeof place>,
  to: ReturnType<typeof place>,
  startMinute: number,
  endMinute: number,
) {
  return transitLeg({
    mode: 'WALK',
    from,
    to,
    startTime: time(startMinute),
    endTime: time(endMinute),
    scheduledStartTime: time(startMinute),
    scheduledEndTime: time(endMinute),
    duration: (endMinute - startMinute) * 60,
    realTime: false,
    tripId: undefined,
    routeId: undefined,
    routeShortName: undefined,
    routeLongName: undefined,
    headsign: undefined,
    distance: Math.max(1, (endMinute - startMinute) * 80),
    intermediateStops: [],
    legGeometry: geometry(
      [
        [from.lat, from.lon],
        [to.lat, to.lon],
      ],
      6,
    ),
  });
}

function place(
  name: string,
  stopId: string | undefined,
  coordinates: readonly [number, number],
) {
  return {
    name,
    ...(stopId ? { stopId, parentId: 'shared_station_parent' } : {}),
    lat: coordinates[0],
    lon: coordinates[1],
  };
}

function geometry(
  coordinates: readonly (readonly [number, number])[],
  precision: number,
) {
  return { points: encodePolyline(coordinates, precision), precision };
}

function encodePolyline(
  coordinates: readonly (readonly [number, number])[],
  precision: number,
): string {
  const scale = 10 ** precision;
  let previousLatitude = 0;
  let previousLongitude = 0;
  let result = '';

  for (const [latitude, longitude] of coordinates) {
    const encodedLatitude = Math.round(latitude * scale);
    const encodedLongitude = Math.round(longitude * scale);
    result += encodeDelta(encodedLatitude - previousLatitude);
    result += encodeDelta(encodedLongitude - previousLongitude);
    previousLatitude = encodedLatitude;
    previousLongitude = encodedLongitude;
  }

  return result;
}

function encodeDelta(delta: number): string {
  let value = delta < 0 ? -delta * 2 - 1 : delta * 2;
  let result = '';
  while (value >= 0x20) {
    result += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
    value = Math.floor(value / 32);
  }
  return result + String.fromCharCode(value + 63);
}

function time(minutes: number): string {
  const departureTime = request.departureTime ?? '2026-10-16T09:00:00-03:00';
  return new Date(Date.parse(departureTime) + minutes * 60_000).toISOString();
}

function routingPlace(label: string, stopId: string | undefined) {
  return {
    label,
    latitude: -23.55,
    longitude: -46.63,
    ...(stopId ? { stopId } : {}),
  };
}

function routingBusLeg(overrides: Partial<RoutingLeg>): RoutingLeg {
  return {
    id: 'bus',
    mode: 'BUS',
    from: routingPlace('Boarding', 'board'),
    to: routingPlace('Alighting', 'alight'),
    startTime: time(5),
    endTime: time(10),
    scheduledStartTime: time(5),
    scheduledEndTime: time(10),
    duration: 300,
    realTime: false,
    estimatedTimetable: false,
    routeId: 'route',
    tripId: 'trip',
    intermediateStops: [],
    steps: [],
    ...overrides,
  };
}

function routingWalkLeg(
  fromLabel: string,
  fromStopId: string | undefined,
  toLabel: string,
  toStopId: string | undefined,
  startMinute: number,
  endMinute: number,
): RoutingLeg {
  return {
    id: `walk-${fromLabel}-${toLabel}`,
    mode: 'WALK',
    from: routingPlace(fromLabel, fromStopId),
    to: routingPlace(toLabel, toStopId),
    startTime: time(startMinute),
    endTime: time(endMinute),
    scheduledStartTime: time(startMinute),
    scheduledEndTime: time(endMinute),
    duration: (endMinute - startMinute) * 60,
    distance: 100,
    realTime: false,
    estimatedTimetable: false,
    intermediateStops: [],
    steps: [],
    walkKind: 'TRANSFER',
  };
}

function routingBusAlternative(
  routeId: string,
  tripId: string,
  startTime: string,
  endTime: string,
): RoutingBusAlternative {
  return {
    id: `${routeId}-${tripId}`,
    routeId,
    tripId,
    startTime,
    endTime,
    scheduledStartTime: startTime,
    scheduledEndTime: endTime,
    duration: (Date.parse(endTime) - Date.parse(startTime)) / 1000,
    realTime: false,
    estimatedTimetable: false,
  };
}
