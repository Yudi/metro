import type {
  RoutingItinerary,
  RoutingLeg,
  RoutingPlace,
  RoutingRequest,
  RoutingTransferRule,
} from '@metro/shared/routing-contracts';
import { routingItineraryPattern } from '@metro/shared/routing-contracts';
import {
  findInterchangeableBusAlternatives,
  pruneIncompatibleAdjacentBusAlternatives,
} from './routing.bus-alternatives';
import {
  BUS_ALTERNATIVES_INCOMPLETE_WARNING,
  MAX_MOTIS_LEG_ALTERNATIVES,
} from './motis-routing.limits';
import { motisDatasetTag } from './motis-source-identities';
import { restoreWalkingConnectors } from './routing.walk-connectors';
import {
  GEOMETRY_WARNING,
  normalizeMode,
  normalizePlace,
  normalizePlaces,
  normalizeGeometry,
  normalizeSteps,
  optionalProperty,
  optionalIdentifier,
  isRecord,
  boundedIdentifier,
  nonNegativeNumber,
  nonNegativeInteger,
  isoDateTime,
  boundedOpaqueId,
  localId,
  isMissingOpaqueId,
  isRawWalkLeg,
  stableDirectWalkIdentity,
} from './motis-routing.parser';

const MAX_INPUT_ITINERARIES = 64;
const MAX_LEGS_PER_ITINERARY = 64;
const MAX_STOPS_PER_LEG = 256;
const MAX_STEPS_PER_LEG = 512;
const INVALID_RESPONSE_WARNING =
  'Algumas opções foram omitidas porque a resposta do planejador estava incompleta.';
const CANCELLED_WARNING = 'Opções com trechos cancelados ou indisponíveis foram omitidas.';
const TIMELINE_WARNING =
  'Opções com horários incompatíveis entre os trechos foram omitidas.';
const MODE_WARNING = 'Opções com meios fora da seleção foram omitidas.';
const WALK_DISTANCE_WARNING =
  'Uma opção sem distância de caminhada foi omitida para não estimar esse valor.';
const ESTIMATED_TIMETABLE_WARNING =
  'Alguns horários intermediários usam estimativas fornecidas pelo conjunto de horários.';

export interface MotisNormalizationOptions {
  request: RoutingRequest;
  estimatedFeedTags: readonly string[];
  transferRules?: readonly RoutingTransferRule[];
  /** The known query-added footpath reservation, not physical walking time. */
  additionalTransferTimeSeconds?: number;
}

export interface MotisNormalizationResult {
  itineraries: RoutingItinerary[];
  warnings: string[];
}

export class InvalidMotisResponseError extends Error {
  constructor() {
    super('MOTIS returned an invalid routing response.');
    this.name = 'InvalidMotisResponseError';
  }
}

export function normalizeMotisPlan(
  payload: unknown,
  options: MotisNormalizationOptions,
): MotisNormalizationResult {
  if (!isRecord(payload)) throw new InvalidMotisResponseError();

  const itineraries = payload['itineraries'];
  const direct = payload['direct'];
  if (!Array.isArray(itineraries) || !Array.isArray(direct)) {
    throw new InvalidMotisResponseError();
  }
  if (itineraries.length + direct.length > MAX_INPUT_ITINERARIES) {
    throw new InvalidMotisResponseError();
  }

  const warnings = new Set<string>();
  const normalized: RoutingItinerary[] = [];
  const seen = new Set<string>();

  const addCandidate = (candidate: unknown, directWalkCandidate: boolean) => {
    const result = normalizeItinerary(candidate, options, directWalkCandidate);
    if (!result.itinerary) {
      if (result.reason) warnings.add(result.reason);
      return;
    }

    if (seen.has(result.itinerary.id)) return;
    seen.add(result.itinerary.id);
    normalized.push(result.itinerary);
    for (const warning of result.warnings) warnings.add(warning);
  };

  for (const candidate of itineraries) addCandidate(candidate, false);
  for (const candidate of direct) addCandidate(candidate, true);

  return { itineraries: normalized, warnings: [...warnings] };
}

