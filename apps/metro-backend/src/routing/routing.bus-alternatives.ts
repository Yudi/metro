import { createHash } from 'node:crypto';
import {
  applyRoutingBusAlternative,
  summarizeRoutingItinerary,
  type RoutingBusAlternative,
  type RoutingItinerary,
  type RoutingLeg,
  type RoutingPlace,
  type RoutingRequest,
  type RoutingTransferRule,
} from '@metro/shared/routing-contracts';
import { sameRoutingGeometryPath } from './routing.bus-path';
import { validateMotisRoutingTransfers } from './motis-transfer-validation';

export const DEFAULT_UNKNOWN_TRANSFER_BOARDING_SECONDS = 120;

/**
 * Keep one actual trip for each different bus line and verified route pattern.
 * MOTIS supplies real trip candidates; this function only filters and groups
 * them, it never creates or retimes a service.
 */
export function findInterchangeableBusAlternatives(
  itinerary: RoutingItinerary,
  legIndex: number,
  candidateSequences: readonly (readonly RoutingLeg[])[],
  request: RoutingRequest,
  transferRules: readonly RoutingTransferRule[],
): RoutingBusAlternative[] {
  const primaryLeg = itinerary.legs[legIndex];
  if (
    candidateSequences.length === 0 ||
    !primaryLeg ||
    primaryLeg.mode !== 'BUS' ||
    primaryLeg.interlineWithPreviousLeg
  ) {
    return [];
  }

  if (!primaryLeg.routeId || !primaryLeg.geometry) return [];
  const primaryStops = orderedStopIds(primaryLeg);
  if (!primaryStops) return [];

  // Every accepted candidate has this exact path. A second geometry key
  // would repeat the same decoding for each departure of the same route.
  const alternatives: RoutingBusAlternative[] = [];
  const seenRoutes = new Set([primaryLeg.routeId]);

  for (const sequence of candidateSequences) {
    const busLegs = sequence.filter((leg) => leg.mode !== 'WALK');
    const candidateLeg = busLegs[0];
    if (
      busLegs.length !== 1 ||
      !candidateLeg ||
      candidateLeg.mode !== 'BUS' ||
      !candidateLeg.routeId ||
      !candidateLeg.tripId ||
      seenRoutes.has(candidateLeg.routeId) ||
      !candidateLeg.geometry ||
      !sameStopSequence(primaryStops, candidateLeg) ||
      !sameRoutingGeometryPath(primaryLeg.geometry, candidateLeg.geometry) ||
      !isFeasibleReplacement(
        itinerary,
        legIndex,
        candidateLeg,
        sequence,
        request,
        transferRules,
      )
    ) {
      continue;
    }

    seenRoutes.add(candidateLeg.routeId);
    alternatives.push(toBusAlternative(itinerary.id, legIndex, candidateLeg));
  }

  return alternatives;
}

function sameStopSequence(primaryStops: readonly string[], candidate: RoutingLeg): boolean {
  const candidateStops = orderedStopIds(candidate);
  return candidateStops !== undefined &&
    primaryStops.length === candidateStops.length &&
    primaryStops.every((stopId, index) => stopId === candidateStops[index]);
}

function orderedStopIds(leg: RoutingLeg): string[] | undefined {
  const stops = [
    leg.from.stopId,
    ...leg.intermediateStops.map((stop) => stop.stopId),
    leg.to.stopId,
  ];
  if (stops.some((stopId) => !stopId)) return undefined;
  return stops as string[];
}

/**
 * Keep independent per-leg selections safe across route-specific transfers.
 * Incompatible alternatives on the later leg are removed deterministically.
 */
export function pruneIncompatibleAdjacentBusAlternatives(
  itinerary: RoutingItinerary,
  request: RoutingRequest,
  transferRules: readonly RoutingTransferRule[],
): void {
  const transitIndices = itinerary.legs.flatMap((leg, index) =>
    leg.mode === 'WALK' ? [] : [index],
  );

  for (let pairIndex = 1; pairIndex < transitIndices.length; pairIndex += 1) {
    const previousIndex = transitIndices[pairIndex - 1];
    const currentIndex = transitIndices[pairIndex];
    if (previousIndex === undefined || currentIndex === undefined) continue;

    const previousLeg = itinerary.legs[previousIndex];
    const currentLeg = itinerary.legs[currentIndex];
    if (
      !previousLeg ||
      previousLeg.mode !== 'BUS' ||
      !currentLeg ||
      currentLeg.mode !== 'BUS' ||
      !currentLeg.busAlternatives?.length
    ) {
      continue;
    }

    const previousChoices = [undefined, ...(previousLeg.busAlternatives ?? [])];
    const compatibleLaterChoices = currentLeg.busAlternatives.filter((laterChoice) =>
      previousChoices.every((previousChoice) => {
        const legs = itinerary.legs.map((leg, index) => {
          if (index === currentIndex) {
            return applyRoutingBusAlternative(leg, laterChoice);
          }
          if (index === previousIndex && previousChoice) {
            return applyRoutingBusAlternative(leg, previousChoice);
          }
          return leg;
        });
        return isFeasibleItinerary(itinerary, legs, request, transferRules);
      }),
    );

    currentLeg.busAlternatives = compatibleLaterChoices;
  }
}

