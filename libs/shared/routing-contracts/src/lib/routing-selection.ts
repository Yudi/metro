import {
  rankRoutingItineraries,
  type RoutingItinerary,
  type RoutingPlace,
  type RoutingPreference,
} from './routing-contracts';

export const MAX_ROUTING_RESULTS = 5;

const PREFERENCES: readonly RoutingPreference[] = [
  'EARLIEST_ARRIVAL',
  'FEWER_TRANSFERS',
  'LESS_WALKING',
];

/** Compare physical journeys, excluding scheduled departures and trip instances. */
export function routingItineraryPattern(itinerary: RoutingItinerary): string {
  return JSON.stringify(itinerary.legs.map((leg) => [
    leg.mode,
    leg.routeId ?? leg.routeShortName ?? '',
    leg.directionId ?? '',
    placeIdentity(leg.from),
    placeIdentity(leg.to),
    leg.intermediateStops.map(placeIdentity),
    leg.geometry ?? null,
    leg.interlineWithPreviousLeg === true,
    // Walks identify exits, transfer paths and vertical access, not just lines.
    leg.mode === 'WALK' ? [
      leg.walkKind ?? '',
      leg.distance ?? null,
      leg.steps,
    ] : null,
  ]));
}

/** Keep one complete, feasible departure; never stitch together bus choices. */
export function deduplicateRoutingItineraries(
  itineraries: readonly RoutingItinerary[],
  preference: RoutingPreference,
): RoutingItinerary[] {
  return rankRoutingItineraries(distinctRoutingDepartures(itineraries), preference);
}

export function distinctRoutingDepartures(itineraries: readonly RoutingItinerary[]): RoutingItinerary[] {
  const patterns = new Map<string, RoutingItinerary>();
  for (const itinerary of itineraries) {
    const pattern = routingItineraryPattern(itinerary);
    const previous = patterns.get(pattern);
    if (!previous || equivalentDepartureIsBetter(itinerary, previous)) {
      patterns.set(pattern, itinerary);
    }
  }
  return [...patterns.values()];
}

/** Bound the visible choices after preserving the winner of each preference. */
export function selectRoutingItineraries(
  itineraries: readonly RoutingItinerary[],
  preference: RoutingPreference,
): RoutingItinerary[] {
  return selectDistinctRoutingItineraries(
    distinctRoutingDepartures(itineraries), preference,
  );
}

/** Preserve the input order for ties between distinct journeys. */
export function selectDistinctRoutingItineraries(
  itineraries: readonly RoutingItinerary[],
  preference: RoutingPreference,
): RoutingItinerary[] {
  const distinct = rankRoutingItineraries(itineraries, preference);
  if (distinct.length <= MAX_ROUTING_RESULTS) return distinct;

  // Stable sorts use the current view as the tie-breaker for each other
  // preference. Sorting all three independently can change the winning cards.
  const byPreference = (priority: RoutingPreference) => priority === preference
    ? distinct : rankRoutingItineraries(distinct, priority);
  const rankings = {
    EARLIEST_ARRIVAL: byPreference('EARLIEST_ARRIVAL'),
    FEWER_TRANSFERS: byPreference('FEWER_TRANSFERS'),
    LESS_WALKING: byPreference('LESS_WALKING'),
  };
  const selected = new Set<RoutingItinerary>();
  for (const priority of [preference, ...PREFERENCES]) {
    const first = rankings[priority][0];
    if (first) selected.add(first);
  }
  // Keep the fastest result above, then prefer simpler backup services for the
  // default view before filling cards with more complex line sequences.
  const backupPreference = preference === 'EARLIEST_ARRIVAL'
    ? 'FEWER_TRANSFERS' : preference;
  const sequences = new Set([...selected].map(lineSequence));
  for (const itinerary of rankings[backupPreference]) {
    if (selected.size >= MAX_ROUTING_RESULTS) break;
    const sequence = lineSequence(itinerary);
    if (sequences.has(sequence)) continue;
    selected.add(itinerary);
    sequences.add(sequence);
  }
  for (const itinerary of distinct) {
    if (selected.size >= MAX_ROUTING_RESULTS) break;
    selected.add(itinerary);
  }
  return rankRoutingItineraries([...selected], preference);
}

/** Retain every card reachable by switching preferences, in original tie order. */
export function routingPreferenceUnion(ranked: RoutingItinerary[]): RoutingItinerary[] {
  if (ranked.length <= MAX_ROUTING_RESULTS) return ranked;
  const visible = new Set(PREFERENCES.flatMap((priority) =>
    selectDistinctRoutingItineraries(ranked, priority),
  ));
  return ranked.filter((itinerary) => visible.has(itinerary));
}

function lineSequence(itinerary: RoutingItinerary): string {
  return JSON.stringify(itinerary.legs.filter((leg) => leg.mode !== 'WALK').map((leg) => [
    leg.mode,
    leg.routeId ?? leg.routeShortName ?? '',
    leg.directionId ?? '',
    leg.interlineWithPreviousLeg === true,
  ]));
}

function placeIdentity(place: RoutingPlace): readonly unknown[] {
  // A merged station name or parent ID cannot identify a physical platform.
  return [place.stopId ?? null, place.latitude, place.longitude,
    place.platform ?? null, place.level ?? null];
}

function equivalentDepartureIsBetter(
  candidate: RoutingItinerary,
  previous: RoutingItinerary,
): boolean {
  const arrival = Date.parse(candidate.endTime) - Date.parse(previous.endTime);
  if (arrival !== 0) return arrival < 0;
  // If both reach the same place at the same time, avoid leaving earlier.
  return Date.parse(candidate.startTime) > Date.parse(previous.startTime);
}
