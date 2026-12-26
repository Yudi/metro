import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import {
  routingItineraryPattern,
  selectRoutingItineraries,
  type RoutingItinerary,
  type RoutingTransitMode,
} from '@metro/shared/routing-contracts';
import {
  BACKUP_DISCOVERY_WINDOW_SECONDS,
  MAX_MOTIS_LEG_ALTERNATIVES,
  MAX_MOTIS_PRE_POST_TRANSIT_SECONDS,
  MotisRoutingClient,
  type MotisRoutingSearchOptions,
} from './motis-routing.client';
import { DEFAULT_UNKNOWN_TRANSFER_BOARDING_SECONDS } from './routing.bus-alternatives';
import { MotisTransferRulesLoader } from './motis-transfer-rules.loader';
import { validateMotisRoutingTransfers } from './motis-transfer-validation';
import { normalizeMotisPlan } from './motis-routing.normalizer';
import { RoutingService } from './routing.service';
import { JourneyPreference } from './routing.graphql';

const liveUrl = process.env['MOTIS_LIVE_TEST_URL'];
const liveSuite = liveUrl ? describe : describe.skip;

const journeys: Array<{
  name: string;
  origin: { label: string; latitude: number; longitude: number };
  destination: { label: string; latitude: number; longitude: number };
  modes: RoutingTransitMode[];
  expectedMode: 'BUS' | 'RAIL';
  transfer: boolean;
  departureOffsetMinutes?: number;
  departureTime?: string;
  requireFeedTag?: string;
  quality?:
    | 'direct-line-3'
    | 'sensible-bus-options'
    | 'shared-stop-alternatives'
    | 'low-walk-diversity'
    | 'timetable-backup-options'
    | 'station-access';
}> = [
  ...([['BUS', 'RAIL'], ['RAIL']] satisfies RoutingTransitMode[][]).map((modes) => ({
    name: `Paraíso → Estudantes: 23:37 station access (${modes.join(', ')})`,
    origin: { label: 'Estação Paraíso', latitude: -23.576102, longitude: -46.6404782 },
    destination: {
      label: 'Estação Estudantes', latitude: -23.5153827, longitude: -46.1841699,
    },
    modes,
    expectedMode: 'RAIL' as const,
    transfer: true,
    departureTime: '2026-10-16T23:37:00-03:00',
    requireFeedTag: 'preferred',
    quality: 'station-access' as const,
  })),
  {
    name: 'Sé → Corinthians-Itaquera',
    origin: { label: 'Sé', latitude: -23.550503, longitude: -46.633305 },
    destination: {
      label: 'Corinthians-Itaquera',
      latitude: -23.542411,
      longitude: -46.471964,
    },
    modes: ['BUS', 'RAIL'],
    expectedMode: 'RAIL',
    transfer: false,
    departureTime: '2026-10-16T21:08:00-03:00',
    requireFeedTag: 'preferred',
    quality: 'direct-line-3',
  },
  {
    name: 'Condomínio On Paulista → Pao com carne',
    origin: {
      label: 'Condomínio On Paulista, Viaduto Santa Generosa, 10',
      latitude: -23.5760443,
      longitude: -46.6417828,
    },
    destination: {
      label: 'Pao com carne, Rua Joaquim Floriano',
      latitude: -23.5849541,
      longitude: -46.6757294,
    },
    modes: ['BUS', 'RAIL'],
    expectedMode: 'BUS',
    transfer: false,
    departureTime: '2026-10-16T21:08:00-03:00',
    quality: 'sensible-bus-options',
  },
  {
    name: 'Condomínio On Paulista → Pao com carne: 21:48 access tradeoff',
    origin: {
      label: 'Condomínio On Paulista, Viaduto Santa Generosa, 10',
      latitude: -23.5760443,
      longitude: -46.6417828,
    },
    destination: {
      label: 'Pao com carne, Rua Joaquim Floriano',
      latitude: -23.5849541,
      longitude: -46.6757294,
    },
    modes: ['BUS', 'RAIL'],
    expectedMode: 'BUS',
    transfer: false,
    departureTime: '2026-10-16T21:48:00-03:00',
    quality: 'low-walk-diversity',
  },
  {
    name: 'Condomínio On Paulista → Pao com carne: 22:19 missed-bus backup',
    origin: {
      label: 'Condomínio On Paulista, Viaduto Santa Generosa, 10',
      latitude: -23.5760443,
      longitude: -46.6417828,
    },
    destination: {
      label: 'Pao com carne, Rua Joaquim Floriano',
      latitude: -23.5849541,
      longitude: -46.6757294,
    },
    modes: ['BUS', 'RAIL'],
    expectedMode: 'BUS',
    transfer: false,
    departureTime: '2026-10-16T22:19:00-03:00',
    quality: 'timetable-backup-options',
  },
  {
    name: 'Jabaquara → Santana',
    origin: { label: 'Estação Jabaquara', latitude: -23.646558, longitude: -46.64107 },
    destination: { label: 'Estação Santana', latitude: -23.50253, longitude: -46.62535 },
    modes: ['RAIL'],
    expectedMode: 'RAIL',
    transfer: false,
  },
  {
    name: 'Vila Madalena → Faria Lima',
    origin: { label: 'Estação Vila Madalena', latitude: -23.5465, longitude: -46.6913 },
    destination: { label: 'Estação Faria Lima', latitude: -23.5672, longitude: -46.6933 },
    modes: ['RAIL'],
    expectedMode: 'RAIL',
    transfer: true,
  },
  {
    name: 'MASP → Parque Ibirapuera',
    origin: { label: 'MASP', latitude: -23.5614, longitude: -46.6559 },
    destination: { label: 'Parque Ibirapuera', latitude: -23.5885, longitude: -46.6588 },
    modes: ['BUS'],
    expectedMode: 'BUS',
    transfer: false,
  },
  {
    name: 'ARTESP route 290: Terminal Diadema → Terminal Jabaquara',
    origin: {
      label: 'Terminal Metropolitano Diadema',
      latitude: -23.68438,
      longitude: -46.626088,
    },
    destination: {
      label: 'Terminal Metropolitano Jabaquara',
      latitude: -23.646758,
      longitude: -46.63948,
    },
    modes: ['BUS'],
    expectedMode: 'BUS',
    transfer: false,
    requireFeedTag: 'artesp',
  },
  {
    name: 'SPTrans shared stop corridor 70016563 → 440015163',
    origin: {
      label: 'Parada 1 - Getúlio Vargas C/B',
      latitude: -23.559813,
      longitude: -46.654737,
    },
    destination: {
      label: 'Parada 1 - José Maria Lisboa - C/B',
      latitude: -23.56789,
      longitude: -46.659843,
    },
    modes: ['BUS'],
    expectedMode: 'BUS',
    transfer: false,
    departureTime: '2026-10-16T16:33:23-03:00',
    quality: 'shared-stop-alternatives',
  },
  {
    name: 'Sé → Pinheiros',
    origin: { label: 'Praça da Sé', latitude: -23.55052, longitude: -46.633309 },
    destination: { label: 'Estação Pinheiros', latitude: -23.5661, longitude: -46.7011 },
    modes: ['BUS', 'RAIL'],
    expectedMode: 'RAIL',
    transfer: false,
  },
];

