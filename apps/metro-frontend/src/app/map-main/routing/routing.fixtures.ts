import type {
  RoutingGeometry,
  RoutingItinerary,
  RoutingLeg,
  RoutingLocation,
  RoutingPlace,
  RoutingPlan,
  RoutingStep,
} from '@metro/shared/routing-contracts';
import type { AddressSearchResult } from '../components/address-search-dialog/address-search.service';

export const JOURNEY_STORY_ORIGIN: RoutingLocation = {
  latitude: -23.5503,
  longitude: -46.6342,
  label: 'Praça da Sé',
};

export const JOURNEY_STORY_DESTINATION: RoutingLocation = {
  latitude: -23.5672,
  longitude: -46.7012,
  label: 'Estação Pinheiros',
};

export const JOURNEY_STORY_ADDRESSES: AddressSearchResult[] = [
  {
    id: 'story:se',
    label: 'Praça da Sé',
    description: 'Sé, São Paulo, São Paulo',
    type: 'locality',
    latitude: JOURNEY_STORY_ORIGIN.latitude,
    longitude: JOURNEY_STORY_ORIGIN.longitude,
    city: 'São Paulo',
    state: 'São Paulo',
  },
  {
    id: 'story:pinheiros',
    label: 'Estação Pinheiros',
    description: 'Pinheiros, São Paulo, São Paulo',
    type: 'locality',
    latitude: JOURNEY_STORY_DESTINATION.latitude,
    longitude: JOURNEY_STORY_DESTINATION.longitude,
    city: 'São Paulo',
    state: 'São Paulo',
  },
];

function encodePolyline(points: readonly (readonly [number, number])[]): RoutingGeometry {
  const precision = 5;
  const factor = 10 ** precision;
  let previousLatitude = 0;
  let previousLongitude = 0;
  let encoded = '';

  const encodeValue = (delta: number) => {
    let value = delta < 0 ? ~(delta << 1) : delta << 1;
    while (value >= 0x20) {
      encoded += String.fromCharCode((0x20 | (value & 0x1f)) + 63);
      value >>= 5;
    }
    encoded += String.fromCharCode(value + 63);
  };

  for (const [longitude, latitude] of points) {
    const scaledLatitude = Math.round(latitude * factor);
    const scaledLongitude = Math.round(longitude * factor);
    encodeValue(scaledLatitude - previousLatitude);
    encodeValue(scaledLongitude - previousLongitude);
    previousLatitude = scaledLatitude;
    previousLongitude = scaledLongitude;
  }

  return { points: encoded, precision };
}

function walkingLeg(
  id: string,
  from: RoutingLocation,
  to: RoutingLocation,
  startTime: string,
  endTime: string,
  walkKind: 'ACCESS' | 'TRANSFER' | 'EGRESS',
  points: readonly (readonly [number, number])[],
  duration = 120,
  distance = 180,
  steps: RoutingStep[] = [
    {
      relativeDirection: 'CONTINUE',
      streetName: 'Rua de demonstração',
      distance: 180,
    },
  ],
) {
  return {
    id,
    mode: 'WALK' as const,
    from,
    to,
    startTime,
    endTime,
    scheduledStartTime: startTime,
    scheduledEndTime: endTime,
    duration,
    distance,
    realTime: false,
    estimatedTimetable: false,
    intermediateStops: [],
    geometry: encodePolyline(points),
    steps,
    walkKind,
  };
}

const continueSteps = (
  streetName: string,
  distances: readonly number[],
): RoutingStep[] =>
  distances.map((distance) => ({
    relativeDirection: 'CONTINUE',
    streetName,
    distance,
  }));

const ACCESS_STORY_STEPS: RoutingStep[] = [
  ...continueSteps('Avenida Bernardino de Campos', [9, 54, 8, 6, 4, 5, 3, 2, 1, 6, 4])
    .map((step) => ({ ...step, fromLevel: 0, toLevel: 0 })),
  {
    relativeDirection: 'RIGHT',
    streetName: 'Rua Vergueiro',
    distance: 3,
  },
  ...continueSteps('Rua Vergueiro', [6, 2, 4, 3, 5]),
  ...continueSteps('', [1, 4, 6, 2]),
  {
    relativeDirection: 'LEFT',
    streetName: 'Rua do Paraíso',
    distance: 4,
  },
  ...continueSteps('Rua do Paraíso', [5, 8, 1, 4]),
  {
    relativeDirection: 'STAIRS',
    streetName: 'Acesso à estação',
    distance: 5,
    fromLevel: 0,
    toLevel: 1,
  },
  ...continueSteps('Rua do Paraíso', [2, 3, 4, 1]),
];