type ItineraryResult = {
  itinerary?: RoutingItinerary;
  reason?: string;
  warnings: string[];
};

function normalizeItinerary(
  value: unknown,
  options: MotisNormalizationOptions,
  directWalkCandidate: boolean,
): ItineraryResult {
  if (!isRecord(value)) {
    return { reason: INVALID_RESPONSE_WARNING, warnings: [] };
  }

  const rawLegs = value['legs'];
  const opaqueId = boundedOpaqueId(value['id']);
  const startTime = isoDateTime(value['startTime']);
  const endTime = isoDateTime(value['endTime']);
  const duration = nonNegativeNumber(value['duration']);
  const transfers = nonNegativeInteger(value['transfers']);
  const canSynthesizeDirectId =
    directWalkCandidate &&
    isMissingOpaqueId(value['id']) &&
    Array.isArray(rawLegs) &&
    rawLegs.length > 0 &&
    rawLegs.length <= MAX_LEGS_PER_ITINERARY &&
    rawLegs.every(isRawWalkLeg);
  const itineraryId = opaqueId
    ? localId(opaqueId)
    : canSynthesizeDirectId
      ? localId(`direct-walk:${stableDirectWalkIdentity(rawLegs)}`)
      : undefined;

  if (
    !Array.isArray(rawLegs) ||
    rawLegs.length === 0 ||
    rawLegs.length > MAX_LEGS_PER_ITINERARY ||
    !itineraryId ||
    !startTime ||
    !endTime ||
    duration === undefined ||
    transfers === undefined
  ) {
    return { reason: INVALID_RESPONSE_WARNING, warnings: [] };
  }

  const warnings: string[] = [];
  const legs: RoutingLeg[] = [];
  let excludedMode = false;
  let cancelled = false;
  let invalidLeg = false;

  for (const [index, rawLeg] of rawLegs.entries()) {
    const result = normalizeLeg(rawLeg, options, itineraryId, index);
    if (result.reason === 'mode') excludedMode = true;
    else if (result.reason === 'cancelled') cancelled = true;
    else if (result.reason) invalidLeg = true;
    if (result.leg) legs.push(result.leg);
    warnings.push(...result.warnings);
  }

  if (excludedMode) return { reason: MODE_WARNING, warnings: [] };
  if (cancelled) return { reason: CANCELLED_WARNING, warnings: [] };
  if (invalidLeg || legs.length !== rawLegs.length) {
    return { reason: INVALID_RESPONSE_WARNING, warnings: [] };
  }

  if (legs.some((leg) => leg.mode === 'WALK' && leg.distance === undefined)) {
    return { reason: WALK_DISTANCE_WARNING, warnings: [] };
  }

  if (!hasValidTimeline(legs)) {
    return { reason: TIMELINE_WARNING, warnings: [] };
  }

  const firstLeg = legs[0];
  const lastLeg = legs[legs.length - 1];
  if (!firstLeg || !lastLeg) {
    return { reason: INVALID_RESPONSE_WARNING, warnings: [] };
  }
  const actualStart = Date.parse(firstLeg.startTime);
  const actualEnd = Date.parse(lastLeg.endTime);
  const responseStart = Date.parse(startTime);
  const responseEnd = Date.parse(endTime);
  const elapsedSeconds = (actualEnd - actualStart) / 1000;
  const requestedDeparture = options.request.departureTime
    ? Date.parse(options.request.departureTime)
    : undefined;
  if (
    actualStart !== responseStart ||
    actualEnd !== responseEnd ||
    Math.abs(elapsedSeconds - duration) > 60 ||
    (requestedDeparture !== undefined && actualStart < requestedDeparture)
  ) {
    return { reason: TIMELINE_WARNING, warnings: [] };
  }

  applyRequestedEndpointLabels(legs, options.request);
  markWalkKinds(legs);
  removeQueryBoardingReservation(legs, options.additionalTransferTimeSeconds ?? 0);
  let walkingDuration = 0;
  let walkingDistance = 0;
  let hasEstimatedTimetable = false;
  for (const leg of legs) {
    if (leg.mode === 'WALK') {
      walkingDuration += leg.duration;
      if (leg.distance !== undefined) walkingDistance += leg.distance;
    }
    if (leg.estimatedTimetable) hasEstimatedTimetable = true;
  }

  if (hasEstimatedTimetable) warnings.push(ESTIMATED_TIMETABLE_WARNING);

  const itinerary: RoutingItinerary = {
    id: itineraryId,
    startTime,
    endTime,
    duration,
    transfers,
    walkingDuration,
    walkingDistance,
    legs,
  };
  // A retry can keep the same transit instance while finding a different exit
  // or transfer path. Both choices need stable, distinct selection identities.
  itinerary.id = localId(JSON.stringify([itineraryId, routingItineraryPattern(itinerary)]));

  for (const [index, rawLeg] of rawLegs.entries()) {
    const normalizedLeg = legs[index];
    if (!normalizedLeg || normalizedLeg.mode !== 'BUS') continue;

    const rawAlternatives = isRecord(rawLeg) ? rawLeg['alternatives'] : undefined;
    if (
      Array.isArray(rawAlternatives) &&
      rawAlternatives.length >= MAX_MOTIS_LEG_ALTERNATIVES
    ) {
      warnings.push(BUS_ALTERNATIVES_INCOMPLETE_WARNING);
    }

    const candidateSequences = normalizeBusAlternativeSequences(
      rawAlternatives,
      options,
      itineraryId,
      index,
      itinerary,
    );
    const busAlternatives = findInterchangeableBusAlternatives(
      itinerary,
      index,
      candidateSequences,
      options.request,
      options.transferRules ?? [],
    );
    if (busAlternatives.length > 0) {
      normalizedLeg.busAlternatives = busAlternatives;
    }
  }
  pruneIncompatibleAdjacentBusAlternatives(
    itinerary,
    options.request,
    options.transferRules ?? [],
  );

  return { itinerary, warnings };
}