liveSuite('prepared São Paulo routing data', () => {
  // Replay archived service weeks without changing the clock for live runs.
  const replayDeparture = process.env['MOTIS_LIVE_DEPARTURE_TIME'];
  const departureTime = replayDeparture ?? new Date(Date.now() + 5 * 60_000).toISOString();
  const config = new ConfigService({
    ROUTING_ENABLED: true,
    MOTIS_URL: liveUrl,
    MOTIS_ESTIMATED_FEED_TAGS: 'sptrans,preferred,artesp',
    MOTIS_TRANSFER_RULES_PATH: process.env['MOTIS_LIVE_TRANSFER_RULES_PATH'],
  });
  const client = new MotisRoutingClient(new HttpService(), config);
  const transferRulesLoader = new MotisTransferRulesLoader(config);
  const rawTransitSearches: Array<{
    minimumTransferMinutes: number;
    numLegAlternatives: number;
    additionalTransferMinutes: number;
    maxPreTransitSeconds: number;
    maxPostTransitSeconds: number;
    timetableWindowSeconds: number;
    payload: unknown;
  }> = [];
  const originalPlanTransit = client.planTransit.bind(client);
  client.planTransit = async (
    request,
    minimumTransferMinutes = 0,
    numLegAlternatives = request.modes.includes('BUS')
      ? MAX_MOTIS_LEG_ALTERNATIVES
      : 0,
    additionalTransferMinutes = 0,
    searchOptions: MotisRoutingSearchOptions = {},
    signal?: AbortSignal,
  ) => {
    const payload = await originalPlanTransit(
      request,
      minimumTransferMinutes,
      numLegAlternatives,
      additionalTransferMinutes,
      searchOptions,
      signal,
    );
    rawTransitSearches.push({
      minimumTransferMinutes,
      numLegAlternatives,
      additionalTransferMinutes,
      maxPreTransitSeconds:
        searchOptions.maxPreTransitSeconds ?? MAX_MOTIS_PRE_POST_TRANSIT_SECONDS,
      maxPostTransitSeconds:
        searchOptions.maxPostTransitSeconds ?? MAX_MOTIS_PRE_POST_TRANSIT_SECONDS,
      timetableWindowSeconds: searchOptions.timetableWindowSeconds ?? 0,
      payload,
    });
    return payload;
  };
  const service = new RoutingService(
    client,
    config,
    transferRulesLoader,
  );
  const results: unknown[] = [];

  afterEach(() => {
    rawTransitSearches.length = 0;
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    const output = process.env['MOTIS_LIVE_REPORT_PATH'];
    if (!output) return;
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify({
      generatedAt: new Date().toISOString(),
      departureTime,
      journeys: results,
    }, null, 2) + '\n');
  });

  it('Condomínio On Paulista → Intermunicipal uses physical walking time', async () => {
    const payload = await client.planDirectWalk({
      origin: {
        label: 'Condomínio On Paulista',
        latitude: -23.5760443,
        longitude: -46.6417828,
      },
      destination: {
        label: 'Intermunicipal',
        latitude: -23.573685,
        longitude: -46.641466,
      },
      modes: ['BUS'],
      preference: 'EARLIEST_ARRIVAL',
      departureTime: '2026-10-16T21:08:00-03:00',
    });
    const direct = isRecord(payload) && Array.isArray(payload['direct'])
      ? payload['direct'].find(isRecord) : undefined;
    results.push({
      name: 'Condomínio On Paulista → Intermunicipal: physical walking time',
      rawWalkingResponse: payload,
    });
    expect(direct).toBeDefined();
    if (!direct || !Array.isArray(direct['legs'])) return;
    const walk = direct['legs'].find(isRecord);
    expect(walk?.['mode']).toBe('WALK');
    // This imported OSM path is about 282 m. The unpatched router counted
    // sidewalk preference penalties as 552 seconds of travel, missing buses.
    // The official image omits snap-connector geometry/distance; the adapter
    // must restore them while preserving the engine's physical travel time.
    const normalized = normalizeMotisPlan(payload, {
      request: {
        origin: { label: 'Origem', latitude: -23.5760443, longitude: -46.6417828 },
        destination: { label: 'Destino', latitude: -23.573685, longitude: -46.641466 },
        modes: ['BUS'], preference: 'EARLIEST_ARRIVAL', departureTime: '2026-10-16T21:08:00-03:00',
      }, estimatedFeedTags: [],
    });
    expect(normalized.itineraries).toHaveLength(1);
    expect(normalized.itineraries[0].walkingDistance).toBeGreaterThan(250);
    expect(normalized.itineraries[0].walkingDistance).toBeLessThan(350);
    expect(getNumber(direct['duration'])).toBeGreaterThan(180);
    expect(getNumber(direct['duration'])).toBeLessThan(360);
  }, 180_000);

  it.each(journeys)('$name returns a feasible real transit itinerary', async (journey) => {
    const fixedDeparture = journey.departureTime ?? replayDeparture;
    if (fixedDeparture) {
      jest.spyOn(Date, 'now').mockReturnValue(
        Date.parse(fixedDeparture) - 5 * 60_000,
      );
    }
    const journeyDepartureTime = fixedDeparture ?? new Date(
      Date.now() + (journey.departureOffsetMinutes ?? 5) * 60_000,
    ).toISOString();
    const startedAt = performance.now();
    const plan = await service.plan({
      origin: journey.origin,
      destination: journey.destination,
      modes: journey.modes,
      preference: JourneyPreference.EARLIEST_ARRIVAL,
      departureTime: journeyDepartureTime,
    });
    const elapsedMs = Math.round(performance.now() - startedAt);
    const feasibleItineraries = plan.itineraries.filter((option) =>
      option.legs.some((leg) => leg.mode === journey.expectedMode) &&
      (!journey.transfer || option.transfers > 0),
    );
    const busAlternativeGroups = feasibleItineraries.flatMap((option, index) =>
      option.legs.flatMap((leg) =>
        leg.mode === 'BUS' && leg.busAlternatives?.length
          ? [{
              itineraryIndex: index,
              primaryRoute: leg.routeShortName,
              alternatives: leg.busAlternatives.map((alternative) => ({
                routeId: alternative.routeId,
                routeShortName: alternative.routeShortName,
                tripId: alternative.tripId,
                startTime: alternative.startTime,
                endTime: alternative.endTime,
              })),
            }]
          : [],
      ),
    );
    const itinerary = feasibleItineraries[0];
    results.push({
      name: journey.name,
      departureTime: journeyDepartureTime,
      elapsedMs,
      status: plan.status,
      warnings: plan.warnings,
      fullPlan: plan,
      returnedOptions: plan.itineraries.length,
      planBytes: Buffer.byteLength(JSON.stringify(plan)),
      allCandidates: plan.itineraries.map(summarizeItinerary),
      displayedCandidates: selectRoutingItineraries(
        plan.itineraries, 'EARLIEST_ARRIVAL',
      ).map(summarizeItinerary),
      rawSearches: rawTransitSearches.map((search) => ({
        minimumTransferMinutes: search.minimumTransferMinutes,
        numLegAlternatives: search.numLegAlternatives,
        additionalTransferMinutes: search.additionalTransferMinutes,
        maxPreTransitSeconds: search.maxPreTransitSeconds,
        maxPostTransitSeconds: search.maxPostTransitSeconds,
        timetableWindowSeconds: search.timetableWindowSeconds,
        candidates: summarizeRawCandidates(search.payload),
      })),
      busAlternativeGroups,
      selectedItinerary: itinerary && summarizeItinerary(itinerary),
    });

    expect(plan.status).toBe('OK');
    expect(itinerary).toBeDefined();
    if (!itinerary) return;
    const transferRules = await transferRulesLoader.load() ?? [];
    const physicalPatterns = plan.itineraries.map(routingItineraryPattern);
    expect(new Set(physicalPatterns).size).toBe(physicalPatterns.length);
    for (const search of rawTransitSearches) {
      if (search.timetableWindowSeconds === 0) continue;
      const windowStart = Math.ceil(Date.parse(journeyDepartureTime) / 60_000) * 60_000;
      for (const candidate of summarizeRawCandidates(search.payload)) {
        expect(Date.parse(candidate.startTime ?? '')).toBeGreaterThanOrEqual(windowStart);
        expect(Date.parse(candidate.startTime ?? '')).toBeLessThan(
          windowStart + search.timetableWindowSeconds * 1_000,
        );
      }
    }
    for (const option of plan.itineraries) {
      expect(Date.parse(option.startTime)).toBeGreaterThanOrEqual(Date.parse(journeyDepartureTime));
      expect(option.legs.every((leg) => leg.mode === 'WALK' || journey.modes.includes(leg.mode))).toBe(true);
      for (let index = 1; index < option.legs.length; index += 1) {
        expect(Date.parse(option.legs[index].startTime))
          .toBeGreaterThanOrEqual(Date.parse(option.legs[index - 1].endTime));
      }
      expect(validateMotisRoutingTransfers(
        option,
        transferRules,
        DEFAULT_UNKNOWN_TRANSFER_BOARDING_SECONDS,
      ).allowed).toBe(true);
    }
    if (process.env['MOTIS_LIVE_REQUIRE_PREFERRED'] === '1' && journey.expectedMode === 'RAIL') {
      const preferredRail = itinerary.legs.filter((leg) =>
        leg.mode === 'RAIL' && leg.routeId?.startsWith('preferred_'),
      );
      expect(preferredRail.length).toBeGreaterThan(0);
      expect(preferredRail.every((leg) => leg.estimatedTimetable)).toBe(true);
    }
    for (let index = 1; index < itinerary.legs.length; index += 1) {
      expect(Date.parse(itinerary.legs[index].startTime))
        .toBeGreaterThanOrEqual(Date.parse(itinerary.legs[index - 1].endTime));
    }
    if (journey.transfer) expect(hasPhysicalTransferWalk(itinerary)).toBe(true);
    if (journey.quality === 'station-access') {
      const transit = itinerary.legs.filter((leg) => leg.mode !== 'WALK');
      const lastTransit = transit[transit.length - 1];
      expect(transit.every((leg) => leg.mode === 'RAIL')).toBe(true);
      expect(transit[0].routeShortName).toBe('L1');
      expect(lastTransit?.routeShortName).toBe('L11');
      expect(transit[0].from.stopId).toBe('preferred_rail:L1:PSO');
      expect(lastTransit?.to.stopId).toBe('preferred_rail:L11:EST');
      expect(Date.parse(itinerary.endTime)).toBeLessThanOrEqual(
        Date.parse('2026-10-17T01:22:00-03:00'),
      );
      // A train position on the tracks is not a pedestrian platform. The
      // coordinate query must reach Paraíso instead of backtracking to Ana
      // Rosa or adding the reported short 5290-10 feeder ride.
      const access = itinerary.legs.find((leg) => leg.walkKind === 'ACCESS');
      expect(access).toBeDefined();
      expect(access?.distance).toBeLessThan(350);
      const rawSequences = rawTransitSearches.flatMap((search) =>
        summarizeRawCandidates(search.payload).map((candidate) => candidate.lineSequence),
      );
      // Verify the engine stops generating the reported detour; an adapter
      // filter or a result-card limit must not be what makes it disappear.
      expect(rawSequences).not.toContainEqual(['5290-10', 'L1', 'L11']);
    }
    if (journey.requireFeedTag) {
      const feedLegs = itinerary.legs.filter((leg) =>
        leg.mode !== 'WALK' && leg.routeId?.startsWith(`${journey.requireFeedTag}_`),
      );
      expect(feedLegs.length).toBeGreaterThan(0);
      expect(feedLegs.every((leg) => leg.estimatedTimetable)).toBe(true);
    }
    if (journey.quality === 'direct-line-3') {
      const directLine3 = plan.itineraries.find((option) =>
        option.transfers === 0 && option.legs.some((leg) =>
          leg.mode === 'RAIL' && leg.routeShortName === 'L3',
        ) && option.legs.filter((leg) => leg.mode !== 'WALK').length === 1,
      );
      expect(directLine3).toBeDefined();
      const viaLine11 = plan.itineraries.find((option) =>
        option.legs.some((leg) =>
          leg.mode === 'RAIL' && leg.routeShortName === 'L11',
        ),
      );
      if (viaLine11) {
        expect(Date.parse(directLine3?.endTime ?? '')).toBeLessThanOrEqual(
          Date.parse(viaLine11.endTime),
        );
      }
    }
    if (journey.quality === 'sensible-bus-options') {
      const directBus = plan.itineraries.find((option) =>
        option.transfers === 0 && option.legs.some((leg) =>
          leg.mode === 'BUS' && leg.routeShortName === '477A-10',
        ) && option.legs.filter((leg) => leg.mode !== 'WALK').length === 1,
      );
      expect(directBus).toBeDefined();
    }
    if (journey.quality === 'shared-stop-alternatives') {
      const directBus = plan.itineraries.find((option) =>
        option.legs.some((leg) => leg.mode === 'BUS'),
      );
      const expandedSearch = rawTransitSearches.find((search) =>
        search.numLegAlternatives > 0 && search.maxPreTransitSeconds === MAX_MOTIS_PRE_POST_TRANSIT_SECONDS,
      );
      expect(directBus?.legs.find((leg) => leg.mode === 'BUS')?.routeShortName)
        .toBe('6450-10');
      expect(expandedSearch).toBeDefined();
      const rawAlternatives = summarizeRawCandidates(
        expandedSearch?.payload,
      ).flatMap((candidate) =>
        candidate.legs.flatMap((leg) => leg.busAlternatives ?? []),
      );
      expect(rawAlternatives.length).toBeGreaterThan(0);
      expect(rawAlternatives.every((alternative) =>
        Date.parse(alternative.endTime ?? '') >
          Date.parse(directBus?.endTime ?? ''),
      )).toBe(true);
      expect(busAlternativeGroups.some((group) => group.itineraryIndex === 0)).toBe(false);
      const laterSharedCorridor = busAlternativeGroups.find((group) =>
        group.primaryRoute === '6200-10',
      );
      expect(laterSharedCorridor?.alternatives.map((alternative) =>
        alternative.routeShortName,
      )).toEqual(expect.arrayContaining(['6913-10', '8605-10']));
    }
    if (journey.quality === 'low-walk-diversity') {
      const directBusFor = (route: string) => plan.itineraries.find((option) =>
        option.transfers === 0 && option.legs.filter((leg) => leg.mode !== 'WALK')
          .map((leg) => leg.routeShortName)
          .join(',') === route,
      );
      const railSide = directBusFor('6412-10');
      const lowWalkSide = directBusFor('477A-10');
      expect(railSide).toBeDefined();
      expect(lowWalkSide).toBeDefined();
      expect(railSide?.walkingDistance).toBeGreaterThan(lowWalkSide?.walkingDistance ?? Number.POSITIVE_INFINITY);
      expect(Date.parse(railSide?.endTime ?? '')).toBeLessThan(
        Date.parse(lowWalkSide?.endTime ?? ''),
      );
    }
    if (journey.quality === 'timetable-backup-options') {
      const directBusFor = (route: string) => plan.itineraries.find((option) =>
        option.transfers === 0 && option.legs.filter((leg) => leg.mode !== 'WALK')
          .map((leg) => leg.routeShortName)
          .join(',') === route,
      );
      expect(directBusFor('6412-10')).toBeDefined();
      expect(directBusFor('477A-10')).toBeDefined();
      expect(rawTransitSearches.some((search) =>
        search.timetableWindowSeconds === BACKUP_DISCOVERY_WINDOW_SECONDS,
      )).toBe(true);
    }
  }, 180_000);
});