const accessPoint: RoutingLocation = {
  latitude: -23.551,
  longitude: -46.6338,
  label: 'Estação Sé',
};
const interchange: RoutingLocation = {
  latitude: -23.555,
  longitude: -46.662,
  label: 'Estação Paulista',
};
const railAlighting: RoutingPlace = {
  latitude: -23.5672,
  longitude: -46.7012,
  label: 'Estação Pinheiros',
  stopId: 'story:pinheiros',
  platform: '2',
};
const directBusStop: RoutingLocation = {
  latitude: -23.5675,
  longitude: -46.7012,
  label: 'Parada próxima ao destino',
};

const fastItinerary: RoutingItinerary = {
  id: 'story:fastest',
  startTime: '2026-10-16T14:00:00-03:00',
  endTime: '2026-10-16T15:04:00-03:00',
  duration: 3840,
  transfers: 1,
  walkingDuration: 420,
  walkingDistance: 430,
  legs: [
    walkingLeg(
      'story:access',
      JOURNEY_STORY_ORIGIN,
      accessPoint,
      '2026-10-16T14:00:00-03:00',
      '2026-10-16T14:02:00-03:00',
      'ACCESS',
      [
        [JOURNEY_STORY_ORIGIN.longitude, JOURNEY_STORY_ORIGIN.latitude],
        [accessPoint.longitude, accessPoint.latitude],
      ],
      120,
      150,
      ACCESS_STORY_STEPS,
    ),
    {
      id: 'story:bus',
      mode: 'BUS' as const,
      from: accessPoint,
      to: interchange,
      startTime: '2026-10-16T14:04:00-03:00',
      endTime: '2026-10-16T14:32:00-03:00',
      scheduledStartTime: '2026-10-16T14:04:00-03:00',
      scheduledEndTime: '2026-10-16T14:32:00-03:00',
      duration: 1680,
      distance: 6500,
      realTime: false,
      estimatedTimetable: false,
      routeId: 'story:875a-10',
      routeShortName: '875A-10',
      routeLongName: 'Aeroporto - Perdizes',
      routeColor: '0082BA',
      routeTextColor: 'ffffff',
      headsign: 'Perdizes',
      tripId: 'story:bus-trip',
      busAlternatives: [
        {
          id: 'story:bus-alternative',
          routeId: 'story:776m-10',
          tripId: 'story:bus-alternative-trip',
          routeShortName: '776M-10',
          routeLongName: 'Term. Água Espraiada - Aeroporto',
          routeColor: '782F40',
          routeTextColor: 'ffffff',
          headsign: 'Aeroporto',
          startTime: '2026-10-16T14:03:00-03:00',
          endTime: '2026-10-16T14:31:00-03:00',
          scheduledStartTime: '2026-10-16T14:03:00-03:00',
          scheduledEndTime: '2026-10-16T14:31:00-03:00',
          duration: 1680,
          realTime: false,
          estimatedTimetable: false,
        },
      ],
      intermediateStops: [
        {
          latitude: -23.557,
          longitude: -46.671,
          label: 'Parada de demonstração',
          stopId: 'story:intermediate',
        },
      ],
      geometry: encodePolyline([
        [accessPoint.longitude, accessPoint.latitude],
        [-46.648, -23.553],
        [-46.675, -23.559],
        [interchange.longitude, interchange.latitude],
      ]),
      steps: [],
    },
    walkingLeg(
      'story:transfer',
      interchange,
      { ...interchange, label: 'Acesso à estação' },
      '2026-10-16T14:32:00-03:00',
      '2026-10-16T14:35:00-03:00',
      'TRANSFER',
      [
        [interchange.longitude, interchange.latitude],
        [-46.6625, -23.5553],
      ],
      180,
      80,
    ),
    {
      id: 'story:rail',
      mode: 'RAIL' as const,
      from: { ...interchange, label: 'Estação Paulista' },
      to: railAlighting,
      startTime: '2026-10-16T14:36:00-03:00',
      endTime: '2026-10-16T14:58:00-03:00',
      scheduledStartTime: '2026-10-16T14:36:00-03:00',
      scheduledEndTime: '2026-10-16T14:58:00-03:00',
      duration: 1320,
      distance: 8200,
      realTime: false,
      estimatedTimetable: false,
      routeId: 'story:l4',
      routeShortName: 'L4',
      routeLongName: 'Linha 4 - Amarela',
      routeColor: 'FCDF13',
      routeTextColor: '171717',
      headsign: 'Vila Sônia',
      tripId: 'story:rail-trip',
      intermediateStops: [
        {
          latitude: -23.562,
          longitude: -46.689,
          label: 'Parada ferroviária de demonstração',
          platform: '1',
        },
      ],
      geometry: encodePolyline([
        [interchange.longitude, interchange.latitude],
        [-46.676, -23.562],
        [-46.69, -23.568],
        [railAlighting.longitude, railAlighting.latitude],
      ]),
      steps: [],
      railGuidance: {
        lineCode: 'L4',
        stationCode: 'PIN',
        stationName: 'Estação Pinheiros',
        directionName: 'Estação de demonstração',
        disembarkingSide: 'right',
        suggestions: [
          {
            featureId: 'story:platform-access',
            featureType: 'elevator',
            label: 'Elevador próximo ao acesso de demonstração',
            purpose: 'PLATFORM_ACCESS',
            carPositions: [4],
            doorPositions: [2, 3],
            positionLabel: 'carro 4, entre as portas 2 e 3',
            targetLineCode: 'L4',
          },
        ],
        notice: 'Orientação de posição para desembarque; confirme as indicações da estação.',
      },
    },
    walkingLeg(
      'story:egress',
      railAlighting,
      JOURNEY_STORY_DESTINATION,
      '2026-10-16T14:58:00-03:00',
      '2026-10-16T15:04:00-03:00',
      'EGRESS',
      [
        [railAlighting.longitude, railAlighting.latitude],
        [JOURNEY_STORY_DESTINATION.longitude, JOURNEY_STORY_DESTINATION.latitude],
      ],
      360,
      200,
    ),
  ],
};