type LegResult = {
  leg?: RoutingLeg;
  reason?: 'mode' | 'cancelled' | 'invalid';
  warnings: string[];
};

function normalizeLeg(
  value: unknown,
  options: MotisNormalizationOptions,
  itineraryId: string,
  index: number,
): LegResult {
  if (!isRecord(value)) {
    return { reason: 'invalid', warnings: [] };
  }

  if (value['cancelled'] === true) {
    return { reason: 'cancelled', warnings: [] };
  }

  const mode = normalizeMode(value['mode'], options.request.modes);
  if (!mode) return { reason: 'mode', warnings: [] };

  const startTime = isoDateTime(value['startTime']);
  const endTime = isoDateTime(value['endTime']);
  const scheduledStartTime = isoDateTime(value['scheduledStartTime']);
  const scheduledEndTime = isoDateTime(value['scheduledEndTime']);
  const duration = nonNegativeNumber(value['duration']);
  const from = normalizePlace(value['from']);
  const to = normalizePlace(value['to']);
  const realTime = value['realTime'];
  const rawSteps = value['steps'];
  const rawIntermediateStops = value['intermediateStops'];

  if (
    !startTime ||
    !endTime ||
    !scheduledStartTime ||
    !scheduledEndTime ||
    duration === undefined ||
    !from ||
    !to ||
    typeof realTime !== 'boolean' ||
    Date.parse(endTime) < Date.parse(startTime) ||
    (Array.isArray(rawSteps) && rawSteps.length > MAX_STEPS_PER_LEG) ||
    (Array.isArray(rawIntermediateStops) &&
      rawIntermediateStops.length > MAX_STOPS_PER_LEG)
  ) {
    return { reason: 'invalid', warnings: [] };
  }

  const warnings: string[] = [];
  let distance = nonNegativeNumber(value['distance']);
  let geometry = normalizeGeometry(value['legGeometry']);
  if (!geometry) warnings.push(GEOMETRY_WARNING);

  let steps = normalizeSteps(value['steps'], warnings);
  if (mode === 'WALK') {
    const restored = restoreWalkingConnectors(from, to, geometry, distance, steps);
    if (restored.invalid) return { reason: 'invalid', warnings: [] };
    ({ distance, geometry, steps } = restored);
  }
  const intermediateStops = normalizePlaces(value['intermediateStops']);
  const tripTo = normalizePlace(value['tripTo']);
  if (value['intermediateStops'] != null && !intermediateStops) {
    return { reason: 'invalid', warnings: [] };
  }

  const tripId = boundedIdentifier(value['tripId']);
  const sourceTag = [
    value['routeId'],
    from.stopId,
    from.parentStopId,
    to.stopId,
    to.parentStopId,
    ...(intermediateStops ?? []).flatMap((stop) => [stop.stopId, stop.parentStopId]),
  ]
    .map(motisDatasetTag)
    .find((tag) => tag !== undefined);
  const estimatedTimetable = sourceTag !== undefined
    ? options.estimatedFeedTags.includes(sourceTag)
    : Boolean(
        tripId &&
          options.estimatedFeedTags.some((tag) => tripId.startsWith(`${tag}_`)),
      );

  return {
    leg: {
      id: localId(
        `${itineraryId}\u0000${index}\u0000${tripId ?? ''}\u0000${startTime}\u0000${endTime}`,
      ),
      mode,
      from,
      to,
      startTime,
      endTime,
      scheduledStartTime,
      scheduledEndTime,
      duration,
      ...(distance === undefined ? {} : { distance }),
      realTime,
      estimatedTimetable,
      ...optionalIdentifier('routeId', value['routeId']),
      ...optionalProperty('routeShortName', value['routeShortName']),
      ...optionalProperty('routeLongName', value['routeLongName']),
      ...optionalProperty('routeColor', value['routeColor']),
      ...optionalProperty('routeTextColor', value['routeTextColor']),
      ...optionalIdentifier('directionId', value['directionId']),
      ...optionalProperty('headsign', value['headsign']),
      ...(tripId ? { tripId } : {}),
      ...(tripTo ? { tripTo } : {}),
      intermediateStops: intermediateStops ?? [],
      ...(geometry ? { geometry } : {}),
      steps,
      ...(typeof value['interlineWithPreviousLeg'] === 'boolean'
        ? { interlineWithPreviousLeg: value['interlineWithPreviousLeg'] }
        : {}),
    },
    warnings,
  };
}