function summarizeItinerary(itinerary: RoutingItinerary) {
  return {
    id: itinerary.id,
    startTime: itinerary.startTime,
    endTime: itinerary.endTime,
    durationSeconds: itinerary.duration,
    transfers: itinerary.transfers,
    walkingDurationSeconds: itinerary.walkingDuration,
    walkingDistanceMeters: Math.round(itinerary.walkingDistance),
    lineSequence: itinerary.legs
      .filter((leg) => leg.mode !== 'WALK')
      .map((leg) => leg.routeShortName ?? leg.routeLongName ?? leg.mode),
    legs: itinerary.legs.map((leg) => ({
      mode: leg.mode,
      routeShortName: leg.routeShortName,
      routeLongName: leg.routeLongName,
      routeId: leg.routeId,
      from: leg.from,
      to: leg.to,
      startTime: leg.startTime,
      endTime: leg.endTime,
      durationSeconds: leg.duration,
      distanceMeters: leg.distance,
      walkKind: leg.walkKind,
      geometry: leg.mode === 'WALK' ? leg.geometry : undefined,
      steps: leg.mode === 'WALK' ? leg.steps : undefined,
    })),
  };
}

function summarizeRawCandidates(payload: unknown) {
  if (!isRecord(payload) || !Array.isArray(payload['itineraries'])) return [];
  return payload['itineraries'].flatMap((value) => {
    if (!isRecord(value) || !Array.isArray(value['legs'])) return [];
    const legs = value['legs'].flatMap((leg) => isRecord(leg) ? [leg] : []);
    const lineSequence = legs
      .filter((leg) => leg['mode'] !== 'WALK')
      .map((leg) => getString(leg['routeShortName']) ?? getString(leg['routeLongName']) ?? '');
    return [{
      startTime: getString(value['startTime']),
      endTime: getString(value['endTime']),
      durationSeconds: getNumber(value['duration']),
      transfers: getNumber(value['transfers']),
      lineSequence,
      legs: legs.map((leg) => ({
        mode: getString(leg['mode']),
        routeShortName: getString(leg['routeShortName']),
        from: summarizeRawPlace(leg['from']),
        to: summarizeRawPlace(leg['to']),
        startTime: getString(leg['startTime']),
        endTime: getString(leg['endTime']),
        durationSeconds: getNumber(leg['duration']),
        distanceMeters: getNumber(leg['distance']),
        busAlternatives: summarizeRawBusAlternatives(leg['alternatives']),
      })),
    }];
  });
}