function isFeasibleReplacement(
  itinerary: RoutingItinerary,
  legIndex: number,
  candidateBusLeg: RoutingLeg,
  replacementSequence: readonly RoutingLeg[],
  request: RoutingRequest,
  transferRules: readonly RoutingTransferRule[],
): boolean {
  const previousTransit = previousTransitIndex(itinerary.legs, legIndex);
  const nextTransit = nextTransitIndex(itinerary.legs, legIndex);
  const replaceStart = previousTransit === undefined ? 0 : previousTransit + 1;
  const replaceEnd = nextTransit ?? itinerary.legs.length;
  const legs = [
    ...itinerary.legs.slice(0, replaceStart),
    ...replacementSequence,
    ...itinerary.legs.slice(replaceEnd),
  ];
  if (!isFeasibleItinerary(itinerary, legs, request, transferRules)) {
    return false;
  }

  const selectedBusLegs = itinerary.legs.map((leg, index) =>
    index === legIndex ? candidateBusLeg : leg,
  );
  return isFeasibleItinerary(
    itinerary,
    selectedBusLegs,
    request,
    transferRules,
  );
}

function isFeasibleItinerary(
  itinerary: RoutingItinerary,
  legs: readonly RoutingLeg[],
  request: RoutingRequest,
  transferRules: readonly RoutingTransferRule[],
): boolean {
  const firstLeg = legs[0];
  const lastLeg = legs[legs.length - 1];
  if (
    !firstLeg ||
    !lastLeg ||
    !samePlace(firstLeg.from, itinerary.legs[0]?.from) ||
    !samePlace(lastLeg.to, itinerary.legs[itinerary.legs.length - 1]?.to) ||
    !hasValidTimeline(legs)
  ) {
    return false;
  }

  const startTime = Date.parse(firstLeg.startTime);
  const endTime = Date.parse(lastLeg.endTime);
  const requestedDeparture = request.departureTime
    ? Date.parse(request.departureTime)
    : Number.NEGATIVE_INFINITY;
  if (
    startTime < requestedDeparture ||
    endTime > Date.parse(itinerary.endTime)
  ) {
    return false;
  }

  const replacementItinerary = summarizeRoutingItinerary(itinerary, legs);
  return validateMotisRoutingTransfers(
    replacementItinerary,
    transferRules,
    DEFAULT_UNKNOWN_TRANSFER_BOARDING_SECONDS,
  ).allowed;
}

function previousTransitIndex(
  legs: readonly RoutingLeg[],
  beforeIndex: number,
): number | undefined {
  for (let index = beforeIndex - 1; index >= 0; index -= 1) {
    if (legs[index]?.mode !== 'WALK') return index;
  }
  return undefined;
}

function nextTransitIndex(
  legs: readonly RoutingLeg[],
  afterIndex: number,
): number | undefined {
  for (let index = afterIndex + 1; index < legs.length; index += 1) {
    if (legs[index]?.mode !== 'WALK') return index;
  }
  return undefined;
}

function samePlace(left: RoutingPlace, right: RoutingPlace | undefined): boolean {
  if (!right) return false;
  if (left.stopId || right.stopId) {
    return !!left.stopId && left.stopId === right.stopId;
  }
  return left.latitude === right.latitude && left.longitude === right.longitude;
}

function hasValidTimeline(legs: readonly RoutingLeg[]): boolean {
  for (let index = 1; index < legs.length; index += 1) {
    const previous = legs[index - 1];
    const current = legs[index];
    if (
      !previous ||
      !current ||
      Date.parse(previous.endTime) > Date.parse(current.startTime)
    ) {
      return false;
    }
  }
  return true;
}

function toBusAlternative(
  itineraryId: string,
  legIndex: number,
  leg: RoutingLeg,
): RoutingBusAlternative {
  const identity = JSON.stringify([
    itineraryId,
    legIndex,
    leg.routeId,
    leg.tripId,
    leg.startTime,
    leg.endTime,
  ]);
  return {
    id: `routing:${createHash('sha256').update(identity).digest('hex')}`,
    routeId: leg.routeId as string,
    tripId: leg.tripId as string,
    ...(leg.directionId ? { directionId: leg.directionId } : {}),
    ...(leg.routeShortName ? { routeShortName: leg.routeShortName } : {}),
    ...(leg.routeLongName ? { routeLongName: leg.routeLongName } : {}),
    ...(leg.routeColor ? { routeColor: leg.routeColor } : {}),
    ...(leg.routeTextColor ? { routeTextColor: leg.routeTextColor } : {}),
    ...(leg.headsign ? { headsign: leg.headsign } : {}),
    startTime: leg.startTime,
    endTime: leg.endTime,
    scheduledStartTime: leg.scheduledStartTime,
    scheduledEndTime: leg.scheduledEndTime,
    duration: leg.duration,
    realTime: leg.realTime,
    estimatedTimetable: leg.estimatedTimetable,
  };
}