function normalizeBusAlternativeSequences(
  value: unknown,
  options: MotisNormalizationOptions,
  itineraryId: string,
  legIndex: number,
  parent: RoutingItinerary,
): RoutingLeg[][] {
  if (!Array.isArray(value)) return [];

  const sequences: RoutingLeg[][] = [];
  for (const [alternativeIndex, candidate] of value
    .slice(0, MAX_MOTIS_LEG_ALTERNATIVES)
    .entries()) {
    if (
      !Array.isArray(candidate) ||
      candidate.length === 0 ||
      candidate.length > MAX_LEGS_PER_ITINERARY
    ) {
      continue;
    }

    const legs: RoutingLeg[] = [];
    let valid = true;
    for (const [candidateLegIndex, rawLeg] of candidate.entries()) {
      const result = normalizeLeg(
        rawLeg,
        options,
        `${itineraryId}:alternative:${legIndex}:${alternativeIndex}`,
        candidateLegIndex,
      );
      if (!result.leg || result.reason) {
        valid = false;
        break;
      }
      legs.push(result.leg);
    }

    if (valid && hasValidTimeline(legs)) {
      const firstTransit = legs.findIndex((leg) => leg.mode !== 'WALK');
      for (const [index, leg] of legs.entries()) {
        if (leg.mode !== 'WALK') continue;
        const hasAdjacentTransit = index < firstTransit
          ? parent.legs.slice(0, legIndex).some((item) => item.mode !== 'WALK')
          : parent.legs.slice(legIndex + 1).some((item) => item.mode !== 'WALK');
        leg.walkKind = hasAdjacentTransit ? 'TRANSFER' : index < firstTransit ? 'ACCESS' : 'EGRESS';
      }
      removeQueryBoardingReservation(legs, options.additionalTransferTimeSeconds ?? 0);
      sequences.push(legs);
    }
  }

  return sequences;
}