const lessWalkingItinerary: RoutingItinerary = {
  id: 'story:less-walking',
  startTime: '2026-10-16T14:00:00-03:00',
  endTime: '2026-10-16T15:12:00-03:00',
  duration: 4320,
  transfers: 0,
  walkingDuration: 300,
  walkingDistance: 190,
  legs: [
    walkingLeg(
      'story:direct-access',
      JOURNEY_STORY_ORIGIN,
      accessPoint,
      '2026-10-16T14:00:00-03:00',
      '2026-10-16T14:02:00-03:00',
      'ACCESS',
      [
        [JOURNEY_STORY_ORIGIN.longitude, JOURNEY_STORY_ORIGIN.latitude],
        [accessPoint.longitude, accessPoint.latitude],
      ],
      120,
      80,
    ),
    {
      id: 'story:direct-bus',
      mode: 'BUS',
      from: accessPoint,
      to: directBusStop,
      startTime: '2026-10-16T14:02:00-03:00',
      endTime: '2026-10-16T15:09:00-03:00',
      scheduledStartTime: '2026-10-16T14:02:00-03:00',
      scheduledEndTime: '2026-10-16T15:09:00-03:00',
      duration: 4020,
      distance: 18_000,
      realTime: false,
      estimatedTimetable: false,
      routeId: 'story:direct-route',
      routeShortName: '875A-10',
      routeLongName: 'Aeroporto - Perdizes',
      routeColor: '0082BA',
      routeTextColor: 'ffffff',
      headsign: 'Perdizes',
      intermediateStops: [],
      geometry: encodePolyline([
        [accessPoint.longitude, accessPoint.latitude],
        [-46.65, -23.57],
        [-46.677, -23.575],
        [directBusStop.longitude, directBusStop.latitude],
      ]),
      steps: [],
    },
    walkingLeg(
      'story:direct-egress',
      directBusStop,
      JOURNEY_STORY_DESTINATION,
      '2026-10-16T15:09:00-03:00',
      '2026-10-16T15:12:00-03:00',
      'EGRESS',
      [
        [directBusStop.longitude, directBusStop.latitude],
        [JOURNEY_STORY_DESTINATION.longitude, JOURNEY_STORY_DESTINATION.latitude],
      ],
      180,
      110,
    ),
  ],
};

