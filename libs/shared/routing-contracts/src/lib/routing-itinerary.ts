import type { RoutingBusAlternative, RoutingItinerary, RoutingLeg } from './routing-contracts';

/** Apply a verified service to the same path, without retaining another trip's terminus. */
export function applyRoutingBusAlternative(
  leg: RoutingLeg,
  alternative: RoutingBusAlternative,
): RoutingLeg {
  const selected: RoutingLeg = {
    ...leg,
    routeId: alternative.routeId,
    tripId: alternative.tripId,
    startTime: alternative.startTime,
    endTime: alternative.endTime,
    scheduledStartTime: alternative.scheduledStartTime,
    scheduledEndTime: alternative.scheduledEndTime,
    duration: alternative.duration,
    realTime: alternative.realTime,
    estimatedTimetable: alternative.estimatedTimetable,
  };
  delete selected.tripTo;
  // Context was verified only for the original route, direction and departure.
  delete selected.liveInfo;
  const optionalFields = [
    ['directionId', alternative.directionId],
    ['routeShortName', alternative.routeShortName],
    ['routeLongName', alternative.routeLongName],
    ['routeColor', alternative.routeColor],
    ['routeTextColor', alternative.routeTextColor],
    ['headsign', alternative.headsign],
  ] as const;
  for (const [key, value] of optionalFields) {
    if (value === undefined) delete selected[key];
    else selected[key] = value;
  }
  return selected;
}

/** Recalculate totals from complete, already validated legs. */
export function summarizeRoutingItinerary(
  itinerary: RoutingItinerary,
  legs: readonly RoutingLeg[],
): RoutingItinerary {
  const first = legs[0];
  const last = legs[legs.length - 1];
  if (!first || !last) return { ...itinerary, legs: [...legs] };
  return {
    ...itinerary,
    startTime: first.startTime,
    endTime: last.endTime,
    duration: Math.max(0, (Date.parse(last.endTime) - Date.parse(first.startTime)) / 1000),
    walkingDuration: legs.reduce((total, leg) => total + (leg.mode === 'WALK' ? leg.duration : 0), 0),
    walkingDistance: legs.reduce((total, leg) => total + (leg.mode === 'WALK' ? leg.distance ?? 0 : 0), 0),
    legs: [...legs],
  };
}

/** Latest origin departure that still leaves time to reach the first boarding. */
export function latestRoutingDeparture(itinerary: RoutingItinerary): number | null {
  const boardingIndex = itinerary.legs.findIndex((leg) => leg.mode !== 'WALK');
  if (boardingIndex < 0) return null;
  const boarding = Date.parse(itinerary.legs[boardingIndex].startTime);
  const accessDuration = itinerary.legs.slice(0, boardingIndex)
    .reduce((duration, leg) => duration + leg.duration, 0);
  return Number.isFinite(boarding) ? boarding - accessDuration * 1000 : null;
}