function markWalkKinds(legs: RoutingLeg[]): void {
  const transitIndices = legs.flatMap((leg, index) =>
    leg.mode === 'WALK' ? [] : [index],
  );

  for (const [index, leg] of legs.entries()) {
    if (leg.mode !== 'WALK') continue;
    if (transitIndices.length === 0) {
      leg.walkKind = 'DIRECT';
    } else if (index < transitIndices[0]) {
      leg.walkKind = 'ACCESS';
    } else if (index > transitIndices[transitIndices.length - 1]) {
      leg.walkKind = 'EGRESS';
    } else {
      leg.walkKind = 'TRANSFER';
    }
  }
}

function removeQueryBoardingReservation(legs: RoutingLeg[], seconds: number): void {
  if (seconds <= 0) return;
  for (const leg of legs) {
    if (leg.mode !== 'WALK' || leg.walkKind !== 'TRANSFER') continue;
    // MOTIS includes additionalTransferTime in footpath duration. Expose the
    // physical walk followed by its reserved boarding gap; never move a service.
    const reservation = Math.min(seconds, leg.duration);
    leg.duration -= reservation;
    leg.endTime = new Date(Date.parse(leg.endTime) - reservation * 1000).toISOString();
    leg.scheduledEndTime = new Date(Date.parse(leg.scheduledEndTime) - reservation * 1000).toISOString();
  }
}

function applyRequestedEndpointLabels(
  legs: RoutingLeg[],
  request: RoutingRequest,
): void {
  const firstLeg = legs[0];
  const lastLeg = legs[legs.length - 1];
  if (
    firstLeg &&
    isUnidentifiedPlace(firstLeg.from) &&
    isNearLocation(firstLeg.from, request.origin)
  ) {
    firstLeg.from.label = request.origin.label;
  }
  if (
    lastLeg &&
    isUnidentifiedPlace(lastLeg.to) &&
    isNearLocation(lastLeg.to, request.destination)
  ) {
    lastLeg.to.label = request.destination.label;
  }
}

function isUnidentifiedPlace(place: RoutingPlace): boolean {
  return !place.stopId && !place.parentStopId && !place.stopCode;
}

function isNearLocation(
  place: RoutingPlace,
  location: RoutingRequest['origin'],
): boolean {
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const latitudeDelta = radians(location.latitude - place.latitude);
  const longitudeDelta = radians(location.longitude - place.longitude);
  const fromLatitude = radians(place.latitude);
  const toLatitude = radians(location.latitude);
  const haversine =
    Math.sin(latitudeDelta / 2) ** 2 +
    Math.cos(fromLatitude) *
      Math.cos(toLatitude) *
      Math.sin(longitudeDelta / 2) ** 2;
  const distanceMeters = 6_371_000 * 2 * Math.asin(Math.sqrt(haversine));
  return Number.isFinite(distanceMeters) && distanceMeters <= 25;
}

function hasValidTimeline(legs: readonly RoutingLeg[]): boolean {
  for (let index = 1; index < legs.length; index += 1) {
    const previous = legs[index - 1];
    const current = legs[index];
    if (!previous || !current) return false;
    if (Date.parse(previous.endTime) > Date.parse(current.startTime)) {
      return false;
    }
  }
  return true;
}