function summarizeRawBusAlternatives(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return value.flatMap((candidate) => {
    if (!Array.isArray(candidate)) return [];
    const legs = candidate.flatMap((leg) => isRecord(leg) ? [leg] : []);
    const busLegs = legs.filter((leg) => leg['mode'] === 'BUS');
    const firstLeg = legs[0];
    const lastLeg = legs[legs.length - 1];
    return busLegs.length > 0 && firstLeg && lastLeg
      ? [{
          lineSequence: busLegs.map((leg) => getString(leg['routeShortName']) ?? ''),
          startTime: getString(firstLeg['startTime']),
          endTime: getString(lastLeg['endTime']),
          busStartTime: getString(busLegs[0]?.['startTime']),
          busEndTime: getString(busLegs[0]?.['endTime']),
          fromStopId: getRecordString(busLegs[0]?.['from'], 'stopId'),
          toStopId: getRecordString(busLegs[0]?.['to'], 'stopId'),
        }]
      : [];
  });
}

function summarizeRawPlace(value: unknown) {
  if (!isRecord(value)) return undefined;
  return {
    name: getString(value['name']),
    latitude: getNumber(value['lat']),
    longitude: getNumber(value['lon']),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function getString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function getNumber(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

function getRecordString(value: unknown, key: string): string | undefined {
  return isRecord(value) ? getString(value[key]) : undefined;
}

function hasPhysicalTransferWalk(itinerary: RoutingItinerary): boolean {
  return itinerary.legs.some((leg, index, legs) =>
    leg.mode === 'WALK' && leg.duration > 0 &&
    index > 0 && index < legs.length - 1 &&
    legs.slice(0, index).some((previous) => previous.mode !== 'WALK') &&
    legs.slice(index + 1).some((next) => next.mode !== 'WALK'),
  );
}