export const JOURNEY_STORY_PLAN: RoutingPlan = {
  status: 'OK',
  generatedAt: '2026-10-16T17:00:00.000Z',
  warnings: ['Os horários de ônibus são publicados e podem variar na operação.'],
  itineraries: [fastItinerary, lessWalkingItinerary],
};

export const JOURNEY_STORY_LINE_ORIGIN: RoutingLocation = {
  latitude: -23.5503,
  longitude: -46.6342,
  label: 'Estação Sé',
};
export const JOURNEY_STORY_LINE_DESTINATION: RoutingLocation = {
  latitude: -23.5428,
  longitude: -46.4711,
  label: 'Estação Itaquera',
};
const tatuapeStation: RoutingPlace = {
  latitude: -23.5407,
  longitude: -46.576,
  label: 'Estação Tatuapé',
  stopId: 'story:tatuape',
};

function storyRailLeg(
  id: string,
  lineCode: 'L3' | 'L11',
  from: RoutingPlace,
  to: RoutingPlace,
  startTime: string,
  endTime: string,
  duration: number,
  routePoints: readonly (readonly [number, number])[],
  intermediateStops: RoutingPlace[] = [],
  estimatedTimetable = false,
): RoutingLeg {
  return {
    id,
    mode: 'RAIL',
    from,
    to,
    startTime,
    endTime,
    scheduledStartTime: startTime,
    scheduledEndTime: endTime,
    duration,
    distance: 8_000,
    realTime: false,
    estimatedTimetable,
    routeId: `story:rail:${lineCode}:${id}`,
    routeShortName: lineCode,
    routeColor: lineCode === 'L3' ? 'E61B3B' : 'F35A22',
    routeLongName: lineCode === 'L3' ? 'Linha 3-Vermelha' : 'Linha 11-Coral',
    headsign: to.label,
    tripId: `story:trip:${id}`,
    intermediateStops,
    geometry: encodePolyline(routePoints),
    steps: [],
  };
}

const directLineItinerary: RoutingItinerary = {
  id: 'story:line-l3-direct',
  startTime: '2026-10-16T14:00:00-03:00',
  endTime: '2026-10-16T14:28:00-03:00',
  duration: 1_680,
  transfers: 0,
  walkingDuration: 0,
  walkingDistance: 0,
  legs: [storyRailLeg(
    'story:line-l3-direct',
    'L3',
    JOURNEY_STORY_LINE_ORIGIN,
    JOURNEY_STORY_LINE_DESTINATION,
    '2026-10-16T14:00:00-03:00',
    '2026-10-16T14:28:00-03:00',
    1_680,
    [
      [JOURNEY_STORY_LINE_ORIGIN.longitude, JOURNEY_STORY_LINE_ORIGIN.latitude],
      [tatuapeStation.longitude, tatuapeStation.latitude],
      [JOURNEY_STORY_LINE_DESTINATION.longitude, JOURNEY_STORY_LINE_DESTINATION.latitude],
    ],
    [tatuapeStation],
  )],
};

const tatuapeL3Platform: RoutingPlace = {
  ...tatuapeStation,
  label: 'Estação Tatuapé, Linha 3',
  platform: '1',
};
const tatuapeL11Platform: RoutingPlace = {
  ...tatuapeStation,
  label: 'Estação Tatuapé, Linha 11',
  platform: '2',
};
const twoLineItinerary: RoutingItinerary = {
  id: 'story:line-l3-l11',
  startTime: '2026-10-16T14:00:00-03:00',
  endTime: '2026-10-16T14:27:00-03:00',
  duration: 1_620,
  transfers: 1,
  walkingDuration: 180,
  walkingDistance: 120,
  legs: [
    storyRailLeg(
      'story:line-l3-to-tatuape',
      'L3',
      JOURNEY_STORY_LINE_ORIGIN,
      tatuapeL3Platform,
      '2026-10-16T14:00:00-03:00',
      '2026-10-16T14:13:00-03:00',
      780,
      [
        [JOURNEY_STORY_LINE_ORIGIN.longitude, JOURNEY_STORY_LINE_ORIGIN.latitude],
        [tatuapeStation.longitude, tatuapeStation.latitude],
      ],
    ),
    walkingLeg(
      'story:line-transfer-at-tatuape',
      tatuapeL3Platform,
      tatuapeL11Platform,
      '2026-10-16T14:13:00-03:00',
      '2026-10-16T14:16:00-03:00',
      'TRANSFER',
      [
        [tatuapeStation.longitude, tatuapeStation.latitude],
        [tatuapeStation.longitude + 0.0003, tatuapeStation.latitude - 0.0002],
      ],
      180,
      120,
      [{
        relativeDirection: 'CONTINUE',
        streetName: 'Passarela entre plataformas',
        distance: 120,
      }],
    ),
    storyRailLeg(
      'story:line-l11-to-itaquera',
      'L11',
      tatuapeL11Platform,
      JOURNEY_STORY_LINE_DESTINATION,
      '2026-10-16T14:18:00-03:00',
      '2026-10-16T14:27:00-03:00',
      540,
      [
        [tatuapeStation.longitude, tatuapeStation.latitude],
        [-23.5405, -46.52],
        [JOURNEY_STORY_LINE_DESTINATION.longitude, JOURNEY_STORY_LINE_DESTINATION.latitude],
      ],
      [],
      true,
    ),
  ],
};

const fourBusSourceLeg = lessWalkingItinerary.legs.find((leg) => leg.mode === 'BUS');
if (!fourBusSourceLeg) throw new Error('The line sequence story needs a bus leg');

const sequenceStops: RoutingLocation[] = [
  JOURNEY_STORY_LINE_ORIGIN,
  { latitude: -23.547, longitude: -46.606, label: 'Parada de demonstração 1' },
  { ...tatuapeStation },
  { latitude: -23.541, longitude: -46.51, label: 'Parada de demonstração 3' },
  JOURNEY_STORY_LINE_DESTINATION,
];
const fourBusRoutes = [
  { shortName: '701U-10', color: '002F6C', name: 'Metrô Santana - Cid. Universitária', start: '14:00', end: '14:10', duration: 600 },
  { shortName: '875A-10', color: '0082BA', name: 'Aeroporto - Perdizes', start: '14:10', end: '14:21', duration: 660 },
  { shortName: '2033-10', color: '002F6C', name: 'Vl. Sabrina - Shop. D', start: '14:21', end: '14:34', duration: 780 },
  { shortName: '607A-10', color: '0082BA', name: 'Jd. Apurá - Socorro', start: '14:34', end: '14:45', duration: 660 },
];
const storyTime = (time: string) => `2026-10-16T${time}:00-03:00`;
const fourBusLegs: RoutingLeg[] = fourBusRoutes.map((route, index) => {
  const from = sequenceStops[index];
  const to = sequenceStops[index + 1];
  if (!from || !to) throw new Error('The line sequence story needs five stops');
  return {
    ...fourBusSourceLeg,
    id: `story:four-buses:${index + 1}`,
    routeId: `story:four-buses:${route.shortName}`,
    routeShortName: route.shortName,
    routeLongName: route.name,
    routeColor: route.color,
    headsign: route.name.split(' - ')[1],
    from,
    to,
    startTime: storyTime(route.start),
    endTime: storyTime(route.end),
    scheduledStartTime: storyTime(route.start),
    scheduledEndTime: storyTime(route.end),
    duration: route.duration,
    distance: 5_000,
    intermediateStops: [],
    geometry: encodePolyline([
      [from.longitude, from.latitude],
      [(from.longitude + to.longitude) / 2, (from.latitude + to.latitude) / 2],
      [to.longitude, to.latitude],
    ]),
  };
});
const fourBusItinerary: RoutingItinerary = {
  id: 'story:four-buses',
  startTime: '2026-10-16T14:00:00-03:00',
  endTime: '2026-10-16T14:45:00-03:00',
  duration: 2_700,
  transfers: 3,
  walkingDuration: 0,
  walkingDistance: 0,
  legs: fourBusLegs,
};

export const JOURNEY_STORY_LINE_SEQUENCE_PLAN: RoutingPlan = {
  ...JOURNEY_STORY_PLAN,
  warnings: [],
  itineraries: [directLineItinerary, twoLineItinerary, fourBusItinerary],
};

export const JOURNEY_STORY_NO_ROUTES: RoutingPlan = {
  status: 'NO_ROUTES',
  generatedAt: '2026-10-16T17:00:00.000Z',
  warnings: [],
  itineraries: [],
};

export const JOURNEY_STORY_UNAVAILABLE: RoutingPlan = {
  status: 'UNAVAILABLE',
  generatedAt: '2026-10-16T17:00:00.000Z',
  warnings: [],
  itineraries: [],
};
